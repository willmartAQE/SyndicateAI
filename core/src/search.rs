//! Ricerca testuale rapida (case-insensitive) nel progetto, senza embedding.
//!
//! Estratto da `src-tauri/src/agent.rs` (Fase 1 del re-platforming). Salta il
//! rumore tramite [`crate::project::should_exclude_entry`] (node_modules, dist,
//! ...) e i file sensibili via [`crate::sandbox::is_sensitive_path`].

use crate::paths::normalize_rel_path;
use crate::project::should_exclude_entry;
use crate::sandbox::is_sensitive_path;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeSearchMatch {
    pub path: String,
    pub line_number: usize,
    pub line_text: String,
    pub query: String,
}

pub fn search_project_files_blocking(
    root: &Path,
    queries: &[String],
    max_results: usize,
) -> Vec<CodeSearchMatch> {
    let clean_queries: Vec<(String, String)> = queries
        .iter()
        .map(|q| q.trim().to_string())
        .filter(|q| q.chars().count() >= 2)
        .take(6)
        .map(|q| {
            let lower = q.to_ascii_lowercase();
            (q, lower)
        })
        .collect();
    if clean_queries.is_empty() || max_results == 0 {
        return Vec::new();
    }

    let mut matches = Vec::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut visited_files = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        if depth > 10 || matches.len() >= max_results || visited_files >= 600 {
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            if matches.len() >= max_results || visited_files >= 600 {
                break;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let is_dir = path.is_dir();
            if should_exclude_entry(&name, is_dir) {
                continue;
            }
            if is_dir {
                stack.push((path, depth + 1));
                continue;
            }

            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.len() == 0 || meta.len() > 256 * 1024 {
                continue;
            }
            visited_files += 1;

            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if bytes.iter().take(512).any(|&b| b == 0) {
                continue;
            }
            let Ok(text) = std::str::from_utf8(&bytes) else {
                continue;
            };

            let rel_path = path
                .strip_prefix(root)
                .map(normalize_rel_path)
                .unwrap_or_else(|_| name.clone());
            if is_sensitive_path(&rel_path) {
                continue;
            }

            for (idx, line) in text.lines().enumerate() {
                let lower_line = line.to_ascii_lowercase();
                for (orig_q, lower_q) in &clean_queries {
                    if lower_line.contains(lower_q) {
                        let snippet: String = line.trim().chars().take(180).collect();
                        matches.push(CodeSearchMatch {
                            path: rel_path.clone(),
                            line_number: idx + 1,
                            line_text: snippet,
                            query: orig_q.clone(),
                        });
                        break;
                    }
                }
                if matches.len() >= max_results {
                    break;
                }
            }
        }
    }

    matches
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    #[test]
    fn finds_term_in_src_and_skips_node_modules() {
        let root = std::env::temp_dir().join(format!(
            "synd-search-{}-{}",
            crate::now_ms(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("src/a.ts"), "const fetchXyz = 1;\n").unwrap();
        fs::write(root.join("node_modules/x.ts"), "const fetchXyz = 2;\n").unwrap();

        let hits = search_project_files_blocking(&root, &["fetchXyz".to_string()], 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src/a.ts");
        assert_eq!(hits[0].query, "fetchXyz");

        let _ = fs::remove_dir_all(&root);
    }
}
