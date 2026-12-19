//! Operazioni Git dell'Agent Mode (checkpoint, diff, rollback, accept).
//!
//! Estratto da `src-tauri/src/agent.rs` (Fase 1 del re-platforming): la logica è
//! pura rispetto all'host. Lo spawn di `git` è **iniettato** (`F: Fn(&str) -> Command`)
//! così lo stesso codice gira sia nel crate Tauri (`silent_command`, PATH GUI-safe)
//! sia nel sidecar standalone ([`crate::sandbox::default_spawn`]).
//!
//! Lo stato del progetto (root attivo, ultimo checkpoint) **non** vive qui: è
//! responsabilità dell'host passar il `project_root` e il `base_ref`/`target_sha`.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::process::Command;

/// Contenuto di `.gitignore` scritto all'inizializzazione di un nuovo repo.
const DEFAULT_GITIGNORE: &str =
    "node_modules/\ntarget/\ndist/\nbuild/\n__pycache__/\n.venv/\n.syndai/\n.DS_Store\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointResult {
    pub commit_sha: String,
    pub created_new_commit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFileDiff {
    pub path: String,
    /// `"modified" | "added" | "deleted"`
    pub status: String,
    pub old_content: String,
    pub new_content: String,
    pub unified_diff: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptChangesResult {
    pub commit_sha: String,
    pub message: String,
    pub committed_files: usize,
}

/// Esegue `git <args>` nella cartella progetto e ritorna lo stdout trimmato.
///
/// In caso di exit code non-zero ritorna lo stderr (o lo stdout) come messaggio d'errore.
pub fn run_git_cmd<F>(project_root: &Path, args: &[&str], spawn: &F) -> Result<String, String>
where
    F: Fn(&str) -> Command,
{
    let output = spawn("git")
        .args(args)
        .current_dir(project_root)
        .output()
        .map_err(|e| format!("Impossibile eseguire git: {}", e))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(if detail.is_empty() {
            format!("Comando git {:?} fallito ({}).", args, output.status)
        } else {
            detail
        })
    }
}

/// Imposta un'identità git locale al repo se l'utente non ne ha già una.
pub fn ensure_git_identity_local<F>(project_root: &Path, spawn: &F)
where
    F: Fn(&str) -> Command,
{
    let has_name = run_git_cmd(project_root, &["config", "--get", "user.name"], spawn)
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let has_email = run_git_cmd(project_root, &["config", "--get", "user.email"], spawn)
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    if !has_name {
        let _ = run_git_cmd(project_root, &["config", "user.name", "Syndicate AI"], spawn);
    }
    if !has_email {
        let _ = run_git_cmd(
            project_root,
            &["config", "user.email", "agent@syndicate-ai.local"],
            spawn,
        );
    }
}

/// Inizializza git nel progetto se assente (con `.gitignore` e commit iniziale).
///
/// Ritorna `true` se il repo è stato appena creato.
pub fn init_git_repo<F>(project_root: &Path, spawn: &F) -> Result<bool, String>
where
    F: Fn(&str) -> Command,
{
    let git_dir = project_root.join(".git");
    let was_repo = git_dir.exists();
    if !was_repo {
        run_git_cmd(project_root, &["init"], spawn)?;
        let gitignore_path = project_root.join(".gitignore");
        if !gitignore_path.exists() {
            let _ = fs::write(&gitignore_path, DEFAULT_GITIGNORE);
        }
    }

    ensure_git_identity_local(project_root, spawn);

    let has_head = run_git_cmd(project_root, &["rev-parse", "--verify", "HEAD"], spawn).is_ok();
    if !has_head {
        let _ = run_git_cmd(project_root, &["add", "-A"], spawn);
        let _ = run_git_cmd(
            project_root,
            &[
                "commit",
                "--allow-empty",
                "-m",
                "Initial commit (Syndicate AI Agent)",
            ],
            spawn,
        );
    }

    Ok(!was_repo)
}

