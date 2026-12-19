//! Confinamento dei percorsi al project root.
//!
//! Estratto da `src-tauri/src/agent.rs` (Fase 1): garantisce che ogni path resti
//! dentro la cartella di progetto, bloccando traversal (`..`), escape da symlink
//! e accesso diretto a `.git` o file sensibili. Nessuna dipendenza da Tauri.

use crate::sandbox::is_sensitive_path;
use std::path::{Component, Path, PathBuf};

/// Converte un percorso relativo nella forma normalizzata con separatori `/`.
pub fn normalize_rel_path(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Risolve un percorso garantendo confinamento stretto nella cartella del progetto (`project_root`),
/// bloccando traversal (`..`), link simbolici esterni e scrittura nella directory `.git`.
pub fn resolve_sandboxed_path(
    project_root: &Path,
    raw_path: &str,
    allow_root_itself: bool,
) -> Result<(PathBuf, String), String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        if allow_root_itself {
            return Ok((project_root.to_path_buf(), String::new()));
        }
        return Err("Percorso file vuoto.".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Percorso non valido (null byte).".to_string());
    }
    if is_sensitive_path(trimmed) {
        return Err(format!(
            "Security Policy: Access to sensitive path '{}' is blocked by Syndicate AI.",
            trimmed
        ));
    }

    let canonical_root = project_root
        .canonicalize()
        .map_err(|e| format!("Cartella progetto non valida: {}", e))?;

    let candidate = Path::new(trimmed);
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        canonical_root.join(candidate)
    };

    // Verifica manuale dei componenti relativi prima di risolvere sul filesystem
    let mut normalized = PathBuf::new();
    for comp in joined.components() {
        match comp {
            Component::Prefix(p) => normalized.push(p.as_os_str()),
            Component::RootDir => normalized.push(Path::new("/")),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return Err("Accesso bloccato fuori dalla cartella progetto.".to_string());
                }
            }
            Component::Normal(seg) => {
                if seg.to_string_lossy() == ".git" {
                    return Err("Accesso diretto a `.git` bloccato per sicurezza.".to_string());
                }
                normalized.push(seg);
            }
        }
    }

    if normalized.exists() {
        let canonical_target = normalized
            .canonicalize()
            .map_err(|e| format!("Impossibile risolvere il percorso: {}", e))?;
        if !canonical_target.starts_with(&canonical_root) {
            return Err("Sandboxing: percorso al di fuori della cartella progetto.".to_string());
        }
        if !allow_root_itself && canonical_target == canonical_root {
            return Err("Operazione non consentita sulla root del progetto.".to_string());
        }
        let rel = canonical_target
            .strip_prefix(&canonical_root)
            .map(normalize_rel_path)
            .unwrap_or_default();
        if is_sensitive_path(&rel) {
            return Err(format!(
                "Security Policy: Access to sensitive path '{}' is blocked by Syndicate AI.",
                rel
            ));
        }
        return Ok((canonical_target, rel));
    }

    // Se il file/cartella non esiste ancora, verifica l'antenato esistente più vicino contro symlink escape
    let mut tail_parts: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = normalized.as_path();
    while !cursor.exists() {
        let file_name = cursor
            .file_name()
            .ok_or_else(|| "Sandboxing: percorso fuori dalla cartella progetto.".to_string())?;
        tail_parts.push(file_name.to_os_string());
        cursor = cursor
            .parent()
            .ok_or_else(|| "Sandboxing: percorso fuori dalla cartella progetto.".to_string())?;
    }

    let canonical_ancestor = cursor
        .canonicalize()
        .map_err(|e| format!("Impossibile verificare la cartella padre: {}", e))?;
    if !canonical_ancestor.starts_with(&canonical_root) {
        return Err("Sandboxing: cartella di destinazione esterna al progetto.".to_string());
    }

    let mut resolved = canonical_ancestor;
    for part in tail_parts.into_iter().rev() {
        if part.to_string_lossy() == ".git" {
            return Err("Accesso diretto a `.git` bloccato per sicurezza.".to_string());
        }
        resolved.push(part);
    }

    let rel = resolved
        .strip_prefix(&canonical_root)
        .map(normalize_rel_path)
        .unwrap_or_default();
    if is_sensitive_path(&rel) {
        return Err(format!(
            "Security Policy: Access to sensitive path '{}' is blocked by Syndicate AI.",
            rel
        ));
    }
    Ok((resolved, rel))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("synd-paths-{}", crate::now_ms()));
        fs::create_dir_all(dir.join("src/auth")).unwrap();
        fs::write(dir.join("src/index.js"), "ok").unwrap();
        fs::write(dir.join("src/keyboard.ts"), "ok").unwrap();
        fs::write(dir.join(".env"), "secret").unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(dir.join(".git/config"), "git").unwrap();
        fs::create_dir_all(dir.join("certs")).unwrap();
        fs::write(dir.join("certs/private.pem"), "pem").unwrap();
        dir
    }

    #[test]
    fn resolves_inside_and_blocks_escapes() {
        let root = temp_root();
        let canonical_root = root.canonicalize().unwrap();

        // dentro: esistente e nuovo
        assert!(resolve_sandboxed_path(&root, "src/index.js", false).is_ok());
        assert!(resolve_sandboxed_path(&root, "src/keyboard.ts", false).is_ok());
        assert!(resolve_sandboxed_path(&root, "src/auth/jwt.js", false).is_ok());

        // fuori / sensibile / root
        assert!(resolve_sandboxed_path(&root, "../etc/passwd", false).is_err());
        assert!(resolve_sandboxed_path(&root, "/etc/passwd", false).is_err());
        assert!(resolve_sandboxed_path(&root, ".git/config", false).is_err());
        assert!(resolve_sandboxed_path(&root, ".env", false).is_err());
        assert!(resolve_sandboxed_path(&root, "certs/private.pem", false).is_err());
        assert!(resolve_sandboxed_path(&root, "", false).is_err());
        assert!(resolve_sandboxed_path(&root, "", true).is_ok());

        let (resolved, rel) = resolve_sandboxed_path(&root, "src/index.js", false).unwrap();
        assert!(resolved.starts_with(&canonical_root));
        assert_eq!(rel, "src/index.js");

        fs::remove_dir_all(&root).ok();
    }
}
