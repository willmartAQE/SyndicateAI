//! Adapter sottile per il modulo Trainer. La logica vive in `syndicate_core::trainer`.

use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::agent::get_active_project_root;
use crate::{silent_command, AppState};

use syndicate_core::trainer::{
    DatasetExampleInput, DatasetStats, SavedLoraAdapter, TrainerEnvironmentStatus,
    TrainingJobConfig, TrainingLocalResult, WorkerTrainingResult,
};

fn notify_from_app(app: AppHandle) -> syndicate_core::notify::NotifyFn {
    Arc::new(move |name: &str, payload: serde_json::Value| {
        let _ = app.emit(name, payload);
    })
}

#[tauri::command]
pub async fn check_trainer_environment() -> Result<TrainerEnvironmentStatus, String> {
    syndicate_core::trainer::check_trainer_environment(&silent_command).await
}

#[tauri::command]
pub async fn install_trainer_dependencies(
    app: AppHandle,
) -> Result<TrainerEnvironmentStatus, String> {
    let notify = notify_from_app(app);
    syndicate_core::trainer::install_trainer_dependencies(&notify, &silent_command).await
}

#[tauri::command]
pub fn get_project_dataset_stats(state: State<'_, AppState>) -> Result<DatasetStats, String> {
    let root = get_active_project_root(&state)?;
    syndicate_core::trainer::get_project_dataset_stats(&root)
}

#[tauri::command]
pub fn append_dataset_examples(
    state: State<'_, AppState>,
    examples: Vec<DatasetExampleInput>,
) -> Result<DatasetStats, String> {
    let root = get_active_project_root(&state)?;
    syndicate_core::trainer::append_dataset_examples(&root, examples)
}

#[tauri::command]
pub fn export_project_dataset(state: State<'_, AppState>) -> Result<String, String> {
    let root = get_active_project_root(&state)?;
    syndicate_core::trainer::export_project_dataset(&root)
}

#[tauri::command]
pub async fn run_local_lora_training(
    app: AppHandle,
    state: State<'_, AppState>,
    config: TrainingJobConfig,
) -> Result<TrainingLocalResult, String> {
    let root = get_active_project_root(&state)?;
    let notify = notify_from_app(app);
    syndicate_core::trainer::run_local_lora_training(
        &state.worker_cancellations,
        &notify,
        &root,
        config,
        &silent_command,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn execute_worker_training_job(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    base_model_hf: String,
    method: String,
    epochs: u32,
    lora_rank: u32,
    learning_rate: f64,
    max_seq_len: u32,
    dataset_jsonl: String,
    hf_token: Option<String>,
    dry_run: Option<bool>,
    expected_dataset_sha256: Option<String>,
) -> Result<WorkerTrainingResult, String> {
    let notify = notify_from_app(app);
    syndicate_core::trainer::execute_worker_training_job(
        &state.worker_cancellations,
        &notify,
        job_id,
        base_model_hf,
        method,
        epochs,
        lora_rank,
        learning_rate,
        max_seq_len,
        dataset_jsonl,
        hf_token,
        dry_run,
        expected_dataset_sha256,
        &silent_command,
    )
    .await
}

#[tauri::command]
pub fn cancel_training_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    syndicate_core::trainer::cancel_training_job(&state.worker_cancellations, job_id)
}

#[tauri::command]
pub fn save_remote_lora_adapter(
    adapter_name: String,
    chunks_b64: Vec<String>,
    base_model_hf: Option<String>,
    method: Option<String>,
    expected_archive_sha256: Option<String>,
    dataset_sha256: Option<String>,
) -> Result<SavedLoraAdapter, String> {
    syndicate_core::trainer::save_remote_lora_adapter(
        adapter_name,
        chunks_b64,
        base_model_hf,
        method,
        expected_archive_sha256,
        dataset_sha256,
        &silent_command,
    )
}

#[tauri::command]
pub fn list_saved_adapters() -> Result<Vec<SavedLoraAdapter>, String> {
    syndicate_core::trainer::list_saved_adapters()
}

#[tauri::command]
pub async fn merge_lora_adapter_to_ollama(
    app: AppHandle,
    state: State<'_, AppState>,
    adapter_name: String,
    base_model_hf: String,
    ollama_model_name: String,
    hf_token: Option<String>,
) -> Result<String, String> {
    let notify = notify_from_app(app);
    syndicate_core::trainer::merge_lora_adapter_to_ollama(
        &state.worker_cancellations,
        &notify,
        adapter_name,
        base_model_hf,
        ollama_model_name,
        hf_token,
        &silent_command,
    )
    .await
}