/// Crea un checkpoint Git prima delle modifiche dell'agente (commit se il tree è sporco).
pub fn create_checkpoint<F>(project_root: &Path, spawn: &F) -> Result<CheckpointResult, String>
where
    F: Fn(&str) -> Command,
{
    init_git_repo(project_root, spawn)?;
    let status = run_git_cmd(project_root, &["status", "--porcelain"], spawn)?;
    let mut created_new_commit = false;

    if !status.is_empty() {
        run_git_cmd(project_root, &["add", "-A"], spawn)?;
        run_git_cmd(
            project_root,
            &["commit", "-m", "Syndicate AI checkpoint before changes"],
            spawn,
        )?;
        created_new_commit = true;
    }

    let commit_sha = run_git_cmd(project_root, &["rev-parse", "HEAD"], spawn)?;
    Ok(CheckpointResult { commit_sha, created_new_commit })
}

/// Differenze per singolo file dall'ultimo checkpoint (`base_ref`) o da HEAD.
pub fn get_diff_since_checkpoint<F>(
    project_root: &Path,
    base_ref: Option<&str>,
    spawn: &F,
) -> Result<Vec<AgentFileDiff>, String>
where
    F: Fn(&str) -> Command,
{
    init_git_repo(project_root, spawn)?;

    let base_ref = base_ref.unwrap_or("HEAD").to_string();

    let tracked_status =
        run_git_cmd(project_root, &["diff", "--name-status", &base_ref], spawn).unwrap_or_default();
    let untracked_raw = run_git_cmd(
        project_root,
        &["ls-files", "--others", "--exclude-standard"],
        spawn,
    )
    .unwrap_or_default();

    let mut seen: HashSet<String> = HashSet::new();
    let mut diffs: Vec<AgentFileDiff> = Vec::new();

    for line in tracked_status.lines() {
        let mut parts = line.split('\t');
        let Some(code) = parts.next() else { continue };
        let Some(rel_path) = parts.next() else { continue };
        let rel = rel_path.trim().to_string();
        if rel.is_empty() || !seen.insert(rel.clone()) {
            continue;
        }

        let status = if code.starts_with('A') {
            "added"
        } else if code.starts_with('D') {
            "deleted"
        } else {
            "modified"
        }
        .to_string();

        let old_content = if status == "added" {
            String::new()
        } else {
            let spec = format!("{}:{}", base_ref, rel);
            run_git_cmd(project_root, &["show", &spec], spawn).unwrap_or_default()
        };

        let full_path = project_root.join(&rel);
        let new_content = if status == "deleted" || !full_path.exists() {
            String::new()
        } else {
            fs::read_to_string(&full_path).unwrap_or_default()
        };

        let unified_diff =
            run_git_cmd(project_root, &["diff", &base_ref, "--", &rel], spawn).unwrap_or_default();

        diffs.push(AgentFileDiff { path: rel, status, old_content, new_content, unified_diff });
    }

    for line in untracked_raw.lines() {
        let rel = line.trim().to_string();
        if rel.is_empty() || !seen.insert(rel.clone()) {
            continue;
        }
        let full_path = project_root.join(&rel);
        let new_content = fs::read_to_string(&full_path).unwrap_or_default();
        diffs.push(AgentFileDiff {
            path: rel,
            status: "added".to_string(),
            old_content: String::new(),
            new_content,
            unified_diff: String::new(),
        });
    }

    Ok(diffs)
}

/// Annulla le modifiche dell'agente ripristinando `target_sha` (o HEAD) e pulendo i file non tracciati.
pub fn rollback_to_checkpoint<F>(
    project_root: &Path,
    target_sha: &str,
    spawn: &F,
) -> Result<String, String>
where
    F: Fn(&str) -> Command,
{
    run_git_cmd(project_root, &["reset", "--hard", target_sha], spawn)?;
    run_git_cmd(project_root, &["clean", "-fd"], spawn)?;

    Ok(run_git_cmd(project_root, &["rev-parse", "HEAD"], spawn)
        .unwrap_or_else(|_| target_sha.to_string()))
}

