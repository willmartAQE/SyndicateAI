//! Runtime llama.cpp / GGUF: download binari e modelli, avvio di `llama-server`.
//!
//! Estratto da `src-tauri`: qui non c'è alcuna dipendenza da Tauri. Le notifiche
//! di avanzamento sono emesse tramite il sink [`NotifyFn`] iniettato.

use crate::notify::NotifyFn;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const DEFAULT_LLAMA_SERVER_PORT: u16 = 11435;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaServerLaunchResult {
    pub running: bool,
    pub endpoint: String,
    pub model_id: String,
    pub model_path: String,
    pub binary_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInstallProgress {
    pub model_id: String,
    pub status: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub speed_mbps: f64,
    pub done: bool,
}

#[derive(Debug, Deserialize)]
struct GitHubLatestRelease {
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct HfTreeEntry {
    path: String,
    #[serde(rename = "type")]
    entry_type: Option<String>,
}

static MANAGED_LLAMA_CHILD: OnceLock<Mutex<Option<(Child, String, String, u16)>>> = OnceLock::new();

fn managed_child_slot() -> &'static Mutex<Option<(Child, String, String, u16)>> {
    MANAGED_LLAMA_CHILD.get_or_init(|| Mutex::new(None))
}

pub fn home_synd_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("synd-ai");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".synd-ai");
    }
    std::env::temp_dir().join("synd-ai")
}

pub fn llama_bin_dir() -> PathBuf {
    home_synd_dir().join("bin")
}

pub fn llama_models_dir() -> PathBuf {
    home_synd_dir().join("models")
}

fn llama_binary_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

