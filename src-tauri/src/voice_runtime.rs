//! Adapter sottile per il runtime voce. La logica vive in `syndicate_core::voice_runtime`.

use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::AppState;

// Re-export: `main.rs` usa `voice_runtime::stop_managed_voice_server`.
pub use syndicate_core::voice_runtime::{stop_managed_voice_server, VoiceDictationStatus};

fn notify_from_app(app: AppHandle) -> syndicate_core::notify::NotifyFn {
    Arc::new(move |name: &str, payload: serde_json::Value| {
        let _ = app.emit(name, payload);
    })
}

#[tauri::command]
pub fn get_voice_dictation_status() -> Result<VoiceDictationStatus, String> {
    syndicate_core::voice_runtime::get_voice_dictation_status()
}

#[tauri::command]
pub async fn stop_voice_dictation_server() -> Result<(), String> {
    syndicate_core::voice_runtime::stop_voice_dictation_server()
}

#[tauri::command]
pub async fn cancel_voice_dictation_install() -> Result<(), String> {
    syndicate_core::voice_runtime::cancel_voice_dictation_install()
}

#[tauri::command]
pub async fn ensure_voice_dictation_ready(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VoiceDictationStatus, String> {
    let notify = notify_from_app(app);
    syndicate_core::voice_runtime::ensure_voice_dictation_ready(&notify, &state.http_client).await
}
