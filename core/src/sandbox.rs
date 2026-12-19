//! Sandbox dei comandi del terminale agente.
//!
//! Estratto da `src-tauri/src/agent.rs` (Fase 1): whitelist/blocklist dei binari,
//! blocco dei metacaratteri shell, protezione dei path sensibili, ed esecuzione
//! con timeout. Nessuna dipendenza da Tauri: è logica pura riusabile dal sidecar.
//!
//! Nota (Fase 1, primo affondo): l'esecuzione qui è **sincrona** e blocca il loop
//! del server per la durata del comando. Va bene per il primo affondo; la
//! variante asincrona/job-correlata arriverà con l'estrazione completa.

use serde::Serialize;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Timeout massimo per un comando del terminale agente.
pub const COMMAND_TIMEOUT_SECS: u64 = 60;
/// Limite di output catturato (stdout/stderr troncati singolarmente).
pub const MAX_OUTPUT_BYTES: usize = 128 * 1024;

pub const ALLOWED_COMMANDS: &[&str] = &[
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "bun",
    "node",
    "tsc",
    "tsx",
    "ts-node",
    "vite",
    "vitest",
    "jest",
    "deno",
    "eslint",
    "prettier",
    "cargo",
    "rustc",
    "rustfmt",
    "python",
    "python3",
    "pytest",
    "pip",
    "pip3",
    "uv",
    "ruff",
    "php",
    "composer",
    "go",
    "mvn",
    "gradle",
    "dotnet",
    "git",
    "ls",
    "dir",
    "pwd",
    "echo",
    "cat",
];

pub const BLOCKED_COMMANDS: &[&str] = &[
    "rm",
    "rmdir",
    "del",
    "erase",
    "format",
    "mkfs",
    "fdisk",
    "diskutil",
    "dd",
    "shutdown",
    "reboot",
    "halt",
    "poweroff",
    "chmod",
    "chown",
    "sudo",
    "su",
    "doas",
    "curl",
    "wget",
    "powershell",
    "pwsh",
    "cmd",
    "bash",
    "sh",
    "zsh",
    "fish",
    "kill",
    "pkill",
    "killall",
    "reg",
    "sc",
];

/// Blocca l'accesso a file/cartelle sensibili (.git, .env, .pem, .key, chiavi SSH, secret/credentials)
/// senza creare falsi positivi su normali file sorgente (es. keyboard.ts, .env.example).
pub fn is_sensitive_path(path: &str) -> bool {
    let clean = path.trim().replace('\\', "/").to_ascii_lowercase();
    if clean.is_empty() {
        return false;
    }

    let is_safe_env_template = |name: &str| {
        matches!(
            name,
            ".env.example" | ".env.sample" | ".env.template" | ".env.dist"
        )
    };

    for seg in clean.split('/').filter(|s| !s.is_empty() && *s != ".") {
        if matches!(seg, ".git" | ".ssh" | ".aws" | ".gnupg" | ".envrc") {
            return true;
        }
        if seg == ".env" || (seg.starts_with(".env.") && !is_safe_env_template(seg)) {
            return true;
        }
    }

    let base = clean.rsplit('/').next().unwrap_or(clean.as_str());
    if base.ends_with(".pem")
        || base.ends_with(".key")
        || base.ends_with(".p12")
        || base.ends_with(".pfx")
        || base.ends_with(".jks")
        || base.ends_with(".keystore")
        || base.ends_with(".kdbx")
        || base == "credentials.json"
        || base == "authorized_keys"
        || base == "known_hosts"
        || base.starts_with("id_rsa")
        || base.starts_with("id_ed25519")
        || base.starts_with("id_ecdsa")
        || base.starts_with("id_dsa")
        || base.starts_with("service-account")
        || base.contains("secret")
    {
        return true;
    }

    false
}

/// Verifica se un argomento CLI punta o fa riferimento a un file sensibile bloccato.
fn is_sensitive_command_arg(normalized_prog: &str, arg: &str) -> bool {
    let trimmed = arg.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return false;
    }

    let value_part = if let Some((_, rhs)) = trimmed.split_once('=') {
        rhs.trim().trim_matches('"').trim_matches('\'')
    } else {
        trimmed
    };

    if is_sensitive_path(trimmed) || is_sensitive_path(value_part) {
        return true;
    }

    // Blocca riferimenti diretti a .env/.pem/.git anche dentro snippet inline (es. python -c "open('.env')")
    let low = trimmed.to_ascii_lowercase();
    let is_script_runner = matches!(normalized_prog, "python" | "python3" | "node");
    let mentions_env = (low.contains(".env")
        && !low.contains(".env.example")
        && !low.contains(".env.sample")
        && !low.contains(".env.template"))
        || low.contains(".envrc");

    if mentions_env
        || low.contains(".pem")
        || low.contains(".git/")
        || low.contains("\\.git\\")
        || low.contains("id_rsa")
        || low.contains("id_ed25519")
    {
        return true;
    }

    if is_script_runner && (low.contains(".key") || low.contains("secret")) {
        return true;
    }

    false
}

