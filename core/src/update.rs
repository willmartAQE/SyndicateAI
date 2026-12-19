//! Verifica e avvio degli aggiornamenti dell'app: dal clone Git attivo (`git pull` +
//! ricompilazione) oppure dagli installer pubblicati nelle GitHub Releases.
//!
//! Estratto da `src-tauri/src/main.rs` (Fase 1 del re-platforming). La logica è pura
//! rispetto all'host: lo spawn dei binari è **iniettato** (`F: Fn(&str) -> Command`),
//! la versione locale è **passata dall'host** (`local_version`, perché deve riflettere
//! il pacchetto che si sta aggiornando, non il crate core) e la richiesta di chiusura
//! dell'app è un callback (`request_exit`) così il sidecar può mapparla sulla propria
//! strategia (no-op / notifica).

use futures_util::StreamExt;
use serde::Serialize;
#[cfg(not(target_os = "windows"))]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

/// Esito del controllo aggiornamenti (sorgente unica, re-esportato in Tauri).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    update_available: bool,
    can_auto_update: bool,
    local_version: String,
    remote_version: Option<String>,
    local_commit: Option<String>,
    remote_commit: Option<String>,
    branch: String,
    project_dir: Option<String>,
    release_url: Option<String>,
    error: Option<String>,
}

fn is_syndicate_repo(dir: &Path) -> bool {
    dir.join(".git").exists() && dir.join("package.json").is_file()
}

fn resolve_project_dir() -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("SYNDICATE_PROJECT_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if is_syndicate_repo(&candidate) {
                return Some(candidate);
            }
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        for ancestor in exe_path.ancestors() {
            if is_syndicate_repo(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors() {
            if is_syndicate_repo(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    None
}

fn resolve_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return Some(PathBuf::from(profile));
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return Some(PathBuf::from(home));
            }
        }
    }
    None
}

fn git_stdout<F>(project_dir: &Path, args: &[&str], spawn: &F) -> Result<String, String>
where
    F: Fn(&str) -> Command,
{
    let output = spawn("git")
        .args(args)
        .current_dir(project_dir)
        .output()
        .map_err(|e| format!("Impossibile eseguire git: {}", e))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("Comando git fallito ({})", output.status)
        } else {
            err
        })
    }
}

fn short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    let core = cleaned.split(['-', '+']).next()?.trim();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_semver(remote: &str, local: &str) -> bool {
    match (parse_semver_tuple(remote), parse_semver_tuple(local)) {
        (Some(r), Some(l)) => r > l,
        _ => false,
    }
}

#[derive(Debug, Clone)]
struct LatestReleaseMeta {
    version: String,
    html_url: String,
    asset_name: Option<String>,
    asset_download_url: Option<String>,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LinuxPackageKind {
    AppImage,
    Rpm,
    Deb,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsInstallKind {
    Nsis,
    Msi,
}

fn is_allowed_github_download_url(url: &str) -> bool {
    url.starts_with("https://github.com/")
        || url.starts_with("https://objects.githubusercontent.com/")
        || url.starts_with("https://release-assets.githubusercontent.com/")
}

#[cfg(target_os = "linux")]
fn detect_linux_package_kind() -> LinuxPackageKind {
    if std::env::var_os("APPIMAGE").is_some() {
        return LinuxPackageKind::AppImage;
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Ok(out) = Command::new("rpm").arg("-qf").arg(&exe_path).output() {
            if out.status.success() {
                return LinuxPackageKind::Rpm;
            }
        }
        if let Ok(out) = Command::new("dpkg-query").arg("-S").arg(&exe_path).output() {
            if out.status.success() {
                return LinuxPackageKind::Deb;
            }
        }
    }

    if Path::new("/etc/fedora-release").exists()
        || Path::new("/etc/redhat-release").exists()
        || Path::new("/usr/bin/dnf").exists()
        || Path::new("/usr/bin/zypper").exists()
        || Path::new("/usr/bin/rpm").exists()
    {
        return LinuxPackageKind::Rpm;
    }

    if Path::new("/etc/debian_version").exists() || Path::new("/usr/bin/dpkg").exists() {
        return LinuxPackageKind::Deb;
    }

    LinuxPackageKind::Unknown
}

#[cfg(not(target_os = "linux"))]
fn detect_linux_package_kind() -> LinuxPackageKind {
    LinuxPackageKind::Unknown
}

fn detect_windows_install_kind() -> WindowsInstallKind {
    if let Ok(exe_path) = std::env::current_exe() {
        let lower = exe_path.to_string_lossy().to_ascii_lowercase();
        if lower.contains("\\program files") {
            return WindowsInstallKind::Msi;
        }
    }
    WindowsInstallKind::Nsis
}

fn select_release_installer_asset_for(
    json: &serde_json::Value,
    os: &str,
    arch: &str,
    linux_pkg: LinuxPackageKind,
    win_pkg: WindowsInstallKind,
) -> Option<(String, String)> {
    let preferred_suffixes: &[&str] = match (os, arch) {
        ("macos", "aarch64") => &["_aarch64.dmg", ".dmg"],
        ("macos", "x86_64") => &["_x64.dmg", ".dmg"],
        ("windows", "x86_64") | ("windows", "aarch64") => match win_pkg {
            WindowsInstallKind::Msi => &["_x64_en-US.msi", ".msi", "_x64-setup.exe", ".exe"],
            WindowsInstallKind::Nsis => &["_x64-setup.exe", ".exe", "_x64_en-US.msi", ".msi"],
        },
        ("linux", "x86_64") => match linux_pkg {
            LinuxPackageKind::AppImage => &[".AppImage"],
            LinuxPackageKind::Rpm => &[".rpm", ".AppImage"],
            LinuxPackageKind::Deb => &[".deb", ".AppImage"],
            LinuxPackageKind::Unknown => &[".AppImage", ".rpm", ".deb"],
        },
        _ => return None,
    };

    let assets = json.get("assets")?.as_array()?;
    for suffix in preferred_suffixes {
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            let dl = asset
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if name.ends_with(suffix) && is_allowed_github_download_url(dl) {
                return Some((name.to_string(), dl.to_string()));
            }
        }
    }
    None
}

async fn fetch_latest_github_release(client: &reqwest::Client) -> Option<LatestReleaseMeta> {
    let rel_api = "https://api.github.com/repos/willmartAQE/SyndicateAI/releases/latest";
    let resp = client
        .get(rel_api)
        .header("User-Agent", "SyndicateAI-Updater")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json = resp.json::<serde_json::Value>().await.ok()?;
    let version = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    if version.is_empty() {
        return None;
    }
    let html_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| "https://github.com/willmartAQE/SyndicateAI/releases/latest".to_string());

