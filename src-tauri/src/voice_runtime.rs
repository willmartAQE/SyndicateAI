use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, State};

use crate::llama_runtime::{
    download_stream_to_event, find_file_recursive, llama_bin_dir, llama_models_dir,
};
use crate::AppState;

pub const DEFAULT_VOICE_WS_PORT: u16 = 11436;
pub const VOICE_MODEL_ID: &str = "parakeet-tdt-0.6b-v3-int8";
const HF_PARAKEET_BASE: &str =
    "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/main";
const VOICE_MODEL_FILES: [&str; 4] = [
    "tokens.txt",
    "joiner.int8.onnx",
    "decoder.int8.onnx",
    "encoder.int8.onnx",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDictationStatus {
    pub ready: bool,
    pub running: bool,
    pub installed: bool,
    pub ws_url: String,
    pub model_id: String,
    pub supported_platform: bool,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

static MANAGED_VOICE_CHILD: OnceLock<Mutex<Option<(Child, u16)>>> = OnceLock::new();
static CANCEL_VOICE_INSTALL: AtomicBool = AtomicBool::new(false);

fn managed_voice_slot() -> &'static Mutex<Option<(Child, u16)>> {
    MANAGED_VOICE_CHILD.get_or_init(|| Mutex::new(None))
}

fn voice_binary_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "sherpa-onnx-offline-websocket-server.exe"
    } else {
        "sherpa-onnx-offline-websocket-server"
    }
}

fn voice_model_dir() -> PathBuf {
    llama_models_dir().join(VOICE_MODEL_ID)
}

pub fn select_sherpa_release_asset(
    assets: &[(String, String)],
    os: &str,
    arch: &str,
) -> Option<(String, String)> {
    let is_arm64 = arch == "aarch64" || arch == "arm64";
    let preferred: &[&str] = match (os, is_arm64) {
        ("macos", true) => &[
            "-osx-arm64-static-no-tts.tar.bz2",
            "-osx-universal2-static-no-tts.tar.bz2",
        ],
        ("macos", false) => &[
            "-osx-x64-static-no-tts.tar.bz2",
            "-osx-universal2-static-no-tts.tar.bz2",
        ],
        ("linux", false) => &["-linux-x64-static-no-tts.tar.bz2"],
        ("windows", false) => &[
            "-win-x64-static-MT-Release-no-tts.tar.bz2",
            "-win-x64-static-MD-Release-no-tts.tar.bz2",
        ],
        _ => &[],
    };

    for suffix in preferred {
        if let Some((name, url)) = assets
            .iter()
            .find(|(name, _)| name.to_ascii_lowercase().ends_with(&suffix.to_ascii_lowercase()))
        {
            return Some((name.clone(), url.clone()));
        }
    }
    None
}

pub fn build_parakeet_ws_server_args(
    model_dir: &PathBuf,
    port: u16,
    work_threads: usize,
) -> Vec<String> {
    vec![
        "--host=127.0.0.1".to_string(),
        format!("--port={}", port),
        "--num-io-threads=1".to_string(),
        format!("--num-work-threads={}", work_threads.clamp(1, 8)),
        "--model-type=nemo_transducer".to_string(),
        format!("--num-threads={}", work_threads.clamp(1, 8)),
        format!("--tokens={}", model_dir.join("tokens.txt").display()),
        format!("--encoder={}", model_dir.join("encoder.int8.onnx").display()),
        format!("--decoder={}", model_dir.join("decoder.int8.onnx").display()),
        format!("--joiner={}", model_dir.join("joiner.int8.onnx").display()),
    ]
}

