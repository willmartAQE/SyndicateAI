//! Operazioni sul filesystem del progetto, confinate al project root (Fase 1).
//!
//! Estratto da `src-tauri/src/agent.rs`: la logica condivisa è validazione via
//! [`crate::paths::resolve_sandboxed_path`] + I/O. L'arricchimento RAG
//! (compressione/indexing) resta host-specific: il crate Tauri lo applica sul
//! risultato di [`read_file`], dal sidecar i relativi campi restano ai default.
//!
//! Qui vive anche la costruzione dell'**albero progetto** e del **contesto per
//! il System Prompt** ([`build_project_overview`] / [`build_project_context`]):
//! logica pesante ma pura, testabile in isolamento. Lo spawn di `git` e delle
//! probe runtime è **iniettato** (`F: Fn(&str) -> Command`), come in `sandbox.rs`.

use crate::git;
use crate::paths::{normalize_rel_path, resolve_sandboxed_path};
use crate::sandbox::is_sensitive_path;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::Command;
use std::sync::OnceLock;

/// Limite di lettura per singolo file (2 MB).
pub const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;

/// Directory escluse dalla scansione dell'albero progetto.
pub const EXCLUDED_DIRS: &[&str] = &[
    ".git",
    ".syndai",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    "venv",
    ".turbo",
    ".cache",
    "coverage",
];

const EXCLUDED_FILES: &[&str] = &[".DS_Store", "Thumbs.db"];

const KEY_CONTEXT_FILENAMES: &[&str] = &[
    "package.json",
    "Cargo.toml",
    "pyproject.toml",
    "go.mod",
    "README.md",
    "tsconfig.json",
    "vite.config.ts",
    "vite.config.js",
    "server.js",
    "index.js",
    "app.js",
    "app.py",
    "main.py",
    "main.ts",
];

const KEY_CONTEXT_REL_PATHS: &[&str] = &[
    "server/index.js",
    "server/package.json",
    "src/main.tsx",
    "src/App.tsx",
    "src/index.ts",
    "src/main.rs",
    "src-tauri/Cargo.toml",
    "src-tauri/src/main.rs",
];

const RULE_FILENAMES: &[&str] = &[
    ".syndrules",
    "AGENTS.md",
    "SYND.md",
    ".cursorrules",
    ".github/copilot-instructions.md",
];