    let linux_pkg = detect_linux_package_kind();
    let win_pkg = detect_windows_install_kind();
    let (asset_name, asset_download_url) = match select_release_installer_asset_for(
        &json,
        std::env::consts::OS,
        std::env::consts::ARCH,
        linux_pkg,
        win_pkg,
    ) {
        Some((name, url)) => (Some(name), Some(url)),
        None => (None, None),
    };

    Some(LatestReleaseMeta {
        version,
        html_url,
        asset_name,
        asset_download_url,
    })
}

/// Confronta il commit locale `HEAD` con `origin/<branch>` senza modificare il repository.
/// Se installato tramite installer (.exe/.dmg/.pkg/.rpm/.deb senza repo Git), controlla GitHub Releases.
///
/// `local_version` è la versione del pacchetto host (non del crate core).
pub async fn check_app_update<F>(
    client: &reqwest::Client,
    spawn: &F,
    local_version: &str,
) -> Result<UpdateCheckResult, String>
where
    F: Fn(&str) -> Command,
{
    let local_ver_clone = local_version.to_string();

    let (mut result, full_remote_sha) = (move || -> (UpdateCheckResult, Option<String>) {
        let project_dir = match resolve_project_dir() {
            Some(dir) => dir,
            None => {
                return (
                    UpdateCheckResult {
                        update_available: false,
                        can_auto_update: false,
                        local_version: local_ver_clone,
                        remote_version: None,
                        local_commit: None,
                        remote_commit: None,
                        branch: "main".to_string(),
                        project_dir: None,
                        release_url: None,
                        error: None,
                    },
                    None,
                );
            }
        };

        let project_dir_str = Some(project_dir.to_string_lossy().to_string());
        let local_sha = match git_stdout(&project_dir, &["rev-parse", "HEAD"], spawn) {
            Ok(s) if !s.is_empty() => s,
            Ok(_) | Err(_) => {
                return (
                    UpdateCheckResult {
                        update_available: false,
                        can_auto_update: false,
                        local_version: local_ver_clone,
                        remote_version: None,
                        local_commit: None,
                        remote_commit: None,
                        branch: "main".to_string(),
                        project_dir: project_dir_str,
                        release_url: None,
                        error: Some("Commit locale non rilevato.".to_string()),
                    },
                    None,
                );
            }
        };

        let raw_branch = git_stdout(&project_dir, &["rev-parse", "--abbrev-ref", "HEAD"], spawn)
            .unwrap_or_else(|_| "main".to_string());
        let branch = if raw_branch.is_empty() || raw_branch == "HEAD" {
            "main".to_string()
        } else {
            raw_branch
        };

        let refspec = format!("refs/heads/{}", branch);
        let remote_out = git_stdout(&project_dir, &["ls-remote", "origin", &refspec], spawn).or_else(
            |_| git_stdout(&project_dir, &["ls-remote", "origin", "refs/heads/main"], spawn),
        );

        let remote_sha = match remote_out {
            Ok(text) => text
                .split_whitespace()
                .next()
                .map(str::to_string)
                .unwrap_or_default(),
            Err(err) => {
                return (
                    UpdateCheckResult {
                        update_available: false,
                        can_auto_update: true,
                        local_version: local_ver_clone,
                        remote_version: None,
                        local_commit: Some(short_sha(&local_sha)),
                        remote_commit: None,
                        branch,
                        project_dir: project_dir_str,
                        release_url: None,
                        error: Some(err),
                    },
                    None,
                );
            }
        };

        if remote_sha.is_empty() {
            return (
                UpdateCheckResult {
                    update_available: false,
                    can_auto_update: true,
                    local_version: local_ver_clone,
                    remote_version: None,
                    local_commit: Some(short_sha(&local_sha)),
                    remote_commit: None,
                    branch,
                    project_dir: project_dir_str,
                    release_url: None,
                    error: Some("Ref remoto non trovato.".to_string()),
                },
                None,
            );
        }

        let update_available = if remote_sha == local_sha {
            false
        } else {
            // Evita falsi alert se il repo locale ha commit avanti rispetto a origin
            match spawn("git")
                .args(["merge-base", "--is-ancestor", &remote_sha, "HEAD"])
                .current_dir(&project_dir)
                .status()
            {
                Ok(status) => !status.success(),
                Err(_) => true,
            }
        };

        (
            UpdateCheckResult {
                update_available,
                can_auto_update: true,
                local_version: local_ver_clone,
                remote_version: None,
                local_commit: Some(short_sha(&local_sha)),
                remote_commit: Some(short_sha(&remote_sha)),
                branch,
                project_dir: project_dir_str,
                release_url: None,
                error: None,
            },
            if update_available {
                Some(remote_sha)
            } else {
                None
            },
        )
    })();

    if result.update_available {
        if let Some(sha) = full_remote_sha {
            let pkg_url = format!(
                "https://raw.githubusercontent.com/willmartAQE/SyndicateAI/{}/package.json",
                sha
            );
            if let Ok(resp) = client
                .get(&pkg_url)
                .timeout(Duration::from_secs(3))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(ver) = json.get("version").and_then(|v| v.as_str()) {
                            let trimmed = ver.trim();
                            if !trimmed.is_empty() {
                                result.remote_version = Some(trimmed.to_string());
                            }
                        }
                    }
                }
            }
        }
    } else if !result.can_auto_update && result.project_dir.is_none() {
        // Fallback per installer nativi (.exe / .dmg / .pkg / .rpm / .deb / .AppImage) senza clone Git
        if let Some(meta) = fetch_latest_github_release(client).await {
            if is_newer_semver(&meta.version, &result.local_version) {
                result.update_available = true;
                result.remote_version = Some(meta.version);
                result.release_url = Some(meta.html_url);
                result.can_auto_update = meta.asset_download_url.is_some();
            }
        }
    }

    Ok(result)
}