fn find_voice_server_binary() -> Option<PathBuf> {
    let local_bin = llama_bin_dir().join(voice_binary_filename());
    if local_bin.is_file() {
        return Some(local_bin);
    }
    if let Ok(path_env) = std::env::var("PATH") {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        for dir in path_env.split(sep) {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                let candidate = PathBuf::from(trimmed).join(voice_binary_filename());
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn is_voice_model_installed() -> bool {
    let dir = voice_model_dir();
    VOICE_MODEL_FILES.iter().all(|name| {
        let p = dir.join(name);
        std::fs::metadata(&p).map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
    })
}

fn is_tcp_port_open(port: u16) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
}

fn is_managed_voice_running(port: u16) -> bool {
    if let Ok(mut guard) = managed_voice_slot().lock() {
        if let Some((ref mut child, active_port)) = *guard {
            if active_port == port && matches!(child.try_wait(), Ok(None)) {
                return is_tcp_port_open(port);
            }
        }
    }
    false
}

pub fn stop_managed_voice_server() {
    if let Ok(mut guard) = managed_voice_slot().lock() {
        if let Some((mut child, _)) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn is_supported_voice_platform() -> bool {
    matches!(
        (std::env::consts::OS, std::env::consts::ARCH),
        ("macos", "aarch64")
            | ("macos", "arm64")
            | ("macos", "x86_64")
            | ("linux", "x86_64")
            | ("windows", "x86_64")
    )
}

async fn ensure_voice_server_binary(
    app: &AppHandle,
    client: &reqwest::Client,
) -> Result<PathBuf, String> {
    if let Some(existing) = find_voice_server_binary() {
        return Ok(existing);
    }

    let releases: Vec<GitHubRelease> = client
        .get("https://api.github.com/repos/k2-fsa/sherpa-onnx/releases?per_page=12")
        .header("User-Agent", "Syndicate-AI/1.0")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Errore lettura release sherpa-onnx: {}", e))?
        .json()
        .await
        .map_err(|e| format!("Risposta GitHub sherpa-onnx non valida: {}", e))?;

    let mut matched_asset: Option<(String, String)> = None;
    for rel in releases {
        let pairs: Vec<(String, String)> = rel
            .assets
            .into_iter()
            .map(|a| (a.name, a.browser_download_url))
            .collect();
        if let Some(found) = select_sherpa_release_asset(&pairs, std::env::consts::OS, std::env::consts::ARCH)
        {
            matched_asset = Some(found);
            break;
        }
    }

    let (asset_name, asset_url) = matched_asset.ok_or_else(|| {
        format!(
            "Nessun binario precompilato sherpa-onnx disponibile per {}/{}.",
            std::env::consts::OS,
            std::env::consts::ARCH
        )
    })?;

    let bin_dir = llama_bin_dir();
    std::fs::create_dir_all(&bin_dir)
        .map_err(|e| format!("Impossibile creare {}: {}", bin_dir.display(), e))?;
    let archive_path = bin_dir.join(&asset_name);

    download_stream_to_event(
        app,
        "voice-install-progress",
        client,
        &asset_url,
        &archive_path,
        "sherpa-onnx runtime",
        Some(&CANCEL_VOICE_INSTALL),
    )
    .await?;

    let unpack_dir = bin_dir.join("_unpack_voice");
    if unpack_dir.exists() {
        let _ = std::fs::remove_dir_all(&unpack_dir);
    }
    std::fs::create_dir_all(&unpack_dir)
        .map_err(|e| format!("Impossibile creare unpack dir: {}", e))?;

    let status = Command::new("tar")
        .args([
            "-xjf",
            archive_path.to_string_lossy().as_ref(),
            "-C",
            unpack_dir.to_string_lossy().as_ref(),
        ])
        .status()
        .map_err(|e| format!("Errore avvio tar per sherpa-onnx: {}", e))?;
    let _ = std::fs::remove_file(&archive_path);
    if !status.success() {
        let _ = std::fs::remove_dir_all(&unpack_dir);
        return Err("Estrazione archivio sherpa-onnx fallita.".to_string());
    }

    let bin_name = voice_binary_filename();
    let extracted_bin = find_file_recursive(&unpack_dir, bin_name).ok_or_else(|| {
        let _ = std::fs::remove_dir_all(&unpack_dir);
        format!("Binario {} non trovato nell'archivio sherpa-onnx.", bin_name)
    })?;
    let final_bin = bin_dir.join(bin_name);
    std::fs::copy(&extracted_bin, &final_bin)
        .map_err(|e| format!("Impossibile copiare {}: {}", bin_name, e))?;

    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&final_bin, std::fs::Permissions::from_mode(0o755));
    }
    let _ = std::fs::remove_dir_all(&unpack_dir);
    Ok(final_bin)
}

async fn ensure_parakeet_model_files(
    app: &AppHandle,
    client: &reqwest::Client,
) -> Result<PathBuf, String> {
    let dir = voice_model_dir();
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Impossibile creare {}: {}", dir.display(), e))?;

    for file_name in VOICE_MODEL_FILES {
        let dest = dir.join(file_name);
        let ready = std::fs::metadata(&dest)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);
        if ready {
            continue;
        }
        let dl_url = format!("{}/{}", HF_PARAKEET_BASE, file_name);
        download_stream_to_event(
            app,
            "voice-install-progress",
            client,
            &dl_url,
            &dest,
            file_name,
            Some(&CANCEL_VOICE_INSTALL),
        )
        .await?;
    }

    Ok(dir)
}

#[tauri::command]
pub fn get_voice_dictation_status() -> Result<VoiceDictationStatus, String> {
    let installed = find_voice_server_binary().is_some() && is_voice_model_installed();
    let running = installed && is_managed_voice_running(DEFAULT_VOICE_WS_PORT);
    Ok(VoiceDictationStatus {
        ready: running,
        running,
        installed,
        ws_url: format!("ws://127.0.0.1:{}", DEFAULT_VOICE_WS_PORT),
        model_id: VOICE_MODEL_ID.to_string(),
        supported_platform: is_supported_voice_platform(),
    })
}

#[tauri::command]
pub async fn stop_voice_dictation_server() -> Result<(), String> {
    stop_managed_voice_server();
    Ok(())
}

#[tauri::command]
pub async fn cancel_voice_dictation_install() -> Result<(), String> {
    CANCEL_VOICE_INSTALL.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn ensure_voice_dictation_ready(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VoiceDictationStatus, String> {
    if !is_supported_voice_platform() {
        return Err(format!(
            "Dettatura offline non disponibile con binari precompilati su {}/{}.",
            std::env::consts::OS,
            std::env::consts::ARCH
        ));
    }

    if is_managed_voice_running(DEFAULT_VOICE_WS_PORT) {
        return get_voice_dictation_status();
    }

    CANCEL_VOICE_INSTALL.store(false, Ordering::SeqCst);
    let bin_path = ensure_voice_server_binary(&app, &state.http_client).await?;
    let model_dir = ensure_parakeet_model_files(&app, &state.http_client).await?;

    stop_managed_voice_server();

    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let work_threads = (cpu_cores / 2).clamp(2, 6);
    let args = build_parakeet_ws_server_args(&model_dir, DEFAULT_VOICE_WS_PORT, work_threads);

    let mut cmd = Command::new(&bin_path);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn().map_err(|e| {
        format!(
            "Impossibile avviare il server vocale ({}): {}",
            bin_path.display(),
            e
        )
    })?;

    {
        let mut guard = managed_voice_slot().lock().map_err(|e| e.to_string())?;
        *guard = Some((child, DEFAULT_VOICE_WS_PORT));
    }

    let mut ready = false;
    for _ in 0..90 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if is_tcp_port_open(DEFAULT_VOICE_WS_PORT) {
            ready = true;
            break;
        }
        let crashed = managed_voice_slot()
            .lock()
            .ok()
            .and_then(|mut g| g.as_mut().and_then(|(c, _)| c.try_wait().ok().flatten()))
            .is_some();
        if crashed {
            break;
        }
    }

    if !ready {
        stop_managed_voice_server();
        return Err(
            "Il server vocale Parakeet v3 non ha aperto la porta 11436 entro 45s. Verifica RAM libera (~900 MB)."
                .to_string(),
        );
    }

    get_voice_dictation_status()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_sherpa_asset_across_platforms_and_builds_args() {
        let assets = vec![
            (
                "sherpa-onnx-v2.0.4-osx-arm64-static-no-tts.tar.bz2".to_string(),
                "https://example/arm64.tar.bz2".to_string(),
            ),
            (
                "sherpa-onnx-v2.0.4-osx-x64-static-no-tts.tar.bz2".to_string(),
                "https://example/x64.tar.bz2".to_string(),
            ),
            (
                "sherpa-onnx-v2.0.4-linux-x64-static-no-tts.tar.bz2".to_string(),
                "https://example/linux.tar.bz2".to_string(),
            ),
            (
                "sherpa-onnx-v2.0.4-win-x64-static-MT-Release-no-tts.tar.bz2".to_string(),
                "https://example/win.tar.bz2".to_string(),
            ),
        ];

        assert_eq!(
            select_sherpa_release_asset(&assets, "macos", "aarch64").map(|x| x.0),
            Some("sherpa-onnx-v2.0.4-osx-arm64-static-no-tts.tar.bz2".to_string())
        );
        assert_eq!(
            select_sherpa_release_asset(&assets, "macos", "x86_64").map(|x| x.0),
            Some("sherpa-onnx-v2.0.4-osx-x64-static-no-tts.tar.bz2".to_string())
        );
        assert_eq!(
            select_sherpa_release_asset(&assets, "linux", "x86_64").map(|x| x.0),
            Some("sherpa-onnx-v2.0.4-linux-x64-static-no-tts.tar.bz2".to_string())
        );
        assert_eq!(
            select_sherpa_release_asset(&assets, "windows", "x86_64").map(|x| x.0),
            Some("sherpa-onnx-v2.0.4-win-x64-static-MT-Release-no-tts.tar.bz2".to_string())
        );

        let args = build_parakeet_ws_server_args(
            &PathBuf::from("/tmp/parakeet-tdt-0.6b-v3-int8"),
            11436,
            4,
        );
        assert!(args.contains(&"--model-type=nemo_transducer".to_string()));
        assert!(args.contains(&"--port=11436".to_string()));
        assert!(args.contains(&"--encoder=/tmp/parakeet-tdt-0.6b-v3-int8/encoder.int8.onnx".to_string()));
    }
}

