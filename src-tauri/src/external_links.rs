//! Adapter sottile per la lettura di link esterni e la ricerca web.
//! La logica vive in `syndicate_core::external_links`.

use tauri::State;

use crate::agent::get_active_project_root;
use crate::AppState;

// Re-export: il tipo di ritorno dei comandi è definito in `syndicate-core`.
pub use syndicate_core::external_links::ExternalLinkContent;

#[tauri::command]
pub async fn fetch_external_links(
    state: State<'_, AppState>,
    urls: Vec<String>,
) -> Result<Vec<ExternalLinkContent>, String> {
    let root = get_active_project_root(&state).ok();
    syndicate_core::external_links::fetch_external_links(root.as_deref(), urls).await
}

#[tauri::command]
pub async fn search_external_context(
    state: State<'_, AppState>,
    queries: Vec<String>,
    include_github: Option<bool>,
) -> Result<Vec<ExternalLinkContent>, String> {
    let root = get_active_project_root(&state).ok();
    syndicate_core::external_links::search_external_context(root.as_deref(), queries, include_github)
        .await
}