/// Apre un URL HTTPS/HTTP esterno nel browser predefinito di sistema.
pub fn open_external_url<F>(url: String, spawn: &F) -> Result<(), String>
where
    F: Fn(&str) -> Command,
{
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("URL esterno non valido.".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        spawn("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Impossibile aprire il browser: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        spawn("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Impossibile aprire il browser: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        spawn("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("Impossibile aprire il browser: {}", e))?;
    }

    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn sh_quote(val: &str) -> String {
    format!("'{}'", val.replace('\'', "'\\''"))
}

#[cfg(target_os = "windows")]
fn ps_quote(val: &str) -> String {
    format!("'{}'", val.replace('\'', "''"))
}

#[cfg(target_os = "linux")]
fn find_linux_executable(name: &str) -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for sys_dir in ["/usr/bin", "/usr/local/bin", "/bin"] {
        let candidate = Path::new(sys_dir).join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Avvia uno script bash di aggiornamento dentro un emulatore di terminale desktop su Linux
/// (ptyxis, kgx, gnome-terminal, konsole, xfce4-terminal, ecc.) con fallback in background.
#[cfg(target_os = "linux")]
fn spawn_linux_terminal_script(script_path: &Path) -> Result<(), String> {
    use std::os::unix::process::CommandExt;

    let script_str = script_path.to_string_lossy().to_string();
    let terminals: &[(&str, &[&str])] = &[
        ("ptyxis", &["--", "bash"]),
        ("kgx", &["--", "bash"]),
        ("gnome-terminal", &["--", "bash"]),
        ("konsole", &["-e", "bash"]),
        ("xfce4-terminal", &["-x", "bash"]),
        ("mate-terminal", &["-x", "bash"]),
        ("alacritty", &["-e", "bash"]),
        ("kitty", &["bash"]),
        ("wezterm", &["start", "--", "bash"]),
        ("x-terminal-emulator", &["-e", "bash"]),
        ("xterm", &["-e", "bash"]),
    ];

    for (term, args) in terminals {
        if let Some(term_bin) = find_linux_executable(term) {
            let mut cmd = Command::new(term_bin);
            cmd.args(*args)
                .arg(&script_str)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0);
            if cmd.spawn().is_ok() {
                return Ok(());
            }
        }
    }

    let mut cmd = Command::new("/usr/bin/env");
    cmd.arg("bash")
        .arg(&script_str)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    cmd.spawn()
        .map_err(|e| format!("Impossibile avviare lo script di aggiornamento Linux: {}", e))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn resolve_powershell_bin() -> String {
    let sys_ps = PathBuf::from(
        std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string()),
    )
    .join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    if sys_ps.is_file() {
        return sys_ps.to_string_lossy().to_string();
    }
    "powershell.exe".to_string()
}

#[cfg(target_os = "macos")]
fn resolve_current_macos_app_bundle() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        for ancestor in exe_path.ancestors() {
            if ancestor
                .extension()
                .and_then(|s| s.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("app"))
                .unwrap_or(false)
            {
                return ancestor.to_path_buf();
            }
        }
    }
    PathBuf::from("/Applications/Syndicate AI.app")
}

async fn download_release_asset_to_file(
    client: &reqwest::Client,
    url: &str,
    dest_path: &Path,
) -> Result<u64, String> {
    use tokio::io::AsyncWriteExt;

    if let Some(parent) = dest_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Impossibile creare cartella aggiornamenti: {}", e))?;
    }

    let resp = client
        .get(url)
        .header("User-Agent", "SyndicateAI-Updater")
        .timeout(Duration::from_secs(300))
        .send()
        .await
        .map_err(|e| format!("Download aggiornamento fallito: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Download aggiornamento HTTP {}.", resp.status()));
    }

    let tmp_path = dest_path.with_extension("part");
    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| format!("Impossibile salvare il file di aggiornamento: {}", e))?;

    let mut total_bytes: u64 = 0;
    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Errore lettura stream download: {}", e))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Errore scrittura file aggiornamento: {}", e))?;
        total_bytes += chunk.len() as u64;
    }
    file.flush()
        .await
        .map_err(|e| format!("Errore flush file aggiornamento: {}", e))?;
    drop(file);

    // Verifica minima (evita file HTML vuoti o risposte troncate)
    if total_bytes < 1024 * 1024 {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err("File installer scaricato incompleto o non valido.".to_string());
    }

    tokio::fs::rename(&tmp_path, dest_path)
        .await
        .map_err(|e| format!("Impossibile finalizzare il file di aggiornamento: {}", e))?;
    Ok(total_bytes)
}