pub fn find_llama_server_binary() -> Option<PathBuf> {
    let local_bin = llama_bin_dir().join(llama_binary_filename());
    if local_bin.is_file() {
        return Some(local_bin);
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin/llama-server"));
        candidates.push(PathBuf::from("/usr/local/bin/llama-server"));
        candidates.push(PathBuf::from("/usr/bin/llama-server"));
    }
    if let Ok(path_env) = std::env::var("PATH") {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        for dir in path_env.split(sep) {
            if !dir.trim().is_empty() {
                candidates.push(PathBuf::from(dir.trim()).join(llama_binary_filename()));
            }
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

pub fn select_llama_cpp_release_asset(
    assets: &[(String, String)],
    os: &str,
    arch: &str,
) -> Option<(String, String)> {
    let is_arm64 = arch == "aarch64" || arch == "arm64";
    for (name, url) in assets {
        let lower = name.to_ascii_lowercase();
        let matches_archive = lower.ends_with(".tar.gz") || lower.ends_with(".zip");
        if !matches_archive || lower.contains("xcframework") {
            continue;
        }
        match os {
            "macos" => {
                if lower.contains("bin-macos")
                    && ((is_arm64 && lower.contains("arm64"))
                        || (!is_arm64 && lower.contains("x64")))
                {
                    return Some((name.clone(), url.clone()));
                }
            }
            "windows" => {
                if lower.contains("bin-win-cpu-x64")
                    || (lower.contains("bin-win-vulkan-x64") && !is_arm64)
                {
                    return Some((name.clone(), url.clone()));
                }
            }
            "linux" => {
                if lower.contains("bin-ubuntu-x64") && !lower.contains("vulkan") {
                    return Some((name.clone(), url.clone()));
                }
            }
            _ => {}
        }
    }
    None
}

fn decode_percent_basic(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn extract_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut kv = pair.splitn(2, '=');
        let k = kv.next()?.trim();
        let v = kv.next().unwrap_or("").trim();
        if k == key && !v.is_empty() {
            return Some(decode_percent_basic(v));
        }
    }
    None
}

pub fn normalize_direct_gguf_url(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut split_q = trimmed.splitn(2, '?');
    let base_url = split_q.next()?.trim();
    let query_opt = split_q.next();
    let lower_base = base_url.to_ascii_lowercase();

    let hf_prefix_len = if lower_base.starts_with("https://huggingface.co/") {
        Some("https://huggingface.co/".len())
    } else if lower_base.starts_with("http://huggingface.co/") {
        Some("http://huggingface.co/".len())
    } else if lower_base.starts_with("https://www.huggingface.co/") {
        Some("https://www.huggingface.co/".len())
    } else if lower_base.starts_with("http://www.huggingface.co/") {
        Some("http://www.huggingface.co/".len())
    } else {
        None
    };

    if let Some(plen) = hf_prefix_len {
        let rest_path = base_url[plen..].trim_matches('/');
        let segs: Vec<&str> = rest_path.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 2 {
            let owner = segs[0];
            let repo = segs[1];
            let kind = segs.get(2).copied().unwrap_or("");
            let branch = segs.get(3).copied().unwrap_or("main");
            if kind == "tree" {
                if let Some(q) = query_opt {
                    if let Some(info_file) = extract_query_param(q, "show_file_info") {
                        let clean_file = info_file.trim_start_matches('/');
                        if clean_file.to_ascii_lowercase().ends_with(".gguf") {
                            let dl = format!(
                                "https://huggingface.co/{}/{}/resolve/{}/{}",
                                owner, repo, branch, clean_file
                            );
                            return Some((dl, clean_file.replace('/', "_")));
                        }
                    }
                }
                return None;
            }
            if (kind == "blob" || kind == "resolve") && segs.len() >= 5 {
                let file_rel = segs[4..].join("/");
                if file_rel.to_ascii_lowercase().ends_with(".gguf") {
                    let dl = format!(
                        "https://huggingface.co/{}/{}/resolve/{}/{}",
                        owner, repo, branch, file_rel
                    );
                    return Some((dl, file_rel.replace('/', "_")));
                }
            }
        }
        return None;
    }

    if (lower_base.starts_with("https://") || lower_base.starts_with("http://"))
        && lower_base.ends_with(".gguf")
    {
        let file_name = base_url
            .split('/')
            .last()
            .filter(|s| !s.is_empty())
            .unwrap_or("model.gguf")
            .to_string();
        return Some((trimmed.to_string(), file_name));
    }

    None
}

pub fn parse_hf_gguf_spec(raw: &str) -> Option<(String, Option<String>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let raw_stripped = if lower.starts_with("hf.co/") {
        &trimmed["hf.co/".len()..]
    } else if lower.starts_with("huggingface://") {
        trimmed["huggingface://".len()..].trim_start_matches('/')
    } else if lower.starts_with("https://huggingface.co/") {
        trimmed["https://huggingface.co/".len()..].trim_matches('/')
    } else if lower.starts_with("http://huggingface.co/") {
        trimmed["http://huggingface.co/".len()..].trim_matches('/')
    } else if lower.starts_with("https://www.huggingface.co/") {
        trimmed["https://www.huggingface.co/".len()..].trim_matches('/')
    } else if lower.starts_with("http://www.huggingface.co/") {
        trimmed["http://www.huggingface.co/".len()..].trim_matches('/')
    } else {
        return None;
    };

    let stripped = raw_stripped.split('?').next().unwrap_or("").trim_matches('/');
    if stripped.to_ascii_lowercase().ends_with(".gguf") {
        return None;
    }

    let mut parts = stripped.splitn(2, ':');
    let repo = parts.next()?.trim_matches('/');
    let quant = parts.next().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if repo.split('/').count() < 2 {
        return None;
    }
    let mut segs = repo.split('/');
    let owner = segs.next()?;
    let name = segs.next()?;
    if owner.is_empty() || name.is_empty() {
        return None;
    }
    Some((format!("{}/{}", owner, name), quant))
}

pub fn select_hf_gguf_file(files: &[String], quant_hint: Option<&str>) -> Option<String> {
    let ggufs: Vec<&String> = files
        .iter()
        .filter(|f| {
            let lower = f.to_ascii_lowercase();
            lower.ends_with(".gguf") && !lower.contains("mmproj")
        })
        .collect();
    if ggufs.is_empty() {
        return None;
    }

    if let Some(hint) = quant_hint {
        let lower_hint = hint.to_ascii_lowercase();
        if let Some(found) = ggufs
            .iter()
            .find(|f| f.to_ascii_lowercase().contains(&lower_hint))
        {
            return Some((*found).clone());
        }
    }

    for preferred in ["q4_k_m", "q4_k_s", "q5_k_m", "iq4_xs", "q4_0"] {
        if let Some(found) = ggufs
            .iter()
            .find(|f| f.to_ascii_lowercase().contains(preferred))
        {
            return Some((*found).clone());
        }
    }

    ggufs.first().map(|s| (*s).clone())
}

fn emit_progress_event(
    notify: &NotifyFn,
    event_name: &str,
    model_id: &str,
    status: &str,
    completed: u64,
    total: u64,
    speed_mbps: f64,
    done: bool,
) {
    let percent = if total > 0 {
        ((completed as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
    } else if done {
        100.0
    } else {
        0.0
    };
    let payload = EngineInstallProgress {
        model_id: model_id.to_string(),
        status: status.to_string(),
        completed_bytes: completed,
        total_bytes: total,
        percent: (percent * 10.0).round() / 10.0,
        speed_mbps: (speed_mbps * 100.0).round() / 100.0,
        done,
    };
    if let Ok(value) = serde_json::to_value(payload) {
        notify(event_name, value);
    }
}

pub fn parse_content_range_total(header_val: &str) -> Option<u64> {
    let slash_idx = header_val.rfind('/')?;
    let tail = header_val[slash_idx + 1..].trim();
    if tail == "*" || tail.is_empty() {
        return None;
    }
    tail.parse::<u64>().ok()
}

pub async fn download_stream_to_event(
    notify: &NotifyFn,
    event_name: &str,
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    label: &str,
    cancel_flag: Option<&std::sync::atomic::AtomicBool>,
) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Impossibile creare directory {}: {}", parent.display(), e))?;
    }

    let tmp = dest.with_extension("part");
    let mut existing_bytes = tokio::fs::metadata(&tmp)
        .await
        .map(|m| if m.is_file() { m.len() } else { 0 })
        .unwrap_or(0);

    let send_download_req = |range_from: u64| {
        let mut req = client.get(url).header("User-Agent", "Syndicate-AI/1.0");
        if range_from > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={}-", range_from));
        }
        req.send()
    };

    let mut resp = send_download_req(existing_bytes)
        .await
        .map_err(|e| format!("Download {} fallito: {}", label, e))?;

    if resp.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        let cr_total = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range_total);
        if let Some(t) = cr_total {
            if t > 0 && existing_bytes >= t {
                tokio::fs::rename(&tmp, dest)
                    .await
                    .map_err(|e| format!("Errore salvataggio {}: {}", dest.display(), e))?;
                emit_progress_event(notify, event_name, label, "success", t, t, 0.0, true);
                return Ok(());
            }
        }
        let _ = tokio::fs::remove_file(&tmp).await;
        existing_bytes = 0;
        resp = send_download_req(0)
            .await
            .map_err(|e| format!("Download {} fallito: {}", label, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Download {} HTTP {}", label, resp.status()));
    }

    let is_resumed =
        resp.status() == reqwest::StatusCode::PARTIAL_CONTENT && existing_bytes > 0;
    let cr_total = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range_total);

    let total = if is_resumed {
        cr_total.unwrap_or_else(|| existing_bytes.saturating_add(resp.content_length().unwrap_or(0)))
    } else {
        existing_bytes = 0;
        resp.content_length().unwrap_or(0)
    };

    let mut stream = resp.bytes_stream();
    let mut file = if is_resumed {
        tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&tmp)
            .await
            .map_err(|e| format!("Errore apertura resume {}: {}", tmp.display(), e))?
    } else {
        tokio::fs::File::create(&tmp)
            .await
            .map_err(|e| format!("Errore creazione file {}: {}", tmp.display(), e))?
    };

    let mut completed: u64 = existing_bytes;
    let mut last_emit = Instant::now();
    let mut last_sample_time = Instant::now();
    let mut last_sample_bytes: u64 = existing_bytes;
    let mut smoothed_mbps: f64 = 0.0;

    while let Some(chunk_res) = stream.next().await {
        if let Some(flag) = cancel_flag {
            if flag.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err("Download annullato dall'utente.".to_string());
            }
        }
        let chunk = chunk_res.map_err(|e| format!("Stream interrotto ({}): {}", label, e))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Errore scrittura disco ({}): {}", label, e))?;
        completed = completed.saturating_add(chunk.len() as u64);

        let elapsed = last_sample_time.elapsed().as_secs_f64();
        if elapsed >= 0.3 && completed >= last_sample_bytes {
            let inst = ((completed - last_sample_bytes) as f64 / (1024.0 * 1024.0)) / elapsed;
            smoothed_mbps = if smoothed_mbps == 0.0 {
                inst
            } else {
                smoothed_mbps * 0.6 + inst * 0.4
            };
            last_sample_bytes = completed;
            last_sample_time = Instant::now();
        }
        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            emit_progress_event(notify, event_name, label, "downloading", completed, total, smoothed_mbps, false);
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Errore flush {}: {}", label, e))?;
    drop(file);
    tokio::fs::rename(&tmp, dest)
        .await
        .map_err(|e| format!("Errore salvataggio {}: {}", dest.display(), e))?;
    emit_progress_event(notify, event_name, label, "success", completed, total.max(completed), smoothed_mbps, true);
    Ok(())
}