/// Conferma le modifiche correnti con un commit Git (messaggio dell'AI o di default).
pub fn accept_changes<F>(
    project_root: &Path,
    message: Option<&str>,
    spawn: &F,
) -> Result<AcceptChangesResult, String>
where
    F: Fn(&str) -> Command,
{
    init_git_repo(project_root, spawn)?;

    let commit_msg = message
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| "feat(agent): apply Syndicate AI changes".to_string());

    let status_before = run_git_cmd(project_root, &["status", "--porcelain"], spawn)?;
    let committed_files = status_before.lines().filter(|l| !l.trim().is_empty()).count();

    if committed_files == 0 {
        let head = run_git_cmd(project_root, &["rev-parse", "HEAD"], spawn)?;
        return Ok(AcceptChangesResult { commit_sha: head, message: commit_msg, committed_files: 0 });
    }

    run_git_cmd(project_root, &["add", "-A"], spawn)?;
    run_git_cmd(project_root, &["commit", "-m", &commit_msg], spawn)?;
    let commit_sha = run_git_cmd(project_root, &["rev-parse", "HEAD"], spawn)?;

    Ok(AcceptChangesResult { commit_sha, message: commit_msg, committed_files })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::default_spawn;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    /// Requisito: `git` deve essere nel PATH della macchina di test.
    fn temp_repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "synd-git-{}-{}",
            crate::now_ms(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("app.txt"), "v1").unwrap();
        dir
    }

    #[test]
    fn init_creates_repo_gitignore_and_initial_commit() {
        let root = temp_repo();

        let created = init_git_repo(&root, &default_spawn).unwrap();
        assert!(created, "prima init deve riportare creazione");
        assert!(root.join(".git").exists());
        assert!(root.join(".gitignore").exists());
        assert!(run_git_cmd(&root, &["rev-parse", "HEAD"], &default_spawn).is_ok());

        // Idempotente: la seconda chiamata non ricrea.
        let again = init_git_repo(&root, &default_spawn).unwrap();
        assert!(!again);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn checkpoint_then_diff_reports_modification() {
        let root = temp_repo();
        // init committa lo stato corrente: un checkpoint immediato è quindi "pulito".
        init_git_repo(&root, &default_spawn).unwrap();

        // Rendi il tree sporco: il checkpoint deve creare un commit.
        fs::write(root.join("app.txt"), "v1b").unwrap();
        let base = create_checkpoint(&root, &default_spawn).unwrap();
        assert!(base.created_new_commit);

        // Checkpoint su tree pulito: nessun nuovo commit.
        let clean = create_checkpoint(&root, &default_spawn).unwrap();
        assert!(!clean.created_new_commit);
        assert_eq!(clean.commit_sha, base.commit_sha);

        // Modifica un file tracciato.
        fs::write(root.join("app.txt"), "v2").unwrap();
        let diffs = get_diff_since_checkpoint(&root, Some(&base.commit_sha), &default_spawn).unwrap();
        let entry = diffs.iter().find(|d| d.path == "app.txt").expect("diff mancante");
        assert_eq!(entry.status, "modified");
        assert_eq!(entry.old_content.trim(), "v1b");
        assert_eq!(entry.new_content.trim(), "v2");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn diff_reports_untracked_file_as_added() {
        let root = temp_repo();
        let base = create_checkpoint(&root, &default_spawn).unwrap();

        fs::write(root.join("nuovo.txt"), "ciao").unwrap();
        let diffs = get_diff_since_checkpoint(&root, Some(&base.commit_sha), &default_spawn).unwrap();
        let entry = diffs.iter().find(|d| d.path == "nuovo.txt").expect("untracked mancante");
        assert_eq!(entry.status, "added");
        assert_eq!(entry.new_content.trim(), "ciao");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn accept_commits_pending_changes_and_rollback_restores() {
        let root = temp_repo();
        let base = create_checkpoint(&root, &default_spawn).unwrap();

        fs::write(root.join("app.txt"), "v2").unwrap();

        let accepted = accept_changes(&root, Some("feat: test"), &default_spawn).unwrap();
        assert_eq!(accepted.committed_files, 1);
        assert!(accepted.commit_sha != base.commit_sha);

        // Fai un'altra modifica e poi rollback verso il commit accettato.
        fs::write(root.join("app.txt"), "v3").unwrap();
        let restored = rollback_to_checkpoint(&root, &accepted.commit_sha, &default_spawn).unwrap();
        assert_eq!(restored, accepted.commit_sha);
        assert_eq!(fs::read_to_string(root.join("app.txt")).unwrap().trim(), "v2");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn accept_with_clean_tree_reports_zero_files() {
        let root = temp_repo();
        let base = create_checkpoint(&root, &default_spawn).unwrap();

        let res = accept_changes(&root, None, &default_spawn).unwrap();
        assert_eq!(res.committed_files, 0);
        assert_eq!(res.commit_sha, base.commit_sha);

        fs::remove_dir_all(&root).ok();
    }
}
