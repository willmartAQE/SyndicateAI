//! Validazione CPU-parallela e runtime smoke test dei file di progetto.
//!
//! Estratto da `src-tauri/src/agent.rs`: validatori rapidi (`node --check`,
//! `tsc --noEmit`, `json-parse`, `php -l`, `py_compile`, `cargo check`) eseguiti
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
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        Some(Err(msg.chars().take(1200).collect()))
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
            } else if ext == "rs" {
                has_rs = true;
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
        if project_root.join("src-tauri/Cargo.toml").is_file() {
            Some("src-tauri/Cargo.toml".to_string())
        } else if project_root.join("Cargo.toml").is_file() {
            Some("Cargo.toml".to_string())
        } else {
            None
        }
    } else {
        None
    };

    let total_tasks = targets.len() + usize::from(ts_root_has_config) + usize::from(rs_manifest.is_some());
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
                if let Some(Err(msg)) = run_quick_validator(
                    "cargo",
                    &["check", "--manifest-path", manifest, "--message-format=short"],
                    project_root,
                    spawn,
                ) {
                    if let Ok(mut guard) = issues_lock.lock() {
                        guard.push(CpuValidationIssue {
                            file: manifest.clone(),
                            tool: "cargo check".to_string(),
                            message: msg,
                        });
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
import importlib.util, os, sys, urllib.request, threading
root = os.path.abspath(sys.argv[1])
sys.path.insert(0, root)
issues = []
for rel in sys.argv[2:]:
    full = os.path.join(root, rel)
    if not os.path.isfile(full):
        continue
    name = "synd_smoke_" + os.path.splitext(os.path.basename(rel))[0]
    spec = importlib.util.spec_from_file_location(name, full)
    if not spec or not spec.loader:
        continue
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except ModuleNotFoundError as e:
        issues.append(f"[{rel}] Modulo Python mancante all'import: {e}. Usa libreria standard (http.server + urllib.request) o pacchetti installati.")
        continue
    except Exception as e:
        issues.append(f"[{rel}] Eccezione runtime all'import: {type(e).__name__}: {e}")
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
}