async fn trigger_standalone_installer_update<F, E>(
    client: &reqwest::Client,
    spawn: &F,
    local_version: &str,
    request_exit: E,
) -> Result<String, String>
where
    F: Fn(&str) -> Command,
    E: FnOnce() + Send + 'static,
{
    let meta = fetch_latest_github_release(client)
        .await
        .ok_or_else(|| "Impossibile recuperare l'ultima release da GitHub.".to_string())?;
    if !is_newer_semver(&meta.version, local_version) {
        return Err("L'applicazione e' gia' all'ultima versione disponibile.".to_string());
    }

    let (asset_name, download_url) = match (meta.asset_name, meta.asset_download_url) {
        (Some(name), Some(url)) => (name, url),
        _ => {
            return Err("Nessun installer compatibile trovato nella Release GitHub.".to_string());
        }
    };

    let home_dir = resolve_home_dir().ok_or_else(|| {
        "Cartella home utente non rilevata per scaricare l'aggiornamento.".to_string()
    })?;
    let helper_dir = home_dir.join(".synd-ai");
    let safe_name = Path::new(&asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("syndicate-update");
    let installer_path = helper_dir.join("updates").join(safe_name);

    download_release_asset_to_file(client, &download_url, &installer_path).await?;

    let pid = std::process::id();

    #[cfg(target_os = "macos")]
    {
        let target_app = resolve_current_macos_app_bundle();
        let script_path = helper_dir.join("run-installer-update.sh");
        let log_path = helper_dir.join("update.log");
        let dmg_q = sh_quote(&installer_path.to_string_lossy());
        let app_q = sh_quote(&target_app.to_string_lossy());
        let log_q = sh_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"#!/usr/bin/env bash
trap '' HUP
exec >>{log_q} 2>&1 </dev/null

echo "=================================================="
echo "[Syndicate AI] Aggiornamento standalone DMG: $(date)"

osascript -e 'display notification "Installazione nuova versione in corso..." with title "Syndicate AI — Aggiornamento"' >/dev/null 2>&1 || true

for _ in $(seq 1 60); do
  if ! kill -0 {pid} 2>/dev/null; then
    break
  fi
  sleep 0.25
done
sleep 0.4

DMG_PATH={dmg_q}
TARGET_APP={app_q}
MOUNT_DIR="$(mktemp -d /tmp/synd-ai-dmg.XXXXXX)"

if hdiutil attach "$DMG_PATH" -nobrowse -quiet -mountpoint "$MOUNT_DIR"; then
  SRC_APP="$MOUNT_DIR/Syndicate AI.app"
  if [ -d "$SRC_APP" ]; then
    STAGE_APP="${{TARGET_APP}}.new.$$"
    BACKUP_APP="${{TARGET_APP}}.prev.$$"
    rm -rf "$STAGE_APP" "$BACKUP_APP"
    if ditto "$SRC_APP" "$STAGE_APP" 2>/dev/null; then
      if mv "$TARGET_APP" "$BACKUP_APP" 2>/dev/null && mv "$STAGE_APP" "$TARGET_APP" 2>/dev/null; then
        rm -rf "$BACKUP_APP" 2>/dev/null || true
        echo "[Syndicate AI] Sostituzione bundle completata senza privilegi extra."
      else
        [ -d "$BACKUP_APP" ] && [ ! -d "$TARGET_APP" ] && mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
        rm -rf "$STAGE_APP" 2>/dev/null || true
        osascript -e "do shell script \"rm -rf '$TARGET_APP' && ditto '$SRC_APP' '$TARGET_APP'\" with administrator privileges" || true
      fi
    else
      rm -rf "$STAGE_APP" 2>/dev/null || true
      osascript -e "do shell script \"rm -rf '$TARGET_APP' && ditto '$SRC_APP' '$TARGET_APP'\" with administrator privileges" || true
    fi
    xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
  fi
  hdiutil detach "$MOUNT_DIR" -quiet || hdiutil detach "$MOUNT_DIR" -force -quiet || true
fi

rmdir "$MOUNT_DIR" 2>/dev/null || true
rm -f "$DMG_PATH" 2>/dev/null || true
open "$TARGET_APP"
"#,
            log_q = log_q,
            pid = pid,
            dmg_q = dmg_q,
            app_q = app_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;
        let mut perms = std::fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        spawn("/usr/bin/env")
            .arg("bash")
            .arg(&script_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Impossibile avviare script DMG updater: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_else(|| {
                PathBuf::from(
                    std::env::var("LOCALAPPDATA")
                        .unwrap_or_else(|_| home_dir.to_string_lossy().to_string()),
                )
                .join("Syndicate AI")
            });
        let script_path = helper_dir.join("run-installer-update.ps1");
        let log_path = helper_dir.join("update.log");
        let setup_q = ps_quote(&installer_path.to_string_lossy());
        let dir_q = ps_quote(&exe_dir.to_string_lossy());
        let log_q = ps_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"$ErrorActionPreference = 'Continue'
try {{ Start-Transcript -Path {log_q} -Append | Out-Null }} catch {{}}
Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Syndicate AI - Installazione aggiornamento" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

Wait-Process -Id {pid} -Timeout 15 -ErrorAction SilentlyContinue
Get-Process -Name 'synd-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 1200

$setupExe = {setup_q}
$installDir = {dir_q}
if ($setupExe -match '\.msi$') {{
  $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$setupExe`"", '/passive', 'REINSTALLMODE=amus') -Wait -PassThru
  if ($proc.ExitCode -ne 0) {{
    Write-Host "Installer MSI terminato con codice $($proc.ExitCode); avvio modalita' interattiva..." -ForegroundColor Yellow
    Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$setupExe`"") -Wait
  }}
}} else {{
  $proc = Start-Process -FilePath $setupExe -ArgumentList @('/S', "/D=$installDir") -Wait -PassThru
  if ($proc.ExitCode -ne 0) {{
    Write-Host "Installer terminato con codice $($proc.ExitCode); avvio modalita' interattiva..." -ForegroundColor Yellow
    Start-Process -FilePath $setupExe -Wait
  }}
}}

Remove-Item -Force -ErrorAction SilentlyContinue $setupExe

$candidates = @(
  (Join-Path $installDir 'synd-ai.exe'),
  (Join-Path $env:LOCALAPPDATA 'Syndicate AI\synd-ai.exe'),
  (Join-Path $env:ProgramFiles 'Syndicate AI\synd-ai.exe')
)
foreach ($exe in $candidates) {{
  if ($exe -and (Test-Path $exe)) {{
    Start-Process -FilePath $exe
    break
  }}
}}
try {{ Stop-Transcript | Out-Null }} catch {{}}
"#,
            log_q = log_q,
            pid = pid,
            setup_q = setup_q,
            dir_q = dir_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;

        let ps_bin = resolve_powershell_bin();
        spawn(&ps_bin)
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Normal",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(0x00000010)
            .spawn()
            .map_err(|e| format!("Impossibile avviare installer updater: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        let current_exe_str = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "/usr/bin/synd-ai".to_string());
        let appimage_target = std::env::var("APPIMAGE").unwrap_or_default();
        let script_path = helper_dir.join("run-installer-update.sh");
        let log_path = helper_dir.join("update.log");
        let pkg_q = sh_quote(&installer_path.to_string_lossy());
        let appimage_q = sh_quote(&appimage_target);
        let exe_q = sh_quote(&current_exe_str);
        let log_q = sh_quote(&log_path.to_string_lossy());
        let ver_q = sh_quote(&meta.version);

        let script = format!(
            r#"#!/usr/bin/env bash
trap '' HUP
if [ ! -t 0 ]; then
  exec >>{log_q} 2>&1 </dev/null
fi

echo "=================================================="
echo "  Syndicate AI - Aggiornamento v"{ver_q}
echo "=================================================="
echo "Attendo chiusura di Syndicate AI (PID {pid})..."

for _ in $(seq 1 60); do
  if ! kill -0 {pid} 2>/dev/null; then
    break
  fi
  sleep 0.25
done
sleep 0.4

PKG_PATH={pkg_q}
APPIMAGE_TARGET={appimage_q}
CURRENT_EXE={exe_q}
LOG_PATH={log_q}
UPDATE_OK=0

run_priv() {{
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif [ -t 0 ]; then
    sudo "$@"
  elif command -v pkexec >/dev/null 2>&1; then
    pkexec "$@"
  else
    sudo -n "$@"
  fi
}}

case "$PKG_PATH" in
  *.AppImage)
    if [ -z "$APPIMAGE_TARGET" ]; then
      echo "Percorso APPIMAGE di destinazione mancante." | tee -a "$LOG_PATH"
    else
      echo "Sostituzione AppImage: $APPIMAGE_TARGET" | tee -a "$LOG_PATH"
      chmod +x "$PKG_PATH" && mv -f "$PKG_PATH" "$APPIMAGE_TARGET" && UPDATE_OK=1
    fi
    ;;
  *.rpm)
    echo "Installazione pacchetto RPM ($PKG_PATH)..." | tee -a "$LOG_PATH"
    if command -v dnf >/dev/null 2>&1; then
      run_priv dnf upgrade -y "$PKG_PATH" || run_priv dnf install -y "$PKG_PATH" || run_priv rpm -Uvh --replacepkgs "$PKG_PATH"
      [ $? -eq 0 ] && UPDATE_OK=1
    elif command -v zypper >/dev/null 2>&1; then
      run_priv zypper --non-interactive install --allow-unsigned-rpm "$PKG_PATH" && UPDATE_OK=1
    elif command -v yum >/dev/null 2>&1; then
      run_priv yum localinstall -y "$PKG_PATH" || run_priv rpm -Uvh --replacepkgs "$PKG_PATH"
      [ $? -eq 0 ] && UPDATE_OK=1
    else
      run_priv rpm -Uvh --replacepkgs "$PKG_PATH" && UPDATE_OK=1
    fi
    ;;
  *.deb)
    echo "Installazione pacchetto DEB ($PKG_PATH)..." | tee -a "$LOG_PATH"
    if command -v apt-get >/dev/null 2>&1; then
      run_priv apt-get install -y "$PKG_PATH" || run_priv dpkg -i "$PKG_PATH"
      [ $? -eq 0 ] && UPDATE_OK=1
    else
      run_priv dpkg -i "$PKG_PATH" && UPDATE_OK=1
    fi
    ;;
  *)
    echo "Formato pacchetto non riconosciuto: $PKG_PATH" | tee -a "$LOG_PATH"
    ;;