async fn download_stream_to_file(
    notify: &NotifyFn,
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    label: &str,
    cancel_flag: Option<&std::sync::atomic::AtomicBool>,
) -> Result<(), String> {
    download_stream_to_event(
        notify,
        "engine-install-progress",
        client,
        url,
        dest,
        label,
        cancel_flag,
    )
    .await
}

pub fn find_file_recursive(dir: &Path, filename: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.file_name().and_then(|n| n.to_str()) == Some(filename) {
            return Some(path);
        }
        if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, filename) {
                return Some(found);
            }
        }
    }
    None
}

async fn ensure_llama_server_binary(
    notify: &NotifyFn,
    client: &reqwest::Client,
) -> Result<PathBuf, String> {
    if let Some(existing) = find_llama_server_binary() {
        return Ok(existing);
    }

    let release: GitHubLatestRelease = client
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases/latest")
        .header("User-Agent", "Syndicate-AI/1.0")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Impossibile recuperare release gratuita llama.cpp: {}", e))?
        .json()
        .await
        .map_err(|e| format!("Manifest release llama.cpp non valido: {}", e))?;

    let pairs: Vec<(String, String)> = release
        .assets
        .into_iter()
        .map(|a| (a.name, a.browser_download_url))
        .collect();

    let (asset_name, asset_url) =
        select_llama_cpp_release_asset(&pairs, std::env::consts::OS, std::env::consts::ARCH)
            .ok_or_else(|| {
                format!(
                    "Nessun binario llama.cpp precompilato trovato per {}/{}. Installalo via Homebrew/PATH.",
                    std::env::consts::OS,
                    std::env::consts::ARCH
                )
            })?;

    let bin_dir = llama_bin_dir();
    let unpack_dir = bin_dir.join("unpack_tmp");
    let _ = std::fs::remove_dir_all(&unpack_dir);
    std::fs::create_dir_all(&unpack_dir)
        .map_err(|e| format!("Impossibile creare directory unpack llama.cpp: {}", e))?;

    let archive_path = unpack_dir.join(&asset_name);
    download_stream_to_file(notify, client, &asset_url, &archive_path, "llama-server (MIT)", None).await?;

    let unpack_status = if asset_name.to_ascii_lowercase().ends_with(".tar.gz") {
        Command::new("tar")
            .arg("-xzf")
            .arg(&archive_path)
            .arg("-C")
            .arg(&unpack_dir)
            .status()
    } else if cfg!(target_os = "windows") {
        Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                &format!(
                    "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                    archive_path.display(),
                    unpack_dir.display()
                ),
            ])
            .status()
    } else {
        Command::new("unzip")
            .arg("-o")
            .arg(&archive_path)
            .arg("-d")
            .arg(&unpack_dir)
            .status()
    }
    .map_err(|e| format!("Estrazione archivio llama.cpp fallita: {}", e))?;

    if !unpack_status.success() {
        return Err("Estrazione binario llama-server non riuscita.".to_string());
    }

    let bin_name = llama_binary_filename();
    let extracted_bin = find_file_recursive(&unpack_dir, bin_name)
        .ok_or_else(|| format!("Binario '{}' non trovato nell'archivio estratto.", bin_name))?;

    // Copia anche eventuali .dylib / .so / .dll adiacenti nella stessa bin_dir per portability
    if let Some(src_parent) = extracted_bin.parent() {
        if let Ok(entries) = std::fs::read_dir(src_parent) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(fname) = p.file_name() {
                        let _ = std::fs::copy(&p, bin_dir.join(fname));
                    }
                }
            }
        }
    }

    let final_bin = bin_dir.join(bin_name);
    if !final_bin.exists() {
        std::fs::copy(&extracted_bin, &final_bin)
            .map_err(|e| format!("Impossibile copiare {}: {}", bin_name, e))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&final_bin, std::fs::Permissions::from_mode(0o755));
    }
    let _ = std::fs::remove_dir_all(&unpack_dir);

    Ok(final_bin)
}

