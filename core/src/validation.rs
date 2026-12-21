//! Validazione CPU-parallela e runtime smoke test dei file di progetto.
//!
//! Estratto da `src-tauri/src/agent.rs`: validatori rapidi (`node --check`,
//! `tsc --noEmit`, `json-parse`, `php -l`, `py_compile`, `cargo check --all-targets`) eseguiti
//! in parallelo sui core locali, più uno smoke test runtime (DOM/JS e backend
//! Python). Lo spawn dei processi è **iniettato** (`F: Fn(&str) -> Command + Sync`)
//! così la stessa logica gira nel crate Tauri (`silent_command`, PATH GUI-safe) e
//! nel sidecar ([`crate::sandbox::default_spawn`]).

use crate::paths::resolve_sandboxed_path;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuValidationIssue {
    pub file: String,
    pub tool: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuValidationResult {
    pub success: bool,
    pub checked_files: usize,
    pub threads_used: usize,
    pub duration_ms: u64,
    pub summary: String,
    pub issues: Vec<CpuValidationIssue>,
}

/// Fix 3.49 (classe 5) — file di overlay per il gate "red-before-fix": un modulo sorgente
/// PRE-ESISTENTE toccato da un piano di bug-fix, col contenuto che aveva **prima** del fix.
/// Il core lo usa per ripristinare temporaneamente lo stato pre-fix ed esigere che il test di
/// regressione aggiunto sia **ROSSO** senza il fix (altrimenti non riproduce il difetto segnalato).
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegressionOverlayFile {
    pub path: String,
    pub content: String,
}

/// Rimuove le sequenze di escape ANSI/SGR (es. `\x1b[1m`, `\x1b[91m`) prodotte da
/// `cargo`, `tsc`, ecc. senza un terminale a colori, così i messaggi di errore
/// mostrati all'utente e al modello restano leggibili e privi di rumore.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                // Consuma i parametri della sequenza CSI fino al byte finale (lettera).
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

/// Estrae la "chiave" di una riga diagnostica (messaggio senza la posizione), così che
/// errori identici ripetuti su righe diverse (es. lo stesso `E0277` in 4 punti del file)
/// vengano conteggiati invece di occupare spazio prezioso — e venire troncati — più volte.
fn diagnostic_message_key(line: &str) -> String {
    let trimmed = line.trim();
    let parts: Vec<&str> = trimmed.split(": ").collect();
    if let Some(idx) = parts
        .iter()
        .position(|p| p.starts_with("error") || p.starts_with("warning"))
    {
        parts[idx..].join(": ")
    } else {
        trimmed.to_string()
    }
}

/// Comprime le righe diagnostiche identiche in una sola riga con il conteggio delle
/// occorrenze, mantenendo l'ordine di prima comparsa. Serve a evitare che il cap di
/// lunghezza tagli errori **distinti** presenti più in basso nell'output di `cargo`/`tsc`
/// (che il modello deve poter vedere tutti per correggerli nello stesso giro).
pub fn compact_repeated_diagnostics(raw: &str) -> String {
    let mut order: Vec<String> = Vec::new();
    let mut first: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for line in raw.lines() {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            continue;
        }
        let key = diagnostic_message_key(trimmed);
        if !first.contains_key(&key) {
            first.insert(key.clone(), trimmed.to_string());
            order.push(key.clone());
        }
        *counts.entry(key).or_insert(0) += 1;
    }
    let mut out = String::new();
    for key in order {
        let line = &first[&key];
        out.push_str(line);
        let n = counts[&key];
        if n > 1 {
            out.push_str(&format!("  (x{} volte)", n));
        }
        out.push('\n');
    }
    out.trim_end().to_string()
}