/// Parsifica la riga di comando senza passare da shell, bloccando operatori di chaining/redirect.
///
/// Ritorna `(programma, argomenti)` oppure un errore con il motivo del blocco.
pub fn parse_and_validate_command(raw_cmd: &str) -> Result<(String, Vec<String>), String> {
    let trimmed = raw_cmd.trim();
    if trimmed.is_empty() {
        return Err("Comando vuoto.".to_string());
    }
    if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains('\0') {
        return Err("Comandi multi-riga non permessi per sicurezza.".to_string());
    }

    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut chars = trimmed.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_single {
            if ch == '\'' {
                in_single = false;
            } else {
                current.push(ch);
            }
            continue;
        }
        if in_double {
            if ch == '"' {
                in_double = false;
            } else if ch == '\\' {
                if let Some(next_ch) = chars.next() {
                    current.push(next_ch);
                }
            } else {
                current.push(ch);
            }
            continue;
        }

        match ch {
            '\'' => in_single = true,
            '"' => in_double = true,
            ';' | '|' | '&' | '>' | '<' | '`' => {
                return Err(format!(
                    "Operatore shell '{}' bloccato dalla policy di sicurezza.",
                    ch
                ));
            }
            '$' => {
                if matches!(chars.peek(), Some('(') | Some('{')) {
                    return Err("Espansione shell `$(...)` bloccata per sicurezza.".to_string());
                }
                current.push(ch);
            }
            c if c.is_whitespace() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(ch),
        }
    }

    if in_single || in_double {
        return Err("Virgolette non bilanciate nel comando.".to_string());
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    if tokens.is_empty() {
        return Err("Comando vuoto.".to_string());
    }

    let program = tokens[0].clone();
    let args = tokens[1..].to_vec();

    // Vieta path assoluti sull'eseguibile e normalizza estensioni (.exe/.cmd)
    if program.contains('/') || program.contains('\\') {
        return Err("Specifica solo il nome del comando (senza percorsi assoluti).".to_string());
    }
    let normalized_prog = program
        .to_lowercase()
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat")
        .to_string();

    if BLOCKED_COMMANDS.contains(&normalized_prog.as_str()) {
        return Err(format!(
            "Comando pericoloso '{}' bloccato dalla whitelist di sicurezza.",
            program
        ));
    }

    if !ALLOWED_COMMANDS.contains(&normalized_prog.as_str()) {
        return Err(format!(
            "Comando '{}' non presente nella whitelist permessa (npm, cargo, python, pytest, node, tsc, git, go, ...).",
            program
        ));
    }

    for arg in &args {
        let lower_arg = arg.to_lowercase();
        if lower_arg == "--no-preserve-root"
            || lower_arg == "-rf"
            || lower_arg == "-fr"
            || lower_arg == "/s"
            || lower_arg == "/q"
        {
            return Err(format!("Flag pericoloso '{}' bloccato.", arg));
        }
        if arg.contains("..") {
            return Err("Argomenti con `..` bloccati dalla sandbox.".to_string());
        }
        if is_sensitive_command_arg(&normalized_prog, arg) {
            return Err(format!(
                "Security Policy: Command argument '{}' targets a blocked sensitive file.",
                arg
            ));
        }
    }

    if normalized_prog == "git" {
        if let Some(sub) = args.first() {
            let sub_low = sub.to_lowercase();
            let allowed_git = [
                "status",
                "diff",
                "log",
                "branch",
                "show",
                "rev-parse",
                "ls-files",
                "check-ignore",
                "add",
                "commit",
            ];
            if !allowed_git.contains(&sub_low.as_str()) {
                return Err(format!(
                    "Sottocomando `git {}` non consentito dal terminale agente.",
                    sub
                ));
            }
        }
    }

    Ok((program, args))
}

/// Esito di un comando eseguito nella sandbox (forma compatibile con `CommandOutputResult`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutput {
    pub command: String,
    pub working_dir: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub success: bool,
    pub duration_ms: u64,
    pub timestamp: u64,
}

