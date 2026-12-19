//! Adapter sottile per il modulo RAG semantico. La logica vive in `syndicate_core::rag`.

use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::agent::get_active_project_root;
use crate::AppState;

// Re-export: i tipi di ritorno dei comandi sono definiti in `syndicate-core`.
pub use syndicate_core::rag::{RagIndexStatus, RagSearchResponse};

fn notify_from_app(app: AppHandle) -> syndicate_core::notify::NotifyFn {
    Arc::new(move |name: &str, payload: serde_json::Value| {
        let _ = app.emit(name, payload);
    })
}

#[tauri::command]
pub async fn index_project_rag(
    app: AppHandle,
    state: State<'_, AppState>,
    force: Option<bool>,
    ollama_url: Option<String>,
) -> Result<RagIndexStatus, String> {
    let root = get_active_project_root(&state)?;
    let notify = notify_from_app(app);
    syndicate_core::rag::index_project_rag(&notify, &state.http_client, &root, ollama_url, force).await
}

#[tauri::command]
pub async fn query_project_rag(
    state: State<'_, AppState>,
    query: String,
    ollama_url: Option<String>,
    top_k: Option<usize>,
    exclude_paths: Option<Vec<String>>,
) -> Result<RagSearchResponse, String> {
    let root = get_active_project_root(&state)?;
    syndicate_core::rag::query_project_rag(
        &state.http_client,
        &root,
        query,
        ollama_url,
        top_k,
        exclude_paths,
    )
    .await
}

#[tauri::command]
pub async fn get_rag_status(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
) -> Result<RagIndexStatus, String> {
    let root = get_active_project_root(&state)?;
    syndicate_core::rag::get_rag_status(&state.http_client, &root, ollama_url).await
}

#[tauri::command]
pub async fn clear_project_rag(state: State<'_, AppState>) -> Result<(), String> {
    let root = get_active_project_root(&state)?;
    syndicate_core::rag::clear_project_rag(&root).await
}