esac

if [ "$UPDATE_OK" -ne 1 ]; then
  echo "Aggiornamento non completato automaticamente. Log: $LOG_PATH" | tee -a "$LOG_PATH"
  if [ -t 0 ]; then
    read -r -p "Premi Invio per chiudere..." _
  fi
fi

if [ "$UPDATE_OK" -eq 1 ] && [ "${{PKG_PATH%.AppImage}}" = "$PKG_PATH" ]; then
  rm -f "$PKG_PATH" 2>/dev/null || true
fi

LAUNCH_BIN=""
if [ -n "$APPIMAGE_TARGET" ] && [ -x "$APPIMAGE_TARGET" ]; then
  LAUNCH_BIN="$APPIMAGE_TARGET"
elif [ -x "$CURRENT_EXE" ]; then
  LAUNCH_BIN="$CURRENT_EXE"
elif command -v synd-ai >/dev/null 2>&1; then
  LAUNCH_BIN="$(command -v synd-ai)"
fi

if [ -n "$LAUNCH_BIN" ]; then
  echo "Riavvio Syndicate AI ($LAUNCH_BIN)..."
  export WEBKIT_DISABLE_DMABUF_RENDERER="${{WEBKIT_DISABLE_DMABUF_RENDERER:-1}}"
  setsid "$LAUNCH_BIN" >/dev/null 2>&1 </dev/null &
  sleep 1