fn run_quick_validator<F>(
    program: &str,
    args: &[&str],
    cwd: &Path,
    spawn: &F,
) -> Option<Result<(), String>>
where
    F: Fn(&str) -> Command + Sync,
{
    let output = match spawn(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
    {
        Ok(out) => out,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => return Some(Err(e.to_string())),
    };

    if output.status.success() {
        Some(Ok(()))
    } else {
        let stderr = strip_ansi(&String::from_utf8_lossy(&output.stderr))
            .trim()
            .to_string();
        let stdout = strip_ansi(&String::from_utf8_lossy(&output.stdout))
            .trim()
            .to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        // Comprimi gli errori identici ripetuti prima di applicare il cap, così tutti gli
        // errori *distinti* restano visibili al modello (evita il troncamento a metà).
        let compact = compact_repeated_diagnostics(&msg);
        Some(Err(compact.chars().take(2000).collect()))
    }
}

/// Diagnostica in Rust puro eventuali parentesi `(`, `{`, `[`, commenti o stringhe/template non chiusi
/// indicando la riga esatta di apertura (fondamentale su `Unexpected end of input` di `node --check` e come fallback offline).
pub fn diagnose_js_balance_issues(content: &str) -> Option<String> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum State {
        Normal,
        SingleQuote,
        DoubleQuote,
        Template,
        LineComment,
        BlockComment,
    }

    let bytes = content.as_bytes();
    let mut stack: Vec<(char, usize)> = Vec::new();
    let mut template_expr_depths: Vec<usize> = Vec::new();
    let mut state = State::Normal;
    let mut state_start_line = 1usize;
    let mut line = 1usize;
    let mut i = 0usize;
    let mut escaped = false;
    let mut errors: Vec<String> = Vec::new();

    while i < bytes.len() {
        let b = bytes[i];
        let next = bytes.get(i + 1).copied();

        if b == b'\n' {
            line += 1;
            if state == State::LineComment {
                state = State::Normal;
            }
            escaped = false;
            i += 1;
            continue;
        }

        match state {
            State::LineComment => {
                i += 1;
                continue;
            }
            State::BlockComment => {
                if b == b'*' && next == Some(b'/') {
                    state = State::Normal;
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }
            State::SingleQuote => {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'\'' {
                    state = State::Normal;
                }
                i += 1;
                continue;
            }
            State::DoubleQuote => {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    state = State::Normal;
                }
                i += 1;
                continue;
            }
            State::Template => {
                if escaped {
                    escaped = false;
                    i += 1;
                    continue;
                }
                if b == b'\\' {
                    escaped = true;
                    i += 1;
                    continue;
                }
                if b == b'$' && next == Some(b'{') {
                    template_expr_depths.push(stack.len());
                    stack.push(('{', line));
                    state = State::Normal;
                    i += 2;
                    continue;
                }
                if b == b'`' {
                    state = State::Normal;
                }
                i += 1;
                continue;
            }
            State::Normal => {}
        }

        if b == b'/' && next == Some(b'/') {
            state = State::LineComment;
            i += 2;
            continue;
        }
        if b == b'/' && next == Some(b'*') {
            state = State::BlockComment;
            state_start_line = line;
            i += 2;
            continue;
        }
        if b == b'\'' {
            state = State::SingleQuote;
            state_start_line = line;
            i += 1;
            continue;
        }
        if b == b'"' {
            state = State::DoubleQuote;
            state_start_line = line;
            i += 1;
            continue;
        }
        if b == b'`' {
            state = State::Template;
            state_start_line = line;
            i += 1;
            continue;
        }

        match b {
            b'(' | b'{' | b'[' => {
                stack.push((b as char, line));
            }
            b')' | b'}' | b']' => {
                let expected = match b {
                    b')' => '(',
                    b'}' => '{',
                    _ => '[',
                };
                match stack.last().copied() {
                    Some((open_ch, _open_line)) if open_ch == expected => {
                        stack.pop();
                        if b == b'}' && template_expr_depths.last().copied() == Some(stack.len()) {
                            template_expr_depths.pop();
                            state = State::Template;
                        }
                    }
                    Some((open_ch, open_line)) => {
                        errors.push(format!(
                            "Parentesi/graffa errata '{}' alla riga {} (era aperta '{}' alla riga {})",
                            b as char, line, open_ch, open_line
                        ));
                        break;
                    }
                    None => {
                        errors.push(format!(
                            "Chiusura '{}' inattesa alla riga {} senza apertura corrispondente",
                            b as char, line
                        ));
                        break;
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }

    match state {
        State::Template => errors.push(format!(
            "Template literal (`) aperto alla riga {} e mai chiuso",
            state_start_line
        )),
        State::BlockComment => errors.push(format!(
            "Commento /* aperto alla riga {} e mai chiuso",
            state_start_line
        )),
        State::SingleQuote | State::DoubleQuote => errors.push(format!(
            "Stringa aperta alla riga {} e mai chiusa",
            state_start_line
        )),
        _ => {}
    }

    if !stack.is_empty() {
        let preview: Vec<String> = stack
            .iter()
            .rev()
            .take(5)
            .map(|(ch, ln)| format!("'{}' (riga {})", ch, ln))
            .collect();
        errors.push(format!("Blocchi aperti e non chiusi a fine file: {}", preview.join(", ")));
    }

    if errors.is_empty() {
        None
    } else {
        Some(errors.join(" | "))
    }
}

/// Estrae i blocchi `<script>...</script>` inline (escludendo script esterni `src=` e blocchi JSON)
/// restituendo `(riga_di_inizio_1_based, contenuto_js)` per la validazione sintattica HTML.
pub fn extract_inline_html_scripts(html: &str) -> Vec<(usize, String)> {
    let lower = html.to_ascii_lowercase();
    let mut scripts = Vec::new();
    let mut cursor = 0usize;

    while let Some(rel_open) = lower[cursor..].find("<script") {
        let tag_start = cursor + rel_open;
        let after_tag_name = tag_start + 7;
        let next_ch = lower.as_bytes().get(after_tag_name).copied();
        if let Some(ch) = next_ch {
            if !matches!(ch, b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/') {
                cursor = after_tag_name;
                continue;
            }
        }
        let Some(rel_tag_end) = lower[tag_start..].find('>') else {
            break;
        };
        let open_end = tag_start + rel_tag_end + 1;
        let open_tag_slice = &lower[tag_start..open_end];
        if open_tag_slice.ends_with("/>") {
            cursor = open_end;
            continue;
        }
        let Some(rel_close) = lower[open_end..].find("</script") else {
            // <script> mai chiuso: verifica comunque tutto il resto del file
            let start_line = 1 + html[..open_end].bytes().filter(|&b| b == b'\n').count();
            let body = html[open_end..].to_string();
            if !body.trim().is_empty() {
                scripts.push((start_line, body));
            }
            break;
        };
        let close_start = open_end + rel_close;
        let is_external_src = open_tag_slice.contains("src=");
        let is_non_js_type = open_tag_slice.contains("application/json")
            || open_tag_slice.contains("application/ld+json")
            || open_tag_slice.contains("text/template");
        if !is_external_src && !is_non_js_type {
            let body = html[open_end..close_start].to_string();
            if !body.trim().is_empty() {
                let start_line = 1 + html[..open_end].bytes().filter(|&b| b == b'\n').count();
                scripts.push((start_line, body));
            }
        }
        cursor = close_start + 9;
    }

    scripts
}

fn validate_js_string_snippet<F>(
    project_root: &Path,
    rel_file: &str,
    content: &str,
    line_offset: usize,
    spawn: &F,
) -> Option<CpuValidationIssue>
where
    F: Fn(&str) -> Command + Sync,
{
    let diag = diagnose_js_balance_issues(content);
    let temp_name = format!(
        "synd_html_script_chk_{}_{}.js",
        std::process::id(),
        crate::now_ms()
    );
    let temp_path = std::env::temp_dir().join(temp_name);
    let write_ok = fs::write(&temp_path, content).is_ok();
    let node_res = if write_ok {
        let abs_str = temp_path.to_string_lossy().to_string();
        let res = run_quick_validator("node", &["--check", &abs_str], project_root, spawn);
        let _ = fs::remove_file(&temp_path);
        res
    } else {
        None
    };

    match node_res {
        Some(Err(msg)) => {
            let full_msg = match diag {
                Some(d) => format!("Inline <script> da riga {}: {}\nDettaglio delimitatori: {}", line_offset, msg, d),
                None => format!("Inline <script> da riga {}: {}", line_offset, msg),
            };
            Some(CpuValidationIssue {
                file: rel_file.to_string(),
                tool: "html-script-check".to_string(),
                message: full_msg,
            })
        }
        None => diag.map(|d| CpuValidationIssue {
            file: rel_file.to_string(),
            tool: "html-script-balance".to_string(),
            message: format!("Inline <script> da riga {}: {}", line_offset, d),
        }),
        Some(Ok(())) => None,
    }
}

pub fn validate_project_files_parallel<F>(
    project_root: &Path,
    relative_paths: &[String],
    spawn: &F,
) -> CpuValidationResult
where
    F: Fn(&str) -> Command + Sync,
{
    let started = Instant::now();
    let mut seen = HashSet::new();
    let mut targets: Vec<(String, PathBuf, String)> = Vec::new();
    let mut has_ts = false;
    let mut has_rs = false;
    let mut has_node_src = false;

    for raw in relative_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
            continue;
        }
        if let Ok((resolved, rel)) = resolve_sandboxed_path(project_root, trimmed, false) {
            if !resolved.is_file() {
                continue;
            }
            let ext = resolved
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if ext == "ts" || ext == "tsx" || ext == "mts" || ext == "cts" {
                has_ts = true;
                has_node_src = true;
            } else if ext == "rs" {
                has_rs = true;
            } else if ext == "js" || ext == "mjs" || ext == "cjs" || ext == "jsx" {
                has_node_src = true;
            }
            targets.push((rel, resolved, ext));
        }
    }

    let local_tsc = if cfg!(target_os = "windows") {
        project_root.join("node_modules/.bin/tsc.cmd")
    } else {
        project_root.join("node_modules/.bin/tsc")
    };
    let ts_root_has_config = has_ts && project_root.join("tsconfig.json").is_file();
    let rs_manifest = if has_rs {
        detect_cargo_manifest(project_root)
    } else {
        None
    };

    // Step "suite di test del progetto": solo se il progetto definisce davvero dei test e i file
    // toccati sono pertinenti (sorgenti Node o crate Rust), per non eseguire la suite a vuoto.
    let node_test_step = has_node_src && package_json_has_test_script(project_root);
    let rust_test_step = rs_manifest.is_some();

    let total_tasks = targets.len()
        + usize::from(ts_root_has_config)
        + usize::from(rs_manifest.is_some())
        + usize::from(node_test_step)
        + usize::from(rust_test_step);
    if total_tasks == 0 {
        return CpuValidationResult {
            success: true,
            checked_files: 0,
            threads_used: 0,
            duration_ms: 0,
            summary: "Nessun file da validare su CPU.".to_string(),
            issues: Vec::new(),
        };
    }

    let available_cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let worker_threads = total_tasks.min(available_cpus.max(1)).clamp(1, 32);
    let next_idx = AtomicUsize::new(0);
    let issues_lock = Mutex::new(Vec::<CpuValidationIssue>::new());

    std::thread::scope(|scope| {
        for _ in 0..worker_threads {
            scope.spawn(|| loop {
                let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                if idx >= targets.len() {
                    break;
                }
                let (rel, abs, ext) = &targets[idx];
                let abs_str = abs.to_string_lossy().to_string();

                match ext.as_str() {
                    "json" => match fs::read_to_string(abs) {
                        Ok(content) => {
                            if let Err(err) = serde_json::from_str::<serde_json::Value>(&content) {
                                if let Ok(mut guard) = issues_lock.lock() {
                                    guard.push(CpuValidationIssue {
                                        file: rel.clone(),
                                        tool: "json-parse".to_string(),
                                        message: err.to_string(),
                                    });
                                }
                            }
                        }
                        Err(err) => {
                            if let Ok(mut guard) = issues_lock.lock() {
                                guard.push(CpuValidationIssue {
                                    file: rel.clone(),
                                    tool: "fs-read".to_string(),
                                    message: err.to_string(),
                                });
                            }
                        }
                    },
                    "js" | "mjs" | "cjs" => {
                        let diag = fs::read_to_string(abs)
                            .ok()
                            .and_then(|c| diagnose_js_balance_issues(&c));
                        match run_quick_validator("node", &["--check", &abs_str], project_root, spawn) {
                            Some(Err(msg)) => {
                                let full_msg = match diag {
                                    Some(d) => format!("{}\nDettaglio delimitatori: {}", msg, d),
                                    None => msg,
                                };
                                if let Ok(mut guard) = issues_lock.lock() {
                                    guard.push(CpuValidationIssue {
                                        file: rel.clone(),
                                        tool: "node --check".to_string(),
                                        message: full_msg,
                                    });
                                }
                            }
                            None => {
                                if let Some(d) = diag {
                                    if let Ok(mut guard) = issues_lock.lock() {
                                        guard.push(CpuValidationIssue {
                                            file: rel.clone(),
                                            tool: "js-balance-check".to_string(),
                                            message: d,
                                        });
                                    }
                                }
                            }
                            Some(Ok(())) => {}
                        }
                    }
                    "html" | "htm" => {
                        if let Ok(html_content) = fs::read_to_string(abs) {
                            for (start_line, script_body) in
                                extract_inline_html_scripts(&html_content)
                            {
                                if let Some(issue) = validate_js_string_snippet(
                                    project_root,
                                    rel,
                                    &script_body,
                                    start_line,
                                    spawn,
                                ) {
                                    if let Ok(mut guard) = issues_lock.lock() {
                                        guard.push(issue);
                                    }
                                    break;
                                }
                            }
                        }
                    }
                    "ts" | "tsx" | "mts" | "cts" => {
                        let diag = fs::read_to_string(abs)
                            .ok()
                            .and_then(|c| diagnose_js_balance_issues(&c));
                        let ts_node_res = if ext == "ts" || ext == "mts" || ext == "cts" {
                            run_quick_validator(
                                "node",
                                &[
                                    "-e",
                                    "const fs=require('fs'), m=require('module'); const src=fs.readFileSync(process.argv[1],'utf8'); if (typeof m.stripTypeScriptTypes==='function'){ m.stripTypeScriptTypes(src); }",
                                    &abs_str,
                                ],
                                project_root,
                                spawn,
                            )
                        } else {
                            None
                        };
                        match ts_node_res {
                            Some(Err(msg)) => {
                                let full_msg = match diag {
                                    Some(d) => format!("{}\nDettaglio delimitatori: {}", msg, d),
                                    None => msg,
                                };
                                if let Ok(mut guard) = issues_lock.lock() {
                                    guard.push(CpuValidationIssue {
                                        file: rel.clone(),
                                        tool: "ts-syntax-check".to_string(),
                                        message: full_msg,
                                    });
                                }
                            }
                            _ => {
                                if let Some(d) = diag {
                                    if let Ok(mut guard) = issues_lock.lock() {
                                        guard.push(CpuValidationIssue {
                                            file: rel.clone(),
                                            tool: "ts-balance-check".to_string(),
                                            message: d,
                                        });
                                    }
                                }
                            }
                        }
                    }
                    "php" | "phtml" => {
                        if let Some(Err(msg)) = run_quick_validator("php", &["-l", &abs_str], project_root, spawn) {
                            if let Ok(mut guard) = issues_lock.lock() {
                                guard.push(CpuValidationIssue {
                                    file: rel.clone(),
                                    tool: "php -l".to_string(),
                                    message: msg,
                                });
                            }
                        }
                    }
                    "py" => {
                        let py_res = run_quick_validator(
                            "python3",
                            &["-m", "py_compile", &abs_str],
                            project_root,
                            spawn,
                        )
                        .or_else(|| {
                            run_quick_validator(
                                "python",
                                &["-m", "py_compile", &abs_str],
                                project_root,
                                spawn,
                            )
                        });
                        if let Some(Err(msg)) = py_res {
                            if let Ok(mut guard) = issues_lock.lock() {
                                guard.push(CpuValidationIssue {
                                    file: rel.clone(),
                                    tool: "py_compile".to_string(),
                                    message: msg,
                                });
                            }
                        }
                    }
                    _ => {}
                }
            });
        }

        if ts_root_has_config {
            scope.spawn(|| {
                let tsc_bin = if local_tsc.exists() {
                    local_tsc.to_string_lossy().to_string()
                } else {
                    "tsc".to_string()
                };
                if let Some(Err(msg)) =
                    run_quick_validator(&tsc_bin, &["--noEmit"], project_root, spawn)
                {
                    if let Ok(mut guard) = issues_lock.lock() {
                        guard.push(CpuValidationIssue {
                            file: "tsconfig.json".to_string(),
                            tool: "tsc --noEmit".to_string(),
                            message: msg,
                        });
                    }
                }
            });
        }

        if let Some(manifest) = rs_manifest.as_ref() {
            scope.spawn(|| {
                let result = run_quick_validator(
                    "cargo",
                    &[
                        "check",
                        "--all-targets",
                        "--manifest-path",
                        manifest,
                        "--message-format=short",
                    ],
                    project_root,
                    spawn,
                );
                // `None` = binario assente dal PATH. Non è un successo: senza `cargo` il crate
                // Rust non è stato validato, quindi NON dobbiamo dichiarare l'esito "verde".
                let message = match result {
                    Some(Ok(())) => None,
                    Some(Err(msg)) => Some(msg),
                    None => Some(
                        "cargo non trovato nel PATH: validazione Rust non eseguita (il crate potrebbe non compilare)."
                            .to_string(),
                    ),
                };
                if let Some(message) = message {
                    if let Ok(mut guard) = issues_lock.lock() {
                        guard.push(CpuValidationIssue {
                            file: manifest.clone(),
                            tool: "cargo check".to_string(),
                            message,
                        });
                    }
                }
            });
        }

        // Suite di test del progetto: il gate NON deve dichiarare "verde" un progetto i cui test
        // sono rossi (il solo `tsc`/`cargo check` compila ma non esegue). Nota: per Rust,
        // `cargo check` e `cargo test` serializzano sul lock della build dir di Cargo.
        if node_test_step {
            scope.spawn(|| {
                let pm = detect_package_manager(project_root);
                let tool_label = format!("{pm} test");
                if let Some(issue) = run_project_test_step(
                    pm,
                    &["test"],
                    project_root,
                    "package.json",
                    &tool_label,
                    PROJECT_TEST_TIMEOUT_MS,
                    spawn,
                ) {
                    if let Ok(mut guard) = issues_lock.lock() {
                        guard.push(issue);
                    }
                }
            });
        }

        if rust_test_step {
            scope.spawn(|| {
                if let Some(issue) = run_project_test_step(
                    "cargo",
                    &["test", "--no-fail-fast"],
                    project_root,
                    "Cargo.toml",
                    "cargo test",
                    PROJECT_TEST_TIMEOUT_MS,
                    spawn,
                ) {
                    if let Ok(mut guard) = issues_lock.lock() {
                        guard.push(issue);
                    }
                }
            });
        }
    });

    let issues = issues_lock.into_inner().unwrap_or_default();
    let duration_ms = started.elapsed().as_millis() as u64;
    let success = issues.is_empty();
    let summary = if success {
        format!(
            "CPU validation OK: {} file in {}ms ({} thread).",
            targets.len(),
            duration_ms,
            worker_threads
        )
    } else {
        format!(
            "CPU validation: {} errori trovati su {} file in {}ms.",
            issues.len(),
            targets.len(),
            duration_ms
        )
    };

    CpuValidationResult {
        success,
        checked_files: targets.len(),
        threads_used: worker_threads,
        duration_ms,
        summary,
        issues,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSmokeResult {
    pub success: bool,
    pub duration_ms: u64,
    pub checks_run: Vec<String>,
    pub summary: String,
    pub issues: Vec<CpuValidationIssue>,
}

fn run_smoke_cmd_with_timeout<F>(
    program: &str,
    args: &[&str],
    cwd: &Path,
    extra_env: &[(&str, &str)],
    timeout_ms: u64,
    spawn: &F,
) -> Option<Result<String, String>>
where
    F: Fn(&str) -> Command + Sync,
{
    let mut cmd = spawn(program);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => return Some(Err(e.to_string())),
    };

    let deadline = Instant::now() + std::time::Duration::from_millis(timeout_ms);
    loop {
        match child.try_wait() {
            Ok(Some(_status)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Some(Err(format!(
                        "Timeout dopo {}ms eseguendo `{}` (possibile loop o server bloccante)",
                        timeout_ms, program
                    )));
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(e) => return Some(Err(e.to_string())),
        }
    }

    let output = match child.wait_with_output() {
        Ok(out) => out,
        Err(e) => return Some(Err(e.to_string())),
    };
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if output.status.success() {
        Some(Ok(stdout))
    } else {
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        Some(Err(msg.chars().take(1500).collect()))
    }
}

/// Timeout massimo per l'esecuzione della suite di test del progetto nel gate di validazione
/// (`npm test` / `cargo test`): evita che un test bloccante o in loop blocchi la validazione.
const PROJECT_TEST_TIMEOUT_MS: u64 = 120_000;

/// Rileva il package manager Node dal lockfile del progetto (default `npm`).
fn detect_package_manager(project_root: &Path) -> &'static str {
    if project_root.join("pnpm-lock.yaml").is_file() {
        "pnpm"
    } else if project_root.join("yarn.lock").is_file() {
        "yarn"
    } else {
        "npm"
    }
}

/// `true` se il progetto Node dichiara uno script `test` reale (esclude lo stub di default
/// di `npm init`: "Error: no test specified").
fn package_json_has_test_script(project_root: &Path) -> bool {
    let Ok(content) = fs::read_to_string(project_root.join("package.json")) else {
        return false;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) else {
        return false;
    };
    json.get("scripts")
        .and_then(|scripts| scripts.get("test"))
        .and_then(|test| test.as_str())
        .map(|script| {
            let s = script.trim();
            !s.is_empty() && !s.contains("no test specified")
        })
        .unwrap_or(false)
}

/// Esegue la suite di test del progetto come parte del gate di validazione. Senza questo step il
/// gate guarda solo il compilatore (`tsc`/`cargo check` compilano ma NON eseguono i test), quindi
/// una libreria con tipi corretti ma test rossi passerebbe come "verde".
///
/// `None` = runner assente dal PATH: con dei test definiti NON è un successo (sarebbe un falso
/// "verde"), quindi produce una issue esplicita — coerente con la gestione di `cargo` assente (Fix 3.35).
fn run_project_test_step<F>(
    program: &str,
    args: &[&str],
    cwd: &Path,
    manifest_label: &str,
    tool_label: &str,
    timeout_ms: u64,
    spawn: &F,
) -> Option<CpuValidationIssue>
where
    F: Fn(&str) -> Command + Sync,
{
    match run_smoke_cmd_with_timeout(program, args, cwd, &[("CI", "1")], timeout_ms, spawn) {
        Some(Ok(_)) => None,
        Some(Err(msg)) => Some(CpuValidationIssue {
            file: manifest_label.to_string(),
            tool: tool_label.to_string(),
            message: strip_ansi(&msg).chars().take(2000).collect(),
        }),
        None => Some(CpuValidationIssue {
            file: manifest_label.to_string(),
            tool: tool_label.to_string(),
            message: format!(
                "{program} non trovato nel PATH: suite di test del progetto NON eseguita (potrebbe essere rossa)."
            ),
        }),
    }
}

/// Individua il manifest Cargo del progetto (root o `src-tauri/`), come il gate di validazione.
fn detect_cargo_manifest(project_root: &Path) -> Option<String> {
    if project_root.join("src-tauri/Cargo.toml").is_file() {
        Some("src-tauri/Cargo.toml".to_string())
    } else if project_root.join("Cargo.toml").is_file() {
        Some("Cargo.toml".to_string())
    } else {
        None
    }
}

/// Fix 3.49 (classe 5) — gate "red-before-fix": un test di regressione, per definizione, deve
/// **FALLIRE** sul codice NON corretto. Il green gate (3.40) esegue i test solo sul codice
/// **corretto**, quindi non può distinguere un test che riproduce davvero il difetto da uno che lo
/// ignora. Questa verifica ripristina **temporaneamente** i moduli sorgente PRE-ESISTENTI al loro
/// contenuto **pre-fix** (`overlay`), mantenendo in tree i file di test NUOVI, esegue la suite e la
/// considera valida solo se è **ROSSA**; poi ripristina **sempre** i contenuti post-fix.
/// Se la suite resta **VERDE** coi sorgenti pre-fix, il test aggiunto non esercita il difetto → il
/// fix non è verificabile → `Some(issue)`.
///
/// Ritorna `None` se il test è significativo (rosso sul pre-fix) oppure se la verifica non è
/// applicabile/eseguibile (nessun runner di test, overlay vuoto, IO fallito): in quei casi NON
/// produciamo un falso errore.
pub fn verify_regression_test_red_before_fix<F>(
    project_root: &Path,
    overlay: &[RegressionOverlayFile],
    spawn: &F,
) -> Option<CpuValidationIssue>
where
    F: Fn(&str) -> Command + Sync,
{
    if overlay.is_empty() {
        return None;
    }

    // Runner come nel gate verde: Node (`package.json` con script `test` reale) e/o Rust.
    let node_test = package_json_has_test_script(project_root);
    let has_cargo = detect_cargo_manifest(project_root).is_some();
    if !node_test && !has_cargo {
        return None; // nessun runner di test: nulla da verificare
    }

    // 1. Salva i contenuti POST-FIX e riscrivi i moduli col contenuto PRE-FIX.
    let mut saved: Vec<(PathBuf, String)> = Vec::new();
    let mut restore_io_error = false;
    for entry in overlay {
        let Ok((abs, _rel)) = resolve_sandboxed_path(project_root, &entry.path, false) else {
            continue;
        };
        if !abs.is_file() {
            continue;
        }
        if let Ok(post_fix) = fs::read_to_string(&abs) {
            if fs::write(&abs, &entry.content).is_ok() {
                saved.push((abs, post_fix));
            }
        }
    }
    if saved.is_empty() {
        return None;
    }

    // 2. Esegue la suite sul codice PRE-FIX: deve essere ROSSA (exit != 0).
    let pre_fix_result = if node_test {
        let pm = detect_package_manager(project_root);
        run_smoke_cmd_with_timeout(
            pm,
            &["test"],
            project_root,
            &[("CI", "1")],
            PROJECT_TEST_TIMEOUT_MS,
            spawn,
        )
    } else {
        run_smoke_cmd_with_timeout(
            "cargo",
            &["test", "--no-fail-fast"],
            project_root,
            &[("CI", "1")],
            PROJECT_TEST_TIMEOUT_MS,
            spawn,
        )
    };

    // 3. Ripristina SEMPRE i contenuti post-fix (il progetto non deve restare in stato pre-fix).
    for (abs, post_fix) in saved.iter() {
        if fs::write(abs, post_fix).is_err() {
            restore_io_error = true;
        }
    }

    // 4. Verde sul pre-fix ⇒ il test non riproduce il difetto. (Runner assente/errore → nessun
    //    verdetto: non concludiamo.)
    match pre_fix_result {
        Some(Ok(_)) => Some(CpuValidationIssue {
            file: overlay.first().map(|e| e.path.clone()).unwrap_or_default(),
            tool: "regression-test".to_string(),
            message: format!(
                "The added regression test does not reproduce the reported defect: the project test suite PASSES on the pre-fix sources, so the new test is green without the fix. A regression test must FAIL before the fix — make it exercise the reported input (red on the old code, green after the fix).{}",
                if restore_io_error {
                    " (Warning: restoring the post-fix sources reported an IO error.)"
                } else {
                    ""
                }
            ),
        }),
        _ => None,
    }
}

const NODE_DOM_SMOKE_HARNESS: &str = r#"
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = process.argv[1];
const files = process.argv.slice(2);
const htmlPath = files.find((f) => /\.html?$/i.test(f));
if (!htmlPath) process.exit(0);

const htmlFull = path.join(root, htmlPath);
if (!fs.existsSync(htmlFull)) process.exit(0);
const html = fs.readFileSync(htmlFull, 'utf8');

const idMatches = Array.from(html.matchAll(/\bid=["']([A-Za-z0-9_-]+)["']/gi)).map((m) => m[1]);
const tabMatches = Array.from(html.matchAll(/\bdata-tab=["']([A-Za-z0-9_-]+)["']/gi)).map((m) => m[1]);
const hasCanvasTag = /<canvas\b/i.test(html);
const scriptSrcs = [];
for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
  const raw = m[1].trim().replace(/^\.\//, '').replace(/^\//, '').split('?')[0];
  if (!/^https?:/i.test(raw) && !raw.startsWith('//')) scriptSrcs.push(raw);
}
if (scriptSrcs.length === 0) process.exit(0);

let drawOpsCount = 0;
let clearOpsCount = 0;
const elementsById = new Map();
const navLinks = [];
const allSections = [];
const docListeners = [];

function makeCtx2d(canvasEl) {
  return {
    canvas: canvasEl,
    fillStyle: '#000',
    strokeStyle: '#fff',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    beginPath() {},
    closePath() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    setLineDash() {},
    clearRect() { clearOpsCount += 1; },
    moveTo() {},
    lineTo() { drawOpsCount += 1; },
    rect() { drawOpsCount += 1; },
    arc() { drawOpsCount += 1; },
    fillRect() { drawOpsCount += 1; },
    strokeRect() { drawOpsCount += 1; },
    fillText() { drawOpsCount += 1; },
    strokeText() { drawOpsCount += 1; },
    stroke() { drawOpsCount += 1; },
    fill() { drawOpsCount += 1; },
    measureText(t) { return { width: String(t || '').length * 7 }; },
    createLinearGradient() { return { addColorStop() {} }; },
  };
}

function makeEl(tag, id, dataTab) {
  const attrs = new Map();
  if (id) attrs.set('id', id);
  if (dataTab) attrs.set('data-tab', dataTab);
  const listeners = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id: id || '',
    value: 'AAPL',
    textContent: '',
    innerText: '',
    _innerHTML: '',
    width: 800,
    height: 360,
    style: {},
    children: [],
    dataset: dataTab ? { tab: dataTab } : {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    appendChild(child) { el.children.push(child); return child; },
    replaceChildren(...nodes) { el.children = nodes; },
    insertAdjacentHTML(_pos, h) { el._innerHTML += String(h || ''); },
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    dispatchEvent(evt) {
      const list = listeners.get(evt.type) || [];
      for (const fn of list) fn.call(el, evt);
    },
    click() {
      el.dispatchEvent({ type: 'click', target: el, currentTarget: el, preventDefault() {} });
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { width: 800, height: 360, top: 0, left: 0 }; },
    getContext(kind) { return kind === '2d' ? makeCtx2d(el) : null; },
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._innerHTML; },
    set(val) { el._innerHTML = String(val || ''); },
  });
  return el;
}

for (const id of idMatches) {
  const isCanvas = new RegExp(`<canvas[^>]+id=["']${id}["']`, 'i').test(html);
  const el = makeEl(isCanvas ? 'canvas' : 'div', id, null);
  elementsById.set(id, el);
  if (/^kpi|table|grid|content|panel|main|view|list|feed|inspector/i.test(id)) {
    allSections.push(el);
  }
}
for (const tab of tabMatches) {
  navLinks.push(makeEl('a', '', tab));
}

const document = {
  readyState: 'complete',
  body: makeEl('body', 'body', null),
  getElementById(id) { return elementsById.get(id) || null; },
  querySelector(sel) {
    if (sel.startsWith('#')) return elementsById.get(sel.slice(1)) || null;
    if (sel === 'canvas') return Array.from(elementsById.values()).find((e) => e.tagName === 'CANVAS') || null;
    return null;
  },
  querySelectorAll(sel) {
    if (sel.includes('data-tab') || sel.includes('nav a')) return navLinks;
    if (sel === 'section') return allSections;
    return [];
  },
  createElement(tag) { return makeEl(tag, '', null); },
  addEventListener(evt, fn) { docListeners.push({ evt, fn }); },
};

const windowObj = {
  document,
  addEventListener() {},
  requestAnimationFrame() {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  fetch: async () => ({
    ok: true,
    status: 200,
    json: async () => ({ symbol: 'AAPL', price: 215.4, series: [210, 212, 214, 215.4] }),
    text: async () => '{}',
  }),
  console,
  Math,
  Date,
  JSON,
  Array,
  Object,
  Number,
  String,
  Boolean,
  Set,
  Map,
  Promise,
  setTimeout,
  clearTimeout,
};
windowObj.window = windowObj;
windowObj.globalThis = windowObj;

const errors = [];
for (const rel of scriptSrcs) {
  const full = [path.join(root, rel), path.join(root, 'static', rel), path.join(root, 'public', rel)].find((p) => fs.existsSync(p));
  if (!full) continue;
  const code = fs.readFileSync(full, 'utf8');
  try {
    vm.runInNewContext(code, windowObj, { filename: rel, timeout: 1500 });
  } catch (err) {
    errors.push(`[${rel}] Errore runtime al caricamento: ${err && err.message ? err.message : String(err)}`);
  }
}

for (const l of docListeners) {
  if (l.evt === 'DOMContentLoaded') {
    try {
      l.fn({ type: 'DOMContentLoaded', target: document });
    } catch (err) {
      errors.push(`[${scriptSrcs[0]}] Errore in DOMContentLoaded: ${err && err.message ? err.message : String(err)}`);
    }
  }
}

for (const link of navLinks.slice(0, 8)) {
  try {
    link.click();
  } catch (err) {
    errors.push(`[${scriptSrcs[0]}] Errore cliccando tab "${link.dataset.tab}": ${err && err.message ? err.message : String(err)}`);
  }
}

if (hasCanvasTag && drawOpsCount === 0 && clearOpsCount > 0) {
  errors.push(`[${scriptSrcs[0]}] Runtime smoke check: <canvas> viene solo pulito con clearRect() ma 0 linee/barre/testi sono stati disegnati su DOMContentLoaded/tab.`);
}
const renderedLen = Array.from(elementsById.values()).reduce(
  (acc, el) => acc + (el.innerHTML || '').trim().length + (el.textContent || '').trim().length,
  0
);
if (renderedLen === 0 && navLinks.length >= 2) {
  errors.push(`[${scriptSrcs[0]}] Runtime smoke check: nessun contenitore DOM è stato popolato dopo DOMContentLoaded e click sulle tab.`);
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`SMOKE_DOM_OK drawOps=${drawOpsCount} tabs=${navLinks.length}`);
"#;

const PYTHON_SMOKE_SCRIPT: &str = r#"
import importlib.util, os, sys, urllib.request, threading, symtable, builtins, re
root = os.path.abspath(sys.argv[1])
sys.path.insert(0, root)
issues = []

_PREDEFINED = set(dir(builtins)) | {
    "__name__", "__file__", "__doc__", "__package__", "__spec__", "__loader__",
    "__builtins__", "__debug__", "__annotations__", "__class__", "__module__",
    "__qualname__", "__dict__", "self", "cls",
}

def find_undefined_names(src, fname):
    # Controllo statico (stdlib `symtable`) dei nomi usati ma mai definiti/importati: coglie i
    # NameError nei corpi che l'import da solo non esegue (es. `StringIO` senza `from io import StringIO`).
    # Conservativo per evitare falsi positivi: salta moduli con star-import / TYPE_CHECKING / PEP 563.
    if "import *" in src or "TYPE_CHECKING" in src or "from __future__ import annotations" in src:
        return []
    try:
        top = symtable.symtable(src, fname, "exec")
    except SyntaxError:
        return []
    module_defs = set()
    for s in top.get_symbols():
        if s.is_assigned() or s.is_imported() or s.is_namespace() or s.is_parameter():
            module_defs.add(s.get_name())
    undef = set()
    def walk(tbl):
        for s in tbl.get_symbols():
            n = s.get_name()
            if (s.is_referenced() and not s.is_assigned() and not s.is_parameter()
                    and not s.is_imported() and not s.is_namespace() and not s.is_free()):
                if n not in module_defs and n not in _PREDEFINED:
                    undef.add(n)
        for child in tbl.get_children():
            walk(child)
    walk(top)
    return sorted(undef)

def _toplevel_importable(name):
    # True se `name` e' importabile come modulo top-level (stdlib, builtin, file a root o pacchetto installato).
    if name in sys.builtin_module_names or name in getattr(sys, "stdlib_module_names", ()):
        return True
    if os.path.isfile(os.path.join(root, name + ".py")) or os.path.isfile(os.path.join(root, name, "__init__.py")):
        return True
    try:
        if importlib.util.find_spec(name) is not None:
            return True
    except Exception:
        pass
    return False

def find_package_absolute_sibling_imports(full, src):
    # In un package (cartella con __init__.py) i moduli fratelli DEVONO essere importati relativamente.
    # `import sibling` / `from sibling import x` falliscono a runtime perche' il nome non e' top-level:
    # li segnaliamo tutti in un colpo (file:riga) cosi' il modello corregge l'intero set, non solo il primo.
    d = os.path.dirname(full)
    if not os.path.isfile(os.path.join(d, "__init__.py")):
        return []
    siblings = set()
    try:
        for entry in os.listdir(d):
            if entry.endswith(".py") and entry != "__init__.py":
                siblings.add(entry[:-3])
            elif os.path.isfile(os.path.join(d, entry, "__init__.py")):
                siblings.add(entry)
    except OSError:
        return []
    found = []
    for idx, raw in enumerate(src.splitlines(), 1):
        s = raw.strip()
        if not s or s.startswith('#') or s.startswith("from ."):
            continue
        names = []
        if s.startswith("import "):
            body = s[len("import "):].strip()
            if not body.startswith("("):
                for part in body.split(","):
                    nm = part.strip().split(" as ")[0].strip().split(".")[0]
                    if nm:
                        names.append(nm)
        else:
            m = re.match(r"^from\s+([A-Za-z_][A-Za-z0-9_]*)\s+import\b", s)
            if m:
                names.append(m.group(1))
        for nm in names:
            if nm in siblings and not _toplevel_importable(nm):
                found.append((idx, nm))
    return found

_DOTTED_CACHE = {}

def find_project_dotted(name):
    # Cerca un modulo/pacchetto `name` altrove nel progetto e restituisce il suo percorso puntato
    # completo (es. "pyproj.parser") quando vive dentro un package importabile da root: serve a guidare
    # chi fa `import parser` da FUORI dal package (es. tests/test_parser.py) verso `from pyproj.parser import ...`.
    if not name:
        return None
    if name in _DOTTED_CACHE:
        return _DOTTED_CACHE[name]
    skip = {".git", "__pycache__", "node_modules", ".venv", "venv", "env", ".tox", "site-packages", "dist", "build"}
    result = None
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip and not d.startswith(".")]
        rel_dir = os.path.relpath(dirpath, root)
        chain = [] if rel_dir == "." else rel_dir.split(os.sep)
        hit = (name + ".py") in filenames
        if not hit and name in dirnames and os.path.isfile(os.path.join(dirpath, name, "__init__.py")):
            hit = True
        if not hit:
            continue
        ok = True
        acc = root
        for seg in chain:
            acc = os.path.join(acc, seg)
            if not os.path.isfile(os.path.join(acc, "__init__.py")):
                ok = False
                break
        if ok and chain:
            result = ".".join(chain + [name])
            break
    _DOTTED_CACHE[name] = result
    return result

for rel in sys.argv[2:]:
    full = os.path.join(root, rel)
    if not os.path.isfile(full):
        continue
    try:
        with open(full, "r", encoding="utf-8") as _fh:
            _src = _fh.read()
        undef = find_undefined_names(_src, rel)
        if undef:
            issues.append(f"[{rel}] Nome non definito: {', '.join(undef)}. Manca un import o una definizione (es. `from io import StringIO`).")
        for _ln, _nm in find_package_absolute_sibling_imports(full, _src):
            _m = f"[{rel}:{_ln}] Import assoluto di un modulo fratello del package: usa un import relativo (`from .{_nm} import ...`), NON `import {_nm}`."
            if _m not in issues:
                issues.append(_m)
    except Exception:
        pass
    # Se il file vive dentro un package (qualche cartella antenata ha __init__.py), importalo col suo
    # nome puntato reale: così gli import relativi (`from .x import y`) si risolvono come con il vero
    # esecutore (`python -m pkg.mod`). Senza questo, un package Python ben formato fallirebbe con
    # "attempted relative import with no known parent package" (falso positivo del validatore).
    parts = [seg for seg in rel.replace(os.sep, "/").split("/") if seg]
    dotted = None
    if len(parts) >= 2:
        acc = root
        in_pkg = True
        for seg in parts[:-1]:
            acc = os.path.join(acc, seg)
            if not os.path.isfile(os.path.join(acc, "__init__.py")):
                in_pkg = False
                break
        if in_pkg:
            stem = os.path.splitext(parts[-1])[0]
            dotted = ".".join(parts[:-1]) if stem == "__init__" else ".".join(parts[:-1] + [stem])
    try:
        if dotted:
            mod = importlib.import_module(dotted)
        else:
            name = "synd_smoke_" + os.path.splitext(os.path.basename(rel))[0]
            spec = importlib.util.spec_from_file_location(name, full)
            if not spec or not spec.loader:
                continue
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
    except Exception as e:
        # Attribuisci al frame del progetto che ha ORIGINATO l'errore (file:riga reali), non al file
        # importato: l'import di `pyproj.parser` fallisce dentro `pyproj/__init__.py`, non in parser.py.
        _off, _off_line = None, None
        _tb = e.__traceback__
        while _tb is not None:
            _fn = os.path.abspath(_tb.tb_frame.f_code.co_filename)
            if _fn == root or _fn.startswith(root + os.sep):
                _off, _off_line = _fn, _tb.tb_lineno
            _tb = _tb.tb_next
        _where = os.path.relpath(_off, root) if _off else rel
        _loc = f"{_where}:{_off_line}" if _off_line else _where
        if isinstance(e, ModuleNotFoundError):
            missing = (getattr(e, "name", "") or "").split(".")[0]
            _here = os.path.dirname(_off) if _off else os.path.dirname(full)
            cand = os.path.join(_here, missing + ".py") if missing else ""
            cand_pkg = os.path.join(_here, missing, "__init__.py") if missing else ""
            sibling = cand if cand and os.path.isfile(cand) else (cand_pkg if cand_pkg and os.path.isfile(cand_pkg) else "")
            if sibling:
                # Se la scansione statica ha già segnalato questo file:riga, evita il messaggio duplicato.
                if any(x.startswith(f"[{_loc}] Import assoluto") for x in issues):
                    msg = None
                else:
                    msg = f"[{_loc}] Import fallito: `{missing}` e' un modulo fratello del package ({os.path.relpath(sibling, root)}). Usa un import relativo (`from .{missing} import ...`), NON `import {missing}`."
            else:
                _dotted = find_project_dotted(missing)
                if _dotted:
                    msg = f"[{_loc}] Import fallito: `{missing}` non e' importabile come nome top-level ma esiste nel progetto nel package `{_dotted}`. Importalo con il percorso completo (`from {_dotted} import ...`), NON `import {missing}`."
                else:
                    msg = f"[{_loc}] Modulo Python mancante all'import: {e}. Usa libreria standard (http.server + urllib.request) o pacchetti installati."
        else:
            msg = f"[{_loc}] Eccezione runtime all'import: {type(e).__name__}: {e}"
        if msg and msg not in issues:
            issues.append(msg)
        continue

    flask_app = getattr(mod, "app", None)
    if flask_app is not None and hasattr(flask_app, "test_client"):
        try:
            client = flask_app.test_client()
            resp = client.get("/")
            if resp.status_code >= 400:
                issues.append(f"[{rel}] Route '/' ha restituito HTTP {resp.status_code}.")
        except Exception as e:
            issues.append(f"[{rel}] Errore Flask GET '/': {type(e).__name__}: {e}")
    else:
        handler_cls = None
        for v in vars(mod).values():
            if isinstance(v, type) and any(b.__name__ in ("BaseHTTPRequestHandler", "SimpleHTTPRequestHandler") for b in v.__mro__[1:]):
                handler_cls = v
                break
        if handler_cls is not None:
            from http.server import ThreadingHTTPServer
            srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2) as r:
                    if r.status >= 400:
                        issues.append(f"[{rel}] HTTP GET '/' ha restituito status {r.status}.")
            except Exception as e:
                issues.append(f"[{rel}] Errore avviando HTTP handler su '/': {type(e).__name__}: {e}")
            finally:
                srv.shutdown()
                srv.server_close()

if issues:
    print("\n".join(issues), file=sys.stderr)
    sys.exit(1)
print("SMOKE_PY_OK")
"#;

pub fn run_project_runtime_smoke<F>(
    project_root: &Path,
    relative_paths: &[String],
    spawn: &F,
) -> RuntimeSmokeResult
where
    F: Fn(&str) -> Command + Sync,
{
    let started = Instant::now();
    let mut sanitized_paths: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for raw in relative_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
            continue;
        }
        if let Ok((resolved, rel)) = resolve_sandboxed_path(project_root, trimmed, false) {
            if resolved.is_file() {
                sanitized_paths.push(rel);
            }
        }
    }

    let mut checks_run = Vec::new();
    let mut issues = Vec::new();

    let html_files: Vec<String> = sanitized_paths
        .iter()
        .filter(|p| p.ends_with(".html") || p.ends_with(".htm"))
        .cloned()
        .collect();
    let py_files: Vec<String> = sanitized_paths
        .iter()
        .filter(|p| p.ends_with(".py"))
        .cloned()
        .collect();

    if !html_files.is_empty() {
        let mut node_args: Vec<String> = vec![
            "-e".to_string(),
            NODE_DOM_SMOKE_HARNESS.to_string(),
            project_root.to_string_lossy().to_string(),
        ];
        node_args.extend(sanitized_paths.iter().cloned());
        let arg_refs: Vec<&str> = node_args.iter().map(|s| s.as_str()).collect();
        if let Some(res) = run_smoke_cmd_with_timeout("node", &arg_refs, project_root, &[], 4000, spawn) {
            checks_run.push("dom-canvas-smoke".to_string());
            if let Err(err_msg) = res {
                let first_file = sanitized_paths
                    .iter()
                    .find(|p| p.ends_with(".js") || p.ends_with(".mjs"))
                    .cloned()
                    .unwrap_or_else(|| html_files[0].clone());
                issues.push(CpuValidationIssue {
                    file: first_file,
                    tool: "runtime-smoke-dom".to_string(),
                    message: err_msg,
                });
            }
        }
    }

    if !py_files.is_empty() {
        let mut py_args: Vec<String> = vec![
            "-c".to_string(),
            PYTHON_SMOKE_SCRIPT.to_string(),
            project_root.to_string_lossy().to_string(),
        ];
        py_args.extend(py_files.iter().cloned());
        let arg_refs: Vec<&str> = py_args.iter().map(|s| s.as_str()).collect();
        if let Some(res) = run_smoke_cmd_with_timeout(
            "python3",
            &arg_refs,
            project_root,
            &[("PYTHONDONTWRITEBYTECODE", "1")],
            4500,
            spawn,
        ) {
            checks_run.push("python-runtime-smoke".to_string());
            if let Err(err_msg) = res {
                issues.push(CpuValidationIssue {
                    file: py_files[0].clone(),
                    tool: "runtime-smoke-py".to_string(),
                    message: err_msg,
                });
            }
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let success = issues.is_empty();
    let summary = if checks_run.is_empty() {
        "Runtime smoke check: nessun entrypoint DOM/Python da eseguire.".to_string()
    } else if success {
        format!(
            "Runtime smoke OK ({}) in {}ms.",
            checks_run.join(", "),
            duration_ms
        )
    } else {
        format!(
            "Runtime smoke FAILED ({}): {} errori in {}ms.",
            checks_run.join(", "),
            issues.len(),
            duration_ms
        )
    };

    RuntimeSmokeResult {
        success,
        duration_ms,
        checks_run,
        summary,
        issues,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::default_spawn;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_root() -> PathBuf {
        // Suffisso univoco: i test girano in parallelo e `now_ms()` da solo non basta.
        let dir = std::env::temp_dir().join(format!(
            "synd-validation-{}-{}",
            crate::now_ms(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn compact_diagnostics_keeps_distinct_errors_and_counts_repeats() {
        // 4 errori E0277 identici (stesso messaggio, righe diverse) + 1 errore distinto in coda:
        // il distinto deve sopravvivere alla compressione, i ripetuti vanno contati.
        let raw = "src/parser.rs:144:40: error[E0277]: the trait bound `File: AsRef<Path>` is not satisfied: not implemented\n\
src/parser.rs:158:40: error[E0277]: the trait bound `File: AsRef<Path>` is not satisfied: not implemented\n\
src/parser.rs:171:40: error[E0277]: the trait bound `File: AsRef<Path>` is not satisfied: not implemented\n\
src/parser.rs:181:40: error[E0277]: the trait bound `File: AsRef<Path>` is not satisfied: not implemented\n\
src/report.rs:84:9: error[E0277]: can't compare `&f64` with `{float}`\n\
error: could not compile `spesecsv` (lib) due to 2 previous errors";
        let compact = compact_repeated_diagnostics(raw);
        // L'errore distinto in coda (che il cap tagliava) resta presente.
        assert!(compact.contains("can't compare `&f64` with `{float}`"));
        assert!(compact.contains("could not compile"));
        // I 4 ripetuti sono collassati in una sola riga con il conteggio.
        assert_eq!(compact.matches("the trait bound `File: AsRef<Path>`").count(), 1);
        assert!(compact.contains("(x4 volte)"));
        assert!(compact.len() < raw.len());
    }

    #[test]
    fn strip_ansi_removes_color_codes_but_keeps_text() {
        let raw = "\u{1b}[1m\u{1b}[92m    Checking\u{1b}[0m spelsecsv v0.1.0\nsrc/parser.rs:78:22: \u{1b}[1m\u{1b}[91merror[E0425]\u{1b}[0m: cannot find value `val`";
        let clean = strip_ansi(raw);
        assert!(clean.contains("Checking spelsecsv v0.1.0"));
        assert!(clean.contains("error[E0425]: cannot find value `val`"));
        assert!(!clean.contains('\u{1b}'));
        assert!(!clean.contains("[1m"));
    }

    #[test]
    fn diagnose_js_balance_detects_unclosed_brace_and_accepts_valid_js() {
        let valid_js = r#"
(function () {
  const msg = `hello ${escapeHtml("world")} {not_a_brace}`;
  function ok() { return [1, 2]; }
  ok();
})();
"#;
        assert_eq!(diagnose_js_balance_issues(valid_js), None);

        let broken_js = "(function () {\n  try {\n    const x = `ok`;\n  // missing close";
        let diag = diagnose_js_balance_issues(broken_js).expect("unclosed brace should be detected");
        assert!(diag.contains("'{' (riga 2)"), "unexpected diag: {diag}");
        assert!(diag.contains("'(' (riga 1)"), "unexpected diag: {diag}");
    }

    #[test]
    fn extract_inline_html_scripts_skips_external_src() {
        let html = r#"<!doctype html>
<html><body>
<script src="app.js" defer></script>
<script>
  const inline = 1;
</script>
</body></html>"#;
        let scripts = extract_inline_html_scripts(html);
        assert_eq!(scripts.len(), 1, "solo lo script inline va estratto: {scripts:?}");
        assert!(scripts[0].1.contains("const inline = 1;"));
    }

    #[test]
    fn parallel_validation_flags_bad_json_and_passes_unhandled_ext() {
        let root = temp_root();
        fs::write(root.join("bad.json"), r#"{"ok": true,,}"#).unwrap();
        fs::write(root.join("notes.txt"), "not validated").unwrap();

        let bad = validate_project_files_parallel(&root, &["bad.json".to_string()], &default_spawn);
        assert!(!bad.success);
        assert_eq!(bad.checked_files, 1);
        assert_eq!(bad.issues.len(), 1);
        assert_eq!(bad.issues[0].tool, "json-parse");

        let txt = validate_project_files_parallel(&root, &["notes.txt".to_string()], &default_spawn);
        assert!(txt.success, "un'estensione senza validator non deve produrre issue: {:?}", txt.issues);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn python_smoke_accepts_relative_imports_and_flags_absolute_sibling_imports() {
        let root = temp_root();
        fs::create_dir_all(root.join("pkg")).unwrap();
        fs::write(root.join("pkg/mod.py"), "def x():\n    return 42\n").unwrap();
        let targets = vec!["pkg/__init__.py".to_string(), "pkg/mod.py".to_string()];

        // Package ben formato: import relativo → lo smoke deve riuscire.
        fs::write(root.join("pkg/__init__.py"), "from .mod import x\n").unwrap();
        let ok = run_project_runtime_smoke(&root, &targets, &default_spawn);
        if ok.checks_run.is_empty() {
            // `python3` non disponibile nell'ambiente di test: nulla da verificare.
            fs::remove_dir_all(&root).ok();
            return;
        }
        assert!(
            ok.success,
            "un package con import relativi non deve fallire: {:?}",
            ok.issues
        );

        // Rottura: import assoluto top-level di moduli fratelli in PIÙ file → vanno elencati TUTTI in un
        // colpo, con file:riga reali (non attribuiti al file importato), così il modello corregge l'intero set.
        fs::write(root.join("pkg/__init__.py"), "import mod\n").unwrap();
        fs::write(root.join("pkg/report.py"), "import os\nfrom mod import x\n").unwrap();
        let targets_bad = vec![
            "pkg/__init__.py".to_string(),
            "pkg/report.py".to_string(),
            "pkg/mod.py".to_string(),
        ];
        let bad = run_project_runtime_smoke(&root, &targets_bad, &default_spawn);
        assert!(!bad.success, "l'import assoluto di un modulo fratello deve fallire");
        let joined = bad
            .issues
            .iter()
            .map(|i| i.message.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            joined.contains("import relativo"),
            "il messaggio deve guidare verso l'import relativo: {joined}"
        );
        assert!(
            joined.contains("pkg/__init__.py:1"),
            "deve attribuire file:riga a __init__.py: {joined}"
        );
        assert!(
            joined.contains("pkg/report.py:2"),
            "deve elencare anche gli altri file offensivi (report.py:2): {joined}"
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn python_smoke_flags_undefined_module_name() {
        let root = temp_root();
        // `StringIO` usato ma mai importato: l'import del modulo riesce, il controllo statico no.
        fs::write(root.join("mod.py"), "def f():\n    return StringIO(\"x\")\n").unwrap();
        let res = run_project_runtime_smoke(&root, &["mod.py".to_string()], &default_spawn);
        if res.checks_run.is_empty() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        assert!(!res.success, "un nome non definito deve far fallire lo smoke");
        let joined = res
            .issues
            .iter()
            .map(|i| i.message.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            joined.contains("Nome non definito") && joined.contains("StringIO"),
            "il messaggio deve segnalare il nome non definito: {joined}"
        );

        // Controprova: con l'import corretto lo smoke non deve produrre issue.
        fs::write(
            root.join("mod.py"),
            "from io import StringIO\n\ndef f():\n    return StringIO(\"x\")\n",
        )
        .unwrap();
        let ok = run_project_runtime_smoke(&root, &["mod.py".to_string()], &default_spawn);
        assert!(
            ok.success,
            "con l'import corretto lo smoke non deve fallire: {:?}",
            ok.issues
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn python_smoke_suggests_package_path_for_module_outside_package() {
        // Un file di test FUORI dal package importa un modulo che vive DENTRO il package: a runtime
        // `import geom` fallisce, ma il nome esiste nel progetto (pkg/geom.py). Lo smoke deve guidare
        // verso `from pkg.geom import ...` invece del generico "usa la libreria standard".
        let root = temp_root();
        fs::create_dir_all(root.join("pkg")).unwrap();
        fs::create_dir_all(root.join("tests")).unwrap();
        fs::write(root.join("pkg/__init__.py"), "from .geom import area\n").unwrap();
        fs::write(root.join("pkg/geom.py"), "def area():\n    return 1\n").unwrap();
        fs::write(root.join("tests/test_geom.py"), "from geom import area\n\ndef test_area():\n    assert area() == 1\n").unwrap();
        let targets = vec![
            "pkg/__init__.py".to_string(),
            "pkg/geom.py".to_string(),
            "tests/test_geom.py".to_string(),
        ];
        let res = run_project_runtime_smoke(&root, &targets, &default_spawn);
        if res.checks_run.is_empty() {
            fs::remove_dir_all(&root).ok();
            return;
        }
        assert!(!res.success, "l'import del modulo fuori package deve fallire");
        let joined = res
            .issues
            .iter()
            .map(|i| i.message.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            joined.contains("from pkg.geom import"),
            "deve suggerire il percorso di package completo: {joined}"
        );
        assert!(
            joined.contains("tests/test_geom.py:1"),
            "deve attribuire file:riga al file che importa: {joined}"
        );

        // Controprova: un modulo inesistente NON deve suggerire un percorso di package inventato.
        fs::write(root.join("tests/test_ghost.py"), "import totally_missing_mod\n").unwrap();
        let res2 = run_project_runtime_smoke(&root, &["tests/test_ghost.py".to_string()], &default_spawn);
        let joined2 = res2
            .issues
            .iter()
            .map(|i| i.message.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            joined2.contains("Modulo Python mancante"),
            "un modulo inesistente deve restare sul messaggio generico: {joined2}"
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn cargo_validator_checks_test_targets_too() {
        // Il validatore Rust deve compilare ANCHE i target di test (`--all-targets`): un errore solo
        // dentro `#[cfg(test)]` (qui `!val` su f64 → E0600) deve far fallire la validazione, altrimenti
        // un task Rust con test rotti passerebbe come "verde". Salta se `cargo` non è disponibile.
        if std::process::Command::new("cargo").arg("--version").output().is_err() {
            return;
        }
        let root = temp_root();
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"probe\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        // La lib compila; il blocco di test no.
        fs::write(
            root.join("src/lib.rs"),
            "pub fn f() -> f64 {\n    1.0\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn t() {\n        let val: f64 = 0.0;\n        assert!(!val > 0.0);\n    }\n}\n",
        )
        .unwrap();

        let res = validate_project_files_parallel(&root, &["src/lib.rs".to_string()], &default_spawn);
        assert!(
            !res.success,
            "un errore di compilazione nei target di test deve essere rilevato: {:?}",
            res.issues
        );
        let joined = res
            .issues
            .iter()
            .map(|i| i.message.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            joined.contains("E0600") || joined.to_lowercase().contains("unary operator"),
            "il messaggio deve riportare l'errore del target di test: {joined}"
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn parallel_validation_runs_project_test_script() {
        // Classe 4 (libreria Node/TS): il gate deve ESEGUIRE lo script di test del progetto, non solo
        // compilare. Con uno script rosso la validazione deve fallire anche se il sorgente è ok.
        // Salta se `npm` non è disponibile nell'ambiente di test.
        if std::process::Command::new("npm").arg("--version").output().is_err() {
            return;
        }
        let root = temp_root();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/util.js"), "module.exports = { value: 1 };\n").unwrap();

        // Script di test ROSSO: il gate deve rilevarlo (il sorgente JS è formalmente valido).
        fs::write(
            root.join("package.json"),
            r#"{"name":"probe","version":"0.1.0","private":true,"scripts":{"test":"node -e \"process.exit(1)\""}}"#,
        )
        .unwrap();
        let bad = validate_project_files_parallel(&root, &["src/util.js".to_string()], &default_spawn);
        assert!(
            !bad.success,
            "uno script di test rosso deve far fallire il gate: {:?}",
            bad.issues
        );
        assert!(
            bad.issues.iter().any(|i| i.tool == "npm test"),
            "la issue deve provenire dallo step di test: {:?}",
            bad.issues
        );

        // Script di test VERDE: nessuna issue di test.
        fs::write(
            root.join("package.json"),
            r#"{"name":"probe","version":"0.1.0","private":true,"scripts":{"test":"node -e \"process.exit(0)\""}}"#,
        )
        .unwrap();
        let good = validate_project_files_parallel(&root, &["src/util.js".to_string()], &default_spawn);
        assert!(
            good.issues.iter().all(|i| i.tool != "npm test"),
            "con test verdi non deve esserci una issue di test: {:?}",
            good.issues
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn parallel_validation_runs_cargo_test() {
        // Classe 3 (crate Rust): `cargo check` compila i test ma NON li esegue. Un test di logica
        // rosso (che compila senza errori) deve far fallire il gate. Salta se `cargo` non c'è.
        if std::process::Command::new("cargo").arg("--version").output().is_err() {
            return;
        }
        let root = temp_root();
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"probe\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        // La lib compila; il test compila ma fallisce a runtime.
        fs::write(
            root.join("src/lib.rs"),
            "pub fn f() -> i32 {\n    1\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn t() {\n        assert_eq!(f(), 2);\n    }\n}\n",
        )
        .unwrap();

        let res = validate_project_files_parallel(&root, &["src/lib.rs".to_string()], &default_spawn);
        assert!(
            !res.success,
            "un test di logica rosso deve far fallire il gate: {:?}",
            res.issues
        );
        assert!(
            res.issues.iter().any(|i| i.tool == "cargo test"),
            "la issue deve provenire dallo step di test: {:?}",
            res.issues
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn regression_gate_requires_red_on_pre_fix_sources() {
        // Classe 5: un test di regressione è significativo solo se è ROSSO sui sorgenti pre-fix.
        // Il gate "red-before-fix" ripristina i moduli al contenuto pre-fix, esegue la suite e
        // pretende che fallisca; se resta verde, il test non riproduce il difetto. Salta se `npm`
        // non è disponibile.
        if std::process::Command::new("npm").arg("--version").output().is_err() {
            return;
        }
        let root = temp_root();
        fs::create_dir_all(root.join("src")).unwrap();
        // Sorgente POST-FIX: contiene il marcatore che il test verifica.
        fs::write(root.join("src/util.js"), "module.exports = { value: 'FIXED' };\n").unwrap();
        // Lo script di test è verde solo se il sorgente contiene 'FIXED'.
        fs::write(
            root.join("package.json"),
            r#"{"name":"probe","version":"0.1.0","private":true,"scripts":{"test":"node -e \"const s=require('fs').readFileSync('src/util.js','utf8');process.exit(s.includes('FIXED')?0:1)\""}}"#,
        )
        .unwrap();

        // (a) Test SIGNIFICATIVO: il pre-fix NON contiene il marcatore ⇒ suite ROSSA ⇒ None.
        let significant = vec![RegressionOverlayFile {
            path: "src/util.js".to_string(),
            content: "module.exports = { value: 'BROKEN' };\n".to_string(),
        }];
        let issue = verify_regression_test_red_before_fix(&root, &significant, &default_spawn);
        assert!(issue.is_none(), "un test rosso sul pre-fix è significativo: {issue:?}");
        // Il contenuto POST-FIX deve essere sempre ripristinato sul disco.
        assert!(
            !fs::read_to_string(root.join("src/util.js")).unwrap().contains("BROKEN"),
            "il sorgente deve tornare al contenuto post-fix"
        );

        // (b) Test NON significativo: il pre-fix contiene già il marcatore ⇒ suite VERDE ⇒ issue.
        let non_significant = vec![RegressionOverlayFile {
            path: "src/util.js".to_string(),
            content: "module.exports = { value: 'FIXED' };\n".to_string(),
        }];
        let issue = verify_regression_test_red_before_fix(&root, &non_significant, &default_spawn);
        let issue = issue.expect("un test verde sul pre-fix non riproduce il difetto");
        assert_eq!(issue.tool, "regression-test");
        assert!(fs::read_to_string(root.join("src/util.js")).unwrap().contains("FIXED"));

        // (c) Overlay vuoto ⇒ verifica non applicabile ⇒ None (nessun falso errore).
        assert!(verify_regression_test_red_before_fix(&root, &[], &default_spawn).is_none());

        fs::remove_dir_all(&root).ok();
    }
}
