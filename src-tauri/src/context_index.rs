//! Wrapper Tauri sul Context Index: la logica vive in `syndicate-core`.
//!
//! `main.rs` registra i comandi qui; ogni comando risolve la root del progetto
//! attivo e delega alla funzione pura [`syndicate_core::context_index`].
use tauri::State;

use crate::agent::get_active_project_root;
use crate::AppState;

// Re-export usati altrove nel crate (`agent.rs`, `external_links.rs`) e dai
// tipi di ritorno dei wrapper qui sotto.
pub use syndicate_core::context_index::{
    compress_and_index_output, CompressedOutput, ContextSearchHit, ContextStats,
    DEFAULT_COMPRESSION_THRESHOLD_BYTES,
};

#[tauri::command]
pub fn ctx_search(
    state: State<'_, AppState>,
    query: String,
    scope: Option<String>,
    session_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ContextSearchHit>, String> {
    let root = get_active_project_root(&state).ok();
    syndicate_core::context_index::search_context_index(
        root.as_deref(),
        &query,
        scope.as_deref().unwrap_or("project"),
        session_id.as_deref(),
        limit.unwrap_or(6),
    )
}

#[tauri::command]
pub fn ctx_stats(state: State<'_, AppState>) -> Result<ContextStats, String> {
    let root = get_active_project_root(&state).ok();
    syndicate_core::context_index::get_context_stats(root.as_deref())
}

#[tauri::command]
pub fn ctx_clear(state: State<'_, AppState>) -> Result<(), String> {
    let root = get_active_project_root(&state).ok();
    syndicate_core::context_index::clear_context_index(root.as_deref())
}

#[tauri::command]
pub fn ctx_index_text(
    state: State<'_, AppState>,
    content: String,
    source: String,
    session_id: Option<String>,
    category: Option<String>,
    threshold_bytes: Option<usize>,
) -> Result<CompressedOutput, String> {
    let root = get_active_project_root(&state).ok();
    Ok(syndicate_core::context_index::compress_and_index_output(
        root.as_deref(),
        &content,
        &source,
        session_id.as_deref().unwrap_or("default"),
        category.as_deref().unwrap_or("tool"),
        threshold_bytes.unwrap_or(DEFAULT_COMPRESSION_THRESHOLD_BYTES),
    ))
}