async fn resolve_and_prepare_gguf_path(
    notify: &NotifyFn,
    http: &reqwest::Client,
    cancel: &std::sync::atomic::AtomicBool,
    raw_input: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return Err("Specifica un percorso .gguf o un URI Hugging Face.".to_string());
    }

    // 1. URL diretto .gguf o link browser Hugging Face (/tree/main?show_file_info=..., /blob/..., /resolve/...)
    if let Some((dl_url, file_name)) = normalize_direct_gguf_url(trimmed) {
        let dest = llama_models_dir().join(&file_name);
        if !dest.is_file() {
            download_stream_to_file(
                notify,
                http,
                &dl_url,
                &dest,
                &file_name,
                Some(cancel),
            )
            .await?;
        }
        return Ok(dest);
    }

    // 2. Spec Hugging Face (hf.co/owner/repo[:quant] oppure https://huggingface.co/owner/repo)
    if let Some((repo, quant_hint)) = parse_hf_gguf_spec(trimmed) {
        let api_url = format!("https://huggingface.co/api/models/{}/tree/main", repo);
        let tree: Vec<HfTreeEntry> = http
            .get(&api_url)
            .header("User-Agent", "Syndicate-AI/1.0")
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Errore lettura repo Hugging Face {}: {}", repo, e))?
            .json()
            .await
            .map_err(|e| format!("Lista file Hugging Face non valida per {}: {}", repo, e))?;

        let files: Vec<String> = tree
            .into_iter()
            .filter(|e| e.entry_type.as_deref() != Some("directory"))
            .map(|e| e.path)
            .collect();
        let chosen = select_hf_gguf_file(&files, quant_hint.as_deref()).ok_or_else(|| {
            format!(
                "Nessun file .gguf trovato nel repository gratuito Hugging Face '{}'.",
                repo
            )
        })?;
        let dl_url = format!("https://huggingface.co/{}/resolve/main/{}", repo, chosen);
        let safe_name = chosen.replace('/', "_");
        let dest = llama_models_dir().join(&safe_name);
        if !dest.is_file() {
            download_stream_to_file(
                notify,
                http,
                &dl_url,
                &dest,
                &safe_name,
                Some(cancel),
            )
            .await?;
        }
        return Ok(dest);
    }

    // 3. Path locale .gguf su disco
    let local_path = PathBuf::from(trimmed);
    if !local_path.is_file() {
        return Err(format!("File modello '{}' non trovato su disco.", trimmed));
    }
    let is_gguf = local_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("gguf"))
        .unwrap_or(false);
    if !is_gguf {
        return Err("Il file selezionato deve avere estensione .gguf.".to_string());
    }
    Ok(local_path)
}