fi
"#,
            log_q = log_q,
            ver_q = ver_q,
            pid = pid,
            pkg_q = pkg_q,
            appimage_q = appimage_q,
            exe_q = exe_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;
        let mut perms = std::fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        spawn_linux_terminal_script(&script_path)?;
    }

    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        request_exit();
    });

    Ok(format!(
        "Aggiornamento v{} scaricato; riavvio in corso...",
        meta.version
    ))
}

/// Lancia lo script scollegato di auto-aggiornamento (`git pull` + `--build` da repo Git,
/// oppure download/installazione diretta dell'installer GitHub Releases) e chiude l'app.
///
/// `local_version` è la versione del pacchetto host; `request_exit` è invocato per chiudere
/// l'app dopo aver lanciato lo script (in Tauri: `app.exit(0)`; nel sidecar: no-op/notifica).
pub async fn trigger_app_update<F, E>(
    client: &reqwest::Client,
    spawn: &F,
    local_version: &str,
    request_exit: E,
) -> Result<String, String>
where
    F: Fn(&str) -> Command,
    E: FnOnce() + Send + 'static,
{
    let project_dir = match resolve_project_dir() {
        Some(dir) => dir,
        None => {
            return trigger_standalone_installer_update(client, spawn, local_version, request_exit)
                .await;
        }
    };

    let home_dir = resolve_home_dir().ok_or_else(|| {
        "Cartella home utente non rilevata per scrivere lo script di aggiornamento.".to_string()
    })?;

    let helper_dir = home_dir.join(".synd-ai");
    std::fs::create_dir_all(&helper_dir)
        .map_err(|e| format!("Impossibile creare ~/.synd-ai: {}", e))?;

    let raw_branch = git_stdout(&project_dir, &["rev-parse", "--abbrev-ref", "HEAD"], spawn)
        .unwrap_or_else(|_| "main".to_string());
    let branch = if raw_branch.is_empty() || raw_branch == "HEAD" {
        "main".to_string()
    } else {
        raw_branch
    };

    let pid = std::process::id();
    let node_dir = std::env::var("SYNDICATE_NODE_DIR").unwrap_or_default();

    #[cfg(not(target_os = "windows"))]
    {
        let script_path = helper_dir.join("run-update.sh");
        let log_path = helper_dir.join("update.log");
        let project_q = sh_quote(&project_dir.to_string_lossy());
        let branch_q = sh_quote(&branch);
        let node_q = sh_quote(&node_dir);
        let log_q = sh_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"#!/usr/bin/env bash
trap '' HUP
if [ "$(uname -s)" != "Linux" ] || [ ! -t 0 ]; then
  exec >>{log_q} 2>&1 </dev/null
fi

echo "=================================================="
echo "[Syndicate AI] Avvio auto-aggiornamento: $(date)"

NODE_DIR={node_q}
if [ -n "$NODE_DIR" ]; then
  export PATH="$NODE_DIR:$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
else
  export PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
fi

if [ "$(uname -s)" = "Darwin" ]; then
  osascript -e 'display notification "Scaricamento e ricompilazione in corso (~1 min)..." with title "Syndicate AI — Aggiornamento"' >/dev/null 2>&1 || true
elif command -v notify-send >/dev/null 2>&1; then
  notify-send "Syndicate AI" "Aggiornamento e ricompilazione in corso..." >/dev/null 2>&1 || true
fi

for _ in $(seq 1 60); do
  if ! kill -0 {pid} 2>/dev/null; then
    break
  fi
  sleep 0.25
done
sleep 0.4

PROJECT_DIR={project_q}
BRANCH={branch_q}
cd "$PROJECT_DIR" || exit 1

if [ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]; then
  echo "[Syndicate AI] Salvataggio modifiche locali (git stash)..."
  git stash push -m "syndicate-auto-update-backup" || true
fi

OLD_HEAD=$(git rev-parse HEAD 2>/dev/null || echo "")
if git pull --ff-only origin "$BRANCH"; then
  export NODE_OPTIONS="${{NODE_OPTIONS:-}} --max-old-space-size=4096"
  CHANGED=""
  if [ -n "$OLD_HEAD" ]; then
    CHANGED=$(git diff --name-only "$OLD_HEAD" HEAD 2>/dev/null || echo "")
  fi
  if printf '%s\n' "$CHANGED" | grep -Eq '^(package\.json|package-lock\.json)$' || [ ! -d node_modules/@monaco-editor/react ] || [ ! -d node_modules/monaco-editor ]; then
    echo "[Syndicate AI] Aggiornamento dipendenze frontend..."
    npm install || true
  fi
  if printf '%s\n' "$CHANGED" | grep -Eq '^(server/package\.json|server/package-lock\.json)$' || [ ! -d server/node_modules ]; then
    echo "[Syndicate AI] Aggiornamento dipendenze server..."
    npm --prefix server install || true
  fi
  echo "[Syndicate AI] Ricompilazione app desktop (--build)..."
  npm run install:desktop -- --build || echo "[Syndicate AI] Attenzione: install:desktop -- --build ha restituito un errore."
else
  echo "[Syndicate AI] git pull --ff-only fallito; riavvio versione precedente."
fi

echo "[Syndicate AI] Riavvio applicazione..."
if [ "$(uname -s)" = "Darwin" ]; then
  if [ -d "$HOME/Desktop/Syndicate AI.app" ]; then
    open "$HOME/Desktop/Syndicate AI.app"
  elif [ -d "$PROJECT_DIR/src-tauri/target/release/bundle/macos/Syndicate AI.app" ]; then
    open "$PROJECT_DIR/src-tauri/target/release/bundle/macos/Syndicate AI.app"
  elif [ -x "$PROJECT_DIR/src-tauri/target/release/synd-ai" ]; then
    nohup "$PROJECT_DIR/src-tauri/target/release/synd-ai" >/dev/null 2>&1 &
  fi
else
  if [ -x "$HOME/.synd-ai/synd-ai-launch.sh" ]; then
    nohup "$HOME/.synd-ai/synd-ai-launch.sh" >/dev/null 2>&1 &
  elif [ -x "$PROJECT_DIR/src-tauri/target/release/synd-ai" ]; then
    export WEBKIT_DISABLE_DMABUF_RENDERER="${{WEBKIT_DISABLE_DMABUF_RENDERER:-1}}"
    nohup "$PROJECT_DIR/src-tauri/target/release/synd-ai" >/dev/null 2>&1 &
  fi
fi
"#,
            log_q = log_q,
            node_q = node_q,
            pid = pid,
            project_q = project_q,
            branch_q = branch_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;
        let mut perms = std::fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        #[cfg(target_os = "linux")]
        {
            spawn_linux_terminal_script(&script_path)?;
        }
        #[cfg(not(target_os = "linux"))]
        {
            spawn("/usr/bin/env")
                .arg("bash")
                .arg(&script_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Impossibile avviare lo script di aggiornamento: {}", e))?;
        }
    }

    #[cfg(target_os = "windows")]
    {
        let script_path = helper_dir.join("run-update.ps1");
        let log_path = helper_dir.join("update.log");
        let project_q = ps_quote(&project_dir.to_string_lossy());
        let branch_q = ps_quote(&branch);
        let node_q = ps_quote(&node_dir);
        let log_q = ps_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"$ErrorActionPreference = 'Continue'
try {{ Start-Transcript -Path {log_q} -Append | Out-Null }} catch {{}}
Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Syndicate AI - Aggiornamento automatico" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

$nodeDir = {node_q}
$extraPaths = @()
if ($nodeDir -and (Test-Path $nodeDir)) {{ $extraPaths += $nodeDir }}
if (Test-Path 'C:\Program Files\nodejs') {{ $extraPaths += 'C:\Program Files\nodejs' }}
if (Test-Path "$env:LOCALAPPDATA\Programs\nodejs") {{ $extraPaths += "$env:LOCALAPPDATA\Programs\nodejs" }}
if (Test-Path "$env:USERPROFILE\.cargo\bin") {{ $extraPaths += "$env:USERPROFILE\.cargo\bin" }}
if (Test-Path 'C:\Program Files\Git\cmd') {{ $extraPaths += 'C:\Program Files\Git\cmd' }}
if ($extraPaths.Count -gt 0) {{
  $env:Path = ($extraPaths -join ';') + ';' + $env:Path
}}

Write-Host "Attendo chiusura di Syndicate AI (PID {pid})..." -ForegroundColor Yellow
Wait-Process -Id {pid} -Timeout 15 -ErrorAction SilentlyContinue
Get-Process -Name 'synd-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 1500

$projectDir = {project_q}
$branch = {branch_q}
$env:SYNDICATE_PROJECT_DIR = $projectDir
if ($nodeDir) {{ $env:SYNDICATE_NODE_DIR = $nodeDir }}
$env:NODE_OPTIONS = '--max-old-space-size=4096'
Set-Location $projectDir

$npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
if (-not $npmCmd) {{ $npmCmd = 'npm.cmd' }}

$updateOk = $false
$dirty = (git status --porcelain --untracked-files=no 2>$null | Out-String).Trim()
if ($dirty) {{
  Write-Host "Salvataggio modifiche locali temporanee (git stash)..." -ForegroundColor Yellow
  git stash push -m "syndicate-auto-update-backup"
}}

$oldHead = (git rev-parse HEAD 2>$null | Out-String).Trim()
Write-Host "Scaricamento aggiornamenti da origin/$branch..." -ForegroundColor Cyan
git pull --ff-only origin $branch
if ($LASTEXITCODE -eq 0) {{
  $changed = ''
  if ($oldHead) {{
    $changed = (git diff --name-only $oldHead HEAD 2>$null | Out-String)
  }}
  $needsRootInstall = ($changed -match '(?m)^(package\.json|package-lock\.json)\r?$') -or -not (Test-Path 'node_modules\@monaco-editor\react') -or -not (Test-Path 'node_modules\monaco-editor')
  if ($needsRootInstall) {{
    Write-Host "Aggiornamento dipendenze frontend..." -ForegroundColor Cyan
    & $npmCmd install
    if ($LASTEXITCODE -ne 0) {{
      Write-Host "Errore durante npm install (exit code $LASTEXITCODE)." -ForegroundColor Red
    }}
  }}
  $needsServerInstall = ($changed -match '(?m)^(server/package\.json|server/package-lock\.json)\r?$') -or -not (Test-Path 'server\node_modules')
  if ($needsServerInstall) {{
    Write-Host "Aggiornamento dipendenze server..." -ForegroundColor Cyan
    & $npmCmd --prefix server install
  }}
  Write-Host "Ricompilazione applicazione desktop (puo' richiedere 1-3 minuti)..." -ForegroundColor Cyan
  & $npmCmd run install:desktop -- --build
  if ($LASTEXITCODE -eq 0) {{
    $updateOk = $true
  }} else {{
    Write-Host "Errore durante install:desktop -- --build (exit code $LASTEXITCODE)." -ForegroundColor Red
  }}
}} else {{
  Write-Host "git pull --ff-only non riuscito (exit code $LASTEXITCODE); riavvio la versione attuale." -ForegroundColor Red
}}

if (-not $updateOk) {{
  Write-Host "Log completo: {log_q}" -ForegroundColor Yellow
  Start-Sleep -Seconds 12
}}

$releaseExe = Join-Path $projectDir 'src-tauri\target\release\synd-ai.exe'
$vbsLauncher = Join-Path $env:USERPROFILE '.synd-ai\synd-ai-launch.vbs'
Write-Host "Riavvio Syndicate AI..." -ForegroundColor Green
try {{ Stop-Transcript | Out-Null }} catch {{}}
if (Test-Path $releaseExe) {{
  Start-Process -FilePath $releaseExe -WorkingDirectory $projectDir
}} elseif (Test-Path $vbsLauncher) {{
  Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbsLauncher`""
}}
"#,
            log_q = log_q,
            node_q = node_q,
            pid = pid,
            project_q = project_q,
            branch_q = branch_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;

        let ps_bin = resolve_powershell_bin();
        Command::new(&ps_bin)
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Normal",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(0x00000010) // CREATE_NEW_CONSOLE: mostra il terminale con output live
            .spawn()
            .map_err(|e| format!("Impossibile avviare PowerShell per l'aggiornamento: {}", e))?;
    }

    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        request_exit();
    });

    Ok("Aggiornamento avviato.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_matching_release_installer_asset_for_platform() {
        let release_json = serde_json::json!({
            "assets": [
                {
                    "name": "Syndicate.AI_0.1.22_aarch64.dmg",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_aarch64.dmg"
                },
                {
                    "name": "Syndicate.AI_0.1.22_x64.dmg",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_x64.dmg"
                },
                {
                    "name": "Syndicate.AI_0.1.22_x64-setup.exe",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_x64-setup.exe"
                },
                {
                    "name": "Syndicate.AI_0.1.22_x64_en-US.msi",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_x64_en-US.msi"
                },
                {
                    "name": "Syndicate.AI-0.1.22-1.x86_64.rpm",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI-0.1.22-1.x86_64.rpm"
                },
                {
                    "name": "Syndicate.AI_0.1.22_amd64.deb",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_amd64.deb"
                },
                {
                    "name": "Syndicate.AI_0.1.22_amd64.AppImage",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_amd64.AppImage"
                }
            ]
        });

        let mac_arm = select_release_installer_asset_for(
            &release_json,
            "macos",
            "aarch64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Nsis,
        )
        .expect("macOS arm64 DMG should match");
        assert_eq!(mac_arm.0, "Syndicate.AI_0.1.22_aarch64.dmg");

        let mac_x64 = select_release_installer_asset_for(
            &release_json,
            "macos",
            "x86_64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Nsis,
        )
        .expect("macOS x64 DMG should match");
        assert_eq!(mac_x64.0, "Syndicate.AI_0.1.22_x64.dmg");

        let win_nsis = select_release_installer_asset_for(
            &release_json,
            "windows",
            "x86_64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Nsis,
        )
        .expect("Windows x64 NSIS exe should match");
        assert_eq!(win_nsis.0, "Syndicate.AI_0.1.22_x64-setup.exe");

        let win_msi = select_release_installer_asset_for(
            &release_json,
            "windows",
            "aarch64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Msi,
        )
        .expect("Windows MSI fallback should match on x64/arm64");
        assert_eq!(win_msi.0, "Syndicate.AI_0.1.22_x64_en-US.msi");

        let linux_rpm = select_release_installer_asset_for(
            &release_json,
            "linux",
            "x86_64",
            LinuxPackageKind::Rpm,
            WindowsInstallKind::Nsis,
        )
        .expect("Fedora/RPM Linux should match .rpm");
        assert_eq!(linux_rpm.0, "Syndicate.AI-0.1.22-1.x86_64.rpm");

        let linux_deb = select_release_installer_asset_for(
            &release_json,
            "linux",
            "x86_64",
            LinuxPackageKind::Deb,
            WindowsInstallKind::Nsis,
        )
        .expect("Debian/Ubuntu Linux should match .deb");
        assert_eq!(linux_deb.0, "Syndicate.AI_0.1.22_amd64.deb");

        let linux_appimage = select_release_installer_asset_for(
            &release_json,
            "linux",
            "x86_64",
            LinuxPackageKind::AppImage,
            WindowsInstallKind::Nsis,
        )
        .expect("Linux AppImage should match when APPIMAGE env is present");
        assert_eq!(linux_appimage.0, "Syndicate.AI_0.1.22_amd64.AppImage");
    }
}
