//! Adapter sottile per il runtime llama.cpp / GGUF. La logica vive in `syndicate_core::llama_runtime`.

use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::AppState;

// Re-export: `main.rs` usa `llama_runtime::stop_managed_llama_server`; il tipo
// `LlamaServerLaunchResult` è il tipo di ritorno del comando `launch_gguf_model`.
pub use syndicate_core::llama_runtime::{stop_managed_llama_server, LlamaServerLaunchResult};

fn notify_from_app(app: AppHandle) -> syndicate_core::notify::NotifyFn {
    Arc::new(move |name: &str, payload: serde_json::Value| {
        let _ = app.emit(name, payload);
    })
}

#[tauri::command]
pub async fn pick_gguf_model(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().add_filter("GGUF Model", &["gguf"]).blocking_pick_file();
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
pub async fn stop_llama_server() -> Result<(), String> {
    syndicate_core::llama_runtime::stop_managed_llama_server();
    Ok(())
}

#[tauri::command]
pub async fn launch_gguf_model(
    app: AppHandle,
    state: State<'_, AppState>,
    model_path_or_uri: String,
    port: Option<u16>,
    ctx_size: Option<u32>,
) -> Result<LlamaServerLaunchResult, String> {
    let notify = notify_from_app(app);
    syndicate_core::llama_runtime::launch_gguf_model(
        &notify,
        &state.http_client,
        &state.cancel_model_install,
        model_path_or_uri,
        port,
        ctx_size,
    )
    .await
}