/// Profondità massima della scansione dell'albero progetto.
const MAX_TREE_DEPTH: usize = 14;
/// Numero massimo di righe generate dalla rappresentazione testuale dell'albero.
const MAX_TREE_LINES: usize = 350;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileContent {
    pub path: String,
    pub relative_path: String,
    pub content: String,
    pub size_bytes: u64,
    pub line_count: usize,
    /// Arricchimento RAG (popolato dall'host Tauri; default dal sidecar).
    #[serde(default)]
    pub compressed: bool,
    #[serde(default)]
    pub indexed_chunks: usize,
    #[serde(default)]
    pub compressed_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWriteResult {
    pub path: String,
    pub relative_path: String,
    pub bytes_written: usize,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTreeNode {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub line_count: usize,
    pub children: Vec<ProjectTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOverview {
    pub project_root: String,
    pub project_name: String,
    pub tree: Vec<ProjectTreeNode>,
    pub total_files: usize,
    pub total_lines: usize,
    pub is_git_repo: bool,
    pub checkpoint_sha: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MainFileSnippet {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectContextPayload {
    pub project_root: String,
    pub project_name: String,
    pub file_count: usize,
    pub total_lines: usize,
    pub tree_text: String,
    pub main_files: Vec<MainFileSnippet>,
    pub recent_commits: Vec<String>,
    pub recent_log_tail: Option<String>,
    pub log_lines_count: usize,
    pub project_rules: Option<String>,
    pub prompt_context: String,
}

/// Legge un file di testo dentro la sandbox del progetto.
pub fn read_file(project_root: &Path, path: &str) -> Result<ProjectFileContent, String> {
    let (resolved, rel) = resolve_sandboxed_path(project_root, path, false)?;

    let meta =
        fs::metadata(&resolved).map_err(|e| format!("File '{}' non leggibile: {}", rel, e))?;
    if meta.is_dir() {
        return Err(format!("'{}' è una cartella, non un file.", rel));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(format!(
            "File '{}' troppo grande ({} byte, limite 2 MB).",
            rel,
            meta.len()
        ));
    }

    let bytes = fs::read(&resolved).map_err(|e| format!("Errore lettura '{}': {}", rel, e))?;
    if bytes.iter().take(1024).any(|&b| b == 0) {
        return Err(format!("'{}' sembra essere un file binario.", rel));
    }

    let content = String::from_utf8(bytes)
        .map_err(|_| format!("'{}' non è codificato in UTF-8 valido.", rel))?;
    let line_count = content.lines().count();

    Ok(ProjectFileContent {
        path: resolved.to_string_lossy().to_string(),
        relative_path: rel,
        content,
        size_bytes: meta.len(),
        line_count,
        compressed: false,
        indexed_chunks: 0,
        compressed_summary: None,
    })
}

/// Scrive o sovrascrive un file dentro la sandbox del progetto (creando le directory padre).
pub fn write_file(
    project_root: &Path,
    path: &str,
    content: &str,
) -> Result<FileWriteResult, String> {
    let (resolved, rel) = resolve_sandboxed_path(project_root, path, false)?;
    let created = !resolved.exists();

    if let Some(parent) = resolved.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Impossibile creare la cartella per '{}': {}", rel, e))?;
    }

    fs::write(&resolved, content.as_bytes())
        .map_err(|e| format!("Errore scrittura '{}': {}", rel, e))?;

    Ok(FileWriteResult {
        path: resolved.to_string_lossy().to_string(),
        relative_path: rel,
        bytes_written: content.len(),
        created,
    })
}

/// Elimina un file dentro la sandbox del progetto (niente eliminazione ricorsiva di cartelle).
pub fn delete_file(project_root: &Path, path: &str) -> Result<String, String> {
    let (resolved, rel) = resolve_sandboxed_path(project_root, path, false)?;

    let meta =
        fs::metadata(&resolved).map_err(|e| format!("File '{}' non trovato: {}", rel, e))?;
    if meta.is_dir() {
        return Err(format!(
            "Eliminazione ricorsiva cartelle disabilitata per sicurezza ('{}').",
            rel
        ));
    }

    fs::remove_file(&resolved).map_err(|e| format!("Impossibile eliminare '{}': {}", rel, e))?;
    Ok(rel)
}

/// Crea una nuova directory (e relativi genitori) dentro la sandbox del progetto.
pub fn create_directory(project_root: &Path, path: &str) -> Result<String, String> {
    let (resolved, rel) = resolve_sandboxed_path(project_root, path, false)?;

    fs::create_dir_all(&resolved)
        .map_err(|e| format!("Impossibile creare cartella '{}': {}", rel, e))?;
    Ok(rel)
}

// ---------------------------------------------------------------------------
// Albero del progetto
// ---------------------------------------------------------------------------

/// Vero se una voce (con il suo nome e tipo) va esclusa dalla scansione.
pub fn should_exclude_entry(name: &str, is_dir: bool) -> bool {
    if is_dir {
        EXCLUDED_DIRS.iter().any(|ex| ex.eq_ignore_ascii_case(name))
    } else {
        EXCLUDED_FILES.iter().any(|ex| ex.eq_ignore_ascii_case(name))
    }
}

/// Conta le righe di un file solo se è testo UTF-8 ragionevolmente piccolo.
fn count_text_lines_if_utf8(path: &Path, size_bytes: u64) -> usize {
    if size_bytes == 0 || size_bytes > 512 * 1024 {
        return 0;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return 0;
    };
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return 0;
    }
    if buf.iter().take(512).any(|&b| b == 0) {
        return 0;
    }
    match std::str::from_utf8(&buf) {
        Ok(text) => text.lines().count(),
        Err(_) => 0,
    }
}

fn scan_directory_recursive(
    root: &Path,
    dir: &Path,
    total_files: &mut usize,
    total_lines: &mut usize,
    depth: usize,
) -> Result<Vec<ProjectTreeNode>, String> {
    if depth > MAX_TREE_DEPTH {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(dir)
        .map_err(|e| format!("Impossibile leggere '{}': {}", dir.display(), e))?;

    let mut nodes: Vec<ProjectTreeNode> = Vec::new();

    for entry_res in entries {
        let Ok(entry) = entry_res else { continue };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = file_type.is_dir();
        if should_exclude_entry(&name, is_dir) {
            continue;
        }

        let entry_path = entry.path();
        let rel = entry_path
            .strip_prefix(root)
            .map(normalize_rel_path)
            .unwrap_or_else(|_| name.clone());

        if is_dir {
            let children =
                scan_directory_recursive(root, &entry_path, total_files, total_lines, depth + 1)?;
            let dir_lines: usize = children.iter().map(|c| c.line_count).sum();
            nodes.push(ProjectTreeNode {
                name,
                path: entry_path.to_string_lossy().to_string(),
                relative_path: rel,
                is_dir: true,
                size_bytes: 0,
                line_count: dir_lines,
                children,
            });
        } else {
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let line_count = count_text_lines_if_utf8(&entry_path, size_bytes);
            *total_files += 1;
            *total_lines += line_count;
            nodes.push(ProjectTreeNode {
                name,
                path: entry_path.to_string_lossy().to_string(),
                relative_path: rel,
                is_dir: false,
                size_bytes,
                line_count,
                children: Vec::new(),
            });
        }
    }

    nodes.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(nodes)
}

fn flatten_tree_lines(nodes: &[ProjectTreeNode], indent: usize, out: &mut Vec<String>) {
    for node in nodes {
        let prefix = "  ".repeat(indent);
        if node.is_dir {
            out.push(format!("{}{}/", prefix, node.name));
            flatten_tree_lines(&node.children, indent + 1, out);
        } else {
            out.push(format!("{}{} ({} L)", prefix, node.name, node.line_count));
        }
        if out.len() >= MAX_TREE_LINES {
            return;
        }
    }
}

/// Scansiona ricorsivamente il progetto e ritorna l'overview (albero + totali).
///
/// Se il progetto è un repo git, `checkpoint_sha` è l'HEAD corrente ([`git::run_git_cmd`]).
pub fn build_project_overview<F>(project_root: &Path, spawn: &F) -> Result<ProjectOverview, String>
where
    F: Fn(&str) -> Command,
{
    let mut total_files = 0usize;
    let mut total_lines = 0usize;
    let tree = scan_directory_recursive(
        project_root,
        project_root,
        &mut total_files,
        &mut total_lines,
        0,
    )?;
    let is_git_repo = project_root.join(".git").exists();
    let checkpoint_sha = if is_git_repo {
        git::run_git_cmd(project_root, &["rev-parse", "HEAD"], spawn).ok()
    } else {
        None
    };
    let project_name = project_root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| project_root.to_string_lossy().to_string());

    Ok(ProjectOverview {
        project_root: project_root.to_string_lossy().to_string(),
        project_name,
        tree,
        total_files,
        total_lines,
        is_git_repo,
        checkpoint_sha,
    })
}

// ---------------------------------------------------------------------------
// Contesto per il System Prompt
// ---------------------------------------------------------------------------

/// Coda delle ultime righe del log più recente nella radice del progetto.
fn collect_log_tail(project_root: &Path) -> (Option<String>, usize) {
    let mut best_log: Option<(std::time::SystemTime, std::path::PathBuf)> = None;
    if let Ok(entries) = fs::read_dir(project_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(".log") || name.contains("error") && name.ends_with(".txt") {
                if let Ok(meta) = entry.metadata() {
                    let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                    if best_log.as_ref().map(|(t, _)| modified > *t).unwrap_or(true) {
                        best_log = Some((modified, path));
                    }
                }
            }
        }
    }

    let Some((_, log_path)) = best_log else {
        return (None, 0);
    };

    let Ok(content) = fs::read_to_string(&log_path) else {
        return (None, 0);
    };
    let all_lines: Vec<&str> = content.lines().collect();
    let start = all_lines.len().saturating_sub(500);
    let tail_slice = &all_lines[start..];
    let rel = log_path
        .strip_prefix(project_root)
        .map(normalize_rel_path)
        .unwrap_or_else(|_| log_path.to_string_lossy().to_string());
    let joined = format!(
        "=== {} (last {} lines) ===\n{}",
        rel,
        tail_slice.len(),
        tail_slice.join("\n")
    );
    (Some(joined), tail_slice.len())
}

/// Aggiunge all'elenco i file sorgente "leggeri" trovati nell'albero (cap a 18).
fn collect_dynamic_source_candidates(nodes: &[ProjectTreeNode], out: &mut Vec<String>) {
    let source_exts = [
        "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "php", "rs", "py", "go", "java",
        "css", "html", "json", "toml",
    ];
    for node in nodes {
        if out.len() >= 18 {
            return;
        }
        if node.is_dir {
            collect_dynamic_source_candidates(&node.children, out);
        } else if node.line_count > 0 && node.line_count <= 260 && node.size_bytes <= 18_000 {
            let ext = node
                .name
                .rsplit('.')
                .next()
                .map(|e| e.to_lowercase())
                .unwrap_or_default();
            if source_exts.contains(&ext.as_str()) {
                out.push(node.relative_path.clone());
            }
        }
    }
}

/// Carica le regole di progetto (file tipo `.syndrules`/`AGENTS.md`), cap a 3.5 KB.
pub fn collect_project_rules(project_path: &Path) -> Option<String> {
    const MAX_RULE_CHARS: usize = 3_500;
    let mut parts = Vec::new();
    let mut total_chars = 0usize;

    for rel in RULE_FILENAMES {
        let full = project_path.join(rel);
        if !full.is_file() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&full) else {
            continue;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let remaining = MAX_RULE_CHARS.saturating_sub(total_chars);
        if remaining < 80 {
            break;
        }
        let clipped: String = trimmed.chars().take(remaining).collect();
        total_chars += clipped.chars().count();
        parts.push(format!("[{}]\n{}", rel, clipped));
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n\n"))
    }
}

static ENV_RUNTIMES_CACHE: OnceLock<String> = OnceLock::new();

/// Sonda i runtime disponibili sul PATH e ne produce un riepilogo testuale.
///
/// Il risultato è memoizzato per processo (come nel monolite Tauri): le probe
/// sono deterministiche rispetto alla macchina.
pub fn detect_environment_runtimes_summary<F>(spawn: &F) -> String
where
    F: Fn(&str) -> Command,
{
    ENV_RUNTIMES_CACHE
        .get_or_init(|| {
            let probes: [(&str, &[&str]); 7] = [
                ("python3", &["--version"]),
                ("node", &["--version"]),
                ("npm", &["--version"]),
                ("php", &["-v"]),
                ("cargo", &["--version"]),
                ("go", &["version"]),
                ("git", &["--version"]),
            ];
            let mut available = Vec::new();
            let mut unavailable = Vec::new();
            for (bin, args) in probes {
                let out = spawn(bin)
                    .args(args)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped())
                    .output();
                match out {
                    Ok(res) if res.status.success() => {
                        let raw = String::from_utf8_lossy(&res.stdout);
                        let first_line = raw.lines().next().unwrap_or("").trim();
                        let short_ver = first_line
                            .split_whitespace()
                            .find(|tok| {
                                tok.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
                                    || tok.starts_with('v')
                            })
                            .unwrap_or("");
                        let runtime_entry = if short_ver.is_empty() {
                            bin.to_string()
                        } else {
                            format!("{} {}", bin, short_ver.trim_start_matches('v'))
                        };
                        if bin == "python3" {
                            let py_pkg_probe = spawn("python3")
                                .args([
                                    "-c",
                                    "import importlib.util; pkgs=['flask','fastapi','requests','yfinance']; found=[p for p in pkgs if importlib.util.find_spec(p)]; print(','.join(found) if found else 'STDLIB_ONLY')",
                                ])
                                .stdin(std::process::Stdio::null())
                                .stdout(std::process::Stdio::piped())
                                .stderr(std::process::Stdio::piped())
                                .output();
                            match py_pkg_probe {
                                Ok(p_out) if p_out.status.success() => {
                                    let pkg_str =
                                        String::from_utf8_lossy(&p_out.stdout).trim().to_string();
                                    if pkg_str == "STDLIB_ONLY" || pkg_str.is_empty() {
                                        available.push(format!(
                                            "{} (stdlib only — http.server/urllib.request available; no flask/yfinance/requests installed)",
                                            runtime_entry
                                        ));
                                    } else {
                                        available
                                            .push(format!("{} (installed: {})", runtime_entry, pkg_str));
                                    }
                                }
                                _ => available.push(runtime_entry),
                            }
                        } else {
                            available.push(runtime_entry);
                        }
                    }
                    _ => unavailable.push(bin.to_string()),
                }
            }
            if unavailable.is_empty() {
                format!("Available runtimes: {}", available.join(", "))
            } else {
                format!(
                    "Available runtimes: {} | Not installed on PATH: {}",
                    available.join(", "),
                    unavailable.join(", ")
                )
            }
        })
        .clone()
}

/// Costruisce il contesto persistente del progetto per il System Prompt dell'Agente AI.
pub fn build_project_context<F>(
    project_root: &Path,
    spawn: &F,
) -> Result<ProjectContextPayload, String>
where
    F: Fn(&str) -> Command,
{
    let mut total_files = 0usize;
    let mut total_lines = 0usize;
    let tree = scan_directory_recursive(
        project_root,
        project_root,
        &mut total_files,
        &mut total_lines,
        0,
    )?;

    let mut tree_lines = Vec::new();
    flatten_tree_lines(&tree, 0, &mut tree_lines);
    let tree_text = if tree_lines.is_empty() {
        "(empty directory)".to_string()
    } else {
        tree_lines.join("\n")
    };

    let mut main_files: Vec<MainFileSnippet> = Vec::new();
    let mut total_snippet_chars = 0usize;
    let mut added_paths: HashSet<String> = HashSet::new();

    let mut candidate_rel_paths: Vec<String> =
        KEY_CONTEXT_FILENAMES.iter().map(|s| (*s).to_string()).collect();
    for rel in KEY_CONTEXT_REL_PATHS {
        candidate_rel_paths.push((*rel).to_string());
    }
    collect_dynamic_source_candidates(&tree, &mut candidate_rel_paths);

    for rel in candidate_rel_paths {
        if total_snippet_chars >= 14_000 || main_files.len() >= 10 {
            break;
        }
        if !added_paths.insert(rel.clone()) || is_sensitive_path(&rel) {
            continue;
        }
        let full = project_root.join(&rel);
        if !full.is_file() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&full) else {
            continue;
        };
        let max_chars = 3_500;
        let (snippet, truncated) = if raw.len() > max_chars {
            let mut cut = max_chars;
            while cut > 0 && !raw.is_char_boundary(cut) {
                cut -= 1;
            }
            (format!("{}\n... [truncated]", &raw[..cut]), true)
        } else {
            (raw, false)
        };
        total_snippet_chars += snippet.len();
        main_files.push(MainFileSnippet { path: rel, content: snippet, truncated });
    }

    let recent_commits = if project_root.join(".git").exists() {
        git::run_git_cmd(project_root, &["log", "-n", "5", "--oneline"], spawn)
            .unwrap_or_default()
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };

    let (recent_log_tail, log_lines_count) = collect_log_tail(project_root);
    let project_rules = collect_project_rules(project_root);

    let project_name = project_root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| project_root.to_string_lossy().to_string());

    let mut prompt_sections = vec![
        format!(
            "Project: {} ({} files, {} lines)",
            project_name, total_files, total_lines
        ),
        detect_environment_runtimes_summary(spawn),
        format!("Project structure:\n{}", tree_text),
    ];

    if let Some(ref rules) = project_rules {
        prompt_sections.push(format!("Project rules (.syndrules / AGENTS.md):\n{}", rules));
    }

    if !main_files.is_empty() {
        let files_block = main_files
            .iter()
            .map(|f| format!("--- FILE: {} ---\n{}", f.path, f.content))
            .collect::<Vec<_>>()
            .join("\n\n");
        prompt_sections.push(format!("Main files:\n{}", files_block));
    }

    if !recent_commits.is_empty() {
        prompt_sections.push(format!(
            "Recent git commits (last 5):\n{}",
            recent_commits.join("\n")
        ));
    }

    if let Some(ref log_tail) = recent_log_tail {
        prompt_sections.push(format!(
            "Recent logs (last {} lines):\n{}",
            log_lines_count, log_tail
        ));
    }

    Ok(ProjectContextPayload {
        project_root: project_root.to_string_lossy().to_string(),
        project_name,
        file_count: total_files,
        total_lines,
        tree_text,
        main_files,
        recent_commits,
        recent_log_tail,
        log_lines_count,
        project_rules,
        prompt_context: prompt_sections.join("\n\n"),
    })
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
            "synd-project-{}-{}",
            crate::now_ms(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src/index.js"), "const a = 1;").unwrap();
        fs::write(dir.join(".env"), "SECRET=1").unwrap();
        dir
    }

    #[test]
    fn write_read_delete_roundtrip_inside_root() {
        let root = temp_root();

        let written = write_file(&root, "src/app.ts", "export const x = 1;").unwrap();
        assert!(written.created);
        assert_eq!(written.relative_path, "src/app.ts");
        assert_eq!(written.bytes_written, "export const x = 1;".len());

        // Riscrittura: non più "created".
        let rewritten = write_file(&root, "src/app.ts", "export const x = 2;").unwrap();
        assert!(!rewritten.created);

        let read = read_file(&root, "src/app.ts").unwrap();
        assert_eq!(read.relative_path, "src/app.ts");
        assert_eq!(read.content, "export const x = 2;");
        assert_eq!(read.line_count, 1);
        assert!(!read.compressed);

        let dir = create_directory(&root, "src/nested/deep").unwrap();
        assert_eq!(dir, "src/nested/deep");

        let removed = delete_file(&root, "src/app.ts").unwrap();
        assert_eq!(removed, "src/app.ts");
        assert!(read_file(&root, "src/app.ts").is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn file_ops_block_sensitive_and_traversal() {
        let root = temp_root();

        assert!(read_file(&root, "../etc/passwd").is_err());
        assert!(read_file(&root, ".env").is_err());
        assert!(write_file(&root, "../outside.txt", "x").is_err());
        assert!(create_directory(&root, "../escape").is_err());
        assert!(delete_file(&root, ".git/config").is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn read_file_rejects_directory_and_binary() {
        let root = temp_root();

        assert!(read_file(&root, "src").is_err());

        fs::write(root.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
        assert!(read_file(&root, "bin.dat").is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn build_project_overview_excludes_noise_and_counts_files() {
        let root = temp_root();
        // Rumore da escludere.
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("node_modules/pkg/x.js"), "ignored").unwrap();
        fs::write(root.join("README.md"), "# demo").unwrap();

        let overview = build_project_overview(&root, &default_spawn).unwrap();
        assert!(!overview.is_git_repo);
        assert!(overview.checkpoint_sha.is_none());
        assert_eq!(overview.total_files, 3, "src/index.js + .env + README.md");
        let names: Vec<&str> = overview.tree.iter().map(|n| n.name.as_str()).collect();
        assert!(names.contains(&"src"));
        assert!(!names.contains(&"node_modules"), "node_modules deve essere escluso");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn build_project_context_summarizes_structure_and_main_files() {
        let root = temp_root();
        fs::write(root.join("package.json"), "{\"name\":\"demo\"}").unwrap();

        let ctx = build_project_context(&root, &default_spawn).unwrap();
        assert_eq!(ctx.file_count, 3);
        assert!(ctx.prompt_context.contains(
            "Available runtimes:"
        ));
        assert!(ctx.prompt_context.contains("Project structure:"));
        // package.json è un key-context filename → incluso come main file.
        let has_pkg = ctx.main_files.iter().any(|f| f.path == "package.json");
        assert!(has_pkg, "package.json dovrebbe essere un main file");
        assert!(ctx.prompt_context.contains("--- FILE: package.json ---"));

        fs::remove_dir_all(&root).ok();
    }
}