/// Factory di spawn di default per il sidecar standalone: `Command::new` con la
/// finestra soppressa su Windows. Il crate Tauri inietta invece `silent_command`
/// (che risolve il PATH GUI-safe), così lo stesso runner resta condiviso.
pub fn default_spawn(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Valida ed esegue un comando confinato nella cartella del progetto.
///
/// - `command`: riga di comando, validata via [`parse_and_validate_command`].
/// - `project_root`: radice del progetto; `working_dir_raw` vi è confinata.
/// - `working_dir_raw`: cartella di lavoro relativa al progetto; `None`/vuota → root.
/// - `spawn`: factory per costruire il [`Command`] (PATH/ambiente dipendono dall'host).
pub fn run_command<F>(
    command: &str,
    project_root: &Path,
    working_dir_raw: Option<&str>,
    spawn: F,
) -> Result<CommandOutput, String>
where
    F: Fn(&str) -> Command,
{
    let (program, args) = parse_and_validate_command(command)?;

    let work_path = match working_dir_raw {
        Some(wd) if !wd.trim().is_empty() => {
            let (resolved, _) = crate::paths::resolve_sandboxed_path(project_root, wd, true)?;
            if !resolved.is_dir() {
                return Err("workingDir non è una cartella valida.".to_string());
            }
            resolved
        }
        _ => project_root.to_path_buf(),
    };

    let cmd_str = command.trim().to_string();
    let work_dir_str = work_path.to_string_lossy().to_string();
    let started = Instant::now();

    let mut cmd = spawn(&program);
    cmd.args(&args)
        .current_dir(&work_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Impossibile avviare '{}': {}", program, e))?;

    let timeout = Duration::from_secs(COMMAND_TIMEOUT_SECS);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "Comando '{}' interrotto per timeout dopo {}s.",
                        cmd_str, COMMAND_TIMEOUT_SECS
                    ));
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(e) => return Err(format!("Errore attesa processo '{}': {}", program, e)),
        }
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Errore lettura output '{}': {}", program, e))?;

    Ok(CommandOutput {
        command: cmd_str,
        working_dir: work_dir_str,
        stdout: truncate_utf8(output.stdout),
        stderr: truncate_utf8(output.stderr),
        exit_code: output.status.code().unwrap_or(-1),
        success: output.status.success(),
        duration_ms: started.elapsed().as_millis() as u64,
        timestamp: current_epoch_ms(),
    })
}

fn truncate_utf8(bytes: Vec<u8>) -> String {
    if bytes.len() <= MAX_OUTPUT_BYTES {
        String::from_utf8_lossy(&bytes).to_string()
    } else {
        let mut s = String::from_utf8_lossy(&bytes[..MAX_OUTPUT_BYTES]).to_string();
        s.push_str("\n... [output troncato a 128 KB]");
        s
    }
}

fn current_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_whitelisted_command_with_args() {
        let (program, args) = parse_and_validate_command("node --version").unwrap();
        assert_eq!(program, "node");
        assert_eq!(args, vec!["--version"]);
    }

    #[test]
    fn accepts_git_read_subcommand() {
        let (program, args) = parse_and_validate_command("git status --porcelain").unwrap();
        assert_eq!(program, "git");
        assert_eq!(args, vec!["status", "--porcelain"]);
    }

    #[test]
    fn blocks_dangerous_binary() {
        let e = parse_and_validate_command("rm -rf /").unwrap_err();
        assert!(e.contains("bloccato"), "unexpected error: {e}");
    }

    #[test]
    fn blocks_non_whitelisted_binary() {
        let e = parse_and_validate_command("which node").unwrap_err();
        assert!(e.contains("whitelist"), "unexpected error: {e}");
    }

    #[test]
    fn blocks_shell_operator() {
        let e = parse_and_validate_command("node a.js && rm x").unwrap_err();
        assert!(e.contains("Operatore shell"), "unexpected error: {e}");
    }

    #[test]
    fn blocks_sensitive_argument() {
        let e = parse_and_validate_command("cat .env").unwrap_err();
        assert!(e.contains("sensitive") || e.contains("Security Policy"), "unexpected error: {e}");
    }

    #[test]
    fn blocks_parent_traversal() {
        let e = parse_and_validate_command("ls ../secrets").unwrap_err();
        assert!(e.contains(".."), "unexpected error: {e}");
    }

    #[test]
    fn blocks_git_write_subcommand() {
        let e = parse_and_validate_command("git push origin main").unwrap_err();
        assert!(e.contains("push"), "unexpected error: {e}");
    }

    #[test]
    fn blocks_absolute_program_path() {
        let e = parse_and_validate_command("/usr/bin/node --version").unwrap_err();
        assert!(e.contains("percorsi assoluti"), "unexpected error: {e}");
    }
}
