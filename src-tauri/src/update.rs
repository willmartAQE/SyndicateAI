//! Adapter sottile per i comandi di aggiornamento e apertura URL esterni.
//! La logica vive in `syndicate_core::update`; qui si iniettano le dipendenze host
//! (`silent_command` per lo spawn GUI-safe, `app.exit(0)` come callback di chiusura).

use tauri::{AppHandle, State};

use crate::silent_command;
use crate::AppState;

// Re-export: il tipo di ritorno del comando è definito in `syndicate-core`.
pub use syndicate_core::update::UpdateCheckResult;

#[tauri::command]
pub async fn check_app_update(state: State<'_, AppState>) -> Result<UpdateCheckResult, String> {
    syndicate_core::update::check_app_update(
        &state.http_client,
        &silent_command,
        env!("CARGO_PKG_VERSION"),
    )
    .await
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    syndicate_core::update::open_external_url(url, &silent_command)
}

#[tauri::command]
pub async fn trigger_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let app_for_exit = app.clone();
    let request_exit = move || app_for_exit.exit(0);
    syndicate_core::update::trigger_app_update(
        &state.http_client,
        &silent_command,
        env!("CARGO_PKG_VERSION"),
        request_exit,
    )
    .await
}