pub fn stop_managed_llama_server() {
    if let Ok(mut guard) = managed_child_slot().lock() {
        if let Some((mut child, _, _, _)) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub async fn launch_gguf_model(
    notify: &NotifyFn,
    http_client: &reqwest::Client,
    cancel: &std::sync::atomic::AtomicBool,
    model_path_or_uri: String,
    port: Option<u16>,
    ctx_size: Option<u32>,
) -> Result<LlamaServerLaunchResult, String> {
    cancel.store(false, std::sync::atomic::Ordering::SeqCst);

    let gguf_path = resolve_and_prepare_gguf_path(notify, http_client, cancel, &model_path_or_uri).await?;
    let binary_path = ensure_llama_server_binary(notify, http_client).await?;

    let target_port = port.unwrap_or(DEFAULT_LLAMA_SERVER_PORT);
    let target_ctx = ctx_size.unwrap_or(8192).clamp(2048, 32768);
    let model_id = gguf_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("local.gguf")
        .to_string();

    stop_managed_llama_server();

    let mut cmd = Command::new(&binary_path);
    cmd.args([
        "-m",
        gguf_path.to_string_lossy().as_ref(),
        "--host",
        "127.0.0.1",
        "--port",
        &target_port.to_string(),
        "--ctx-size",
        &target_ctx.to_string(),
        "-ngl",
        "99",
    ])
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
            "Impossibile avviare llama-server ({}): {}",
            binary_path.display(),
            e
        )
    })?;

    {
        let mut guard = managed_child_slot().lock().map_err(|e| e.to_string())?;
        *guard = Some((
            child,
            model_id.clone(),
            gguf_path.to_string_lossy().to_string(),
            target_port,
        ));
    }

    let endpoint = format!("http://127.0.0.1:{}", target_port);
    let health_url = format!("{}/v1/models", endpoint);
    let mut ready = false;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if let Ok(resp) = http_client
            .get(&health_url)
            .timeout(Duration::from_secs(2))
            .send()
            .await
        {
            if resp.status().is_success() {
                ready = true;
                break;
            }
        }
    }

    if !ready {
        stop_managed_llama_server();
        return Err(
            "llama-server avviato ma non risponde entro 20s su /v1/models. Verifica VRAM o integrita' del file .gguf."
                .to_string(),
        );
    }

    Ok(LlamaServerLaunchResult {
        running: true,
        endpoint,
        model_id,
        model_path: gguf_path.to_string_lossy().to_string(),
        binary_path: binary_path.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hf_specs_and_picks_quantized_gguf_and_llama_binary_assets() {
        assert_eq!(
            parse_hf_gguf_spec("hf.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M"),
            Some((
                "bartowski/Qwen2.5-Coder-7B-Instruct-GGUF".to_string(),
                Some("Q4_K_M".to_string())
            ))
        );
        assert_eq!(
            parse_hf_gguf_spec("https://huggingface.co/unsloth/Qwen3-8B-GGUF"),
            Some(("unsloth/Qwen3-8B-GGUF".to_string(), None))
        );
        assert_eq!(
            parse_hf_gguf_spec("https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/tree/main"),
            Some(("unsloth/Qwen3.8-27B-GGUF".to_string(), None))
        );
        assert_eq!(
            normalize_direct_gguf_url(
                "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/tree/main?show_file_info=Qwen3.8-27B-UD-IQ1_S.gguf"
            ),
            Some((
                "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/main/Qwen3.8-27B-UD-IQ1_S.gguf".to_string(),
                "Qwen3.8-27B-UD-IQ1_S.gguf".to_string()
            ))
        );
        assert_eq!(
            normalize_direct_gguf_url(
                "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/blob/main/Qwen3.8-27B-Q4_K_M.gguf"
            ),
            Some((
                "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/main/Qwen3.8-27B-Q4_K_M.gguf".to_string(),
                "Qwen3.8-27B-Q4_K_M.gguf".to_string()
            ))
        );

        assert_eq!(parse_content_range_total("bytes 1024-4095/8192"), Some(8192));
        assert_eq!(parse_content_range_total("bytes */4096"), Some(4096));
        assert_eq!(parse_content_range_total("bytes 0-100/*"), None);

        let files = vec![
            "README.md".to_string(),
            "mmproj-model-f16.gguf".to_string(),
            "Qwen2.5-Coder-7B-Instruct-Q8_0.gguf".to_string(),
            "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf".to_string(),
        ];
        assert_eq!(
            select_hf_gguf_file(&files, None).as_deref(),
            Some("Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf")
        );
        assert_eq!(
            select_hf_gguf_file(&files, Some("Q8_0")).as_deref(),
            Some("Qwen2.5-Coder-7B-Instruct-Q8_0.gguf")
        );

        let assets = vec![
            ("llama-b5000-bin-macos-arm64.tar.gz".to_string(), "https://example/arm.tar.gz".to_string()),
            ("llama-b5000-bin-macos-x64.tar.gz".to_string(), "https://example/x64.tar.gz".to_string()),
            ("llama-b5000-bin-ubuntu-x64.tar.gz".to_string(), "https://example/lin.tar.gz".to_string()),
            ("llama-b5000-bin-win-cpu-x64.zip".to_string(), "https://example/win.zip".to_string()),
        ];
        assert_eq!(
            select_llama_cpp_release_asset(&assets, "macos", "aarch64").map(|x| x.0),
            Some("llama-b5000-bin-macos-arm64.tar.gz".to_string())
        );
        assert_eq!(
            select_llama_cpp_release_asset(&assets, "linux", "x86_64").map(|x| x.0),
            Some("llama-b5000-bin-ubuntu-x64.tar.gz".to_string())
        );
        assert_eq!(
            select_llama_cpp_release_asset(&assets, "windows", "x86_64").map(|x| x.0),
            Some("llama-b5000-bin-win-cpu-x64.zip".to_string())
        );
    }

    #[test]
    fn emit_progress_event_notifies_sink() {
        use std::sync::{Arc, Mutex};
        let captured: Arc<Mutex<Vec<(String, serde_json::Value)>>> = Arc::new(Mutex::new(Vec::new()));
        let sink: NotifyFn = {
            let cap = captured.clone();
            Arc::new(move |name: &str, payload: serde_json::Value| {
                cap.lock().unwrap().push((name.to_string(), payload));
            })
        };
        emit_progress_event(&sink, "engine-install-progress", "model-x", "downloading", 50, 100, 1.5, false);
        let got = captured.lock().unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0, "engine-install-progress");
        assert_eq!(got[0].1["percent"], serde_json::json!(50.0));
        assert_eq!(got[0].1["done"], serde_json::json!(false));
    }
}
