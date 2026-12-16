#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod context_index;
mod external_links;
mod lan_mesh;
mod llama_runtime;
mod rag;
mod trainer;
mod voice_runtime;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::hint::black_box;
#[cfg(not(target_os = "windows"))]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};
use sysinfo::System;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::process::Command as TokioCommand;

const DEFAULT_OLLAMA_URL: &str = "http://localhost:11434";
const DEFAULT_SERVER_URL: &str = "https://synd-ai-wm-01.fly.dev";
const HEARTBEAT_INTERVAL_SECS: u64 = 5;
static CACHED_CPU_GFLOPS: OnceLock<f64> = OnceLock::new();
static CACHED_RAM_BW_GBS: OnceLock<f64> = OnceLock::new();
static OLLAMA_INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OllamaInstallProgress {
    stage: String,
    completed_bytes: u64,
    total_bytes: u64,
    percent: u8,
}

fn emit_ollama_install_progress(
    app: &AppHandle,
    stage: &str,
    completed_bytes: u64,
    total_bytes: u64,
) {
    let percent = if total_bytes > 0 {
        ((completed_bytes.min(total_bytes) as f64 / total_bytes as f64) * 100.0).round() as u8
    } else {
        0
    };
    let _ = app.emit(
        "ollama-install-progress",
        OllamaInstallProgress {
            stage: stage.to_string(),
            completed_bytes,
            total_bytes,
            percent,
        },
    );
}

async fn download_ollama_installer(
    app: &AppHandle,
    url: &str,
    file_name: &str,
) -> Result<PathBuf, String> {
    use tokio::io::AsyncWriteExt;

    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Impossibile individuare la cache per Ollama: {}", e))?;
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| format!("Impossibile creare la cache per Ollama: {}", e))?;
    let file_path = cache_dir.join(file_name);
    let response = match reqwest::get(url).await {
        Ok(response) => response,
        Err(error) => {
            let _ = tokio::fs::remove_file(&file_path).await;
            return Err(format!("Download installer Ollama fallito: {}", error));
        }
    };
    if !response.status().is_success() {
        let _ = tokio::fs::remove_file(&file_path).await;
        return Err(format!(
            "Download installer Ollama fallito (HTTP {}).",
            response.status()
        ));
    }

    let total_bytes = response.content_length().unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(&file_path)
        .await
        .map_err(|e| format!("Impossibile creare il file installer Ollama: {}", e))?;
    let mut completed_bytes = 0_u64;
    let mut last_update = Instant::now();

    emit_ollama_install_progress(app, "download", 0, total_bytes);
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(error) => {
                let _ = tokio::fs::remove_file(&file_path).await;
                return Err(format!("Download installer Ollama interrotto: {}", error));
            }
        };
        if let Err(error) = file.write_all(&chunk).await {
            let _ = tokio::fs::remove_file(&file_path).await;
            return Err(format!("Scrittura installer Ollama fallita: {}", error));
        }
        completed_bytes += chunk.len() as u64;
        if last_update.elapsed() >= Duration::from_millis(300) {
            emit_ollama_install_progress(app, "download", completed_bytes, total_bytes);
            last_update = Instant::now();
        }
    }
    if let Err(error) = file.flush().await {
        let _ = tokio::fs::remove_file(&file_path).await;
        return Err(format!(
            "Finalizzazione download Ollama fallita: {}",
            error
        ));
    }
    emit_ollama_install_progress(app, "download", completed_bytes, total_bytes);
    Ok(file_path)
}

async fn install_ollama_platform(app: &AppHandle) -> Result<(), String> {
    if ollama_binary_candidates().iter().any(|binary| {
        silent_command(binary)
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
    }) {
        emit_ollama_install_progress(app, "start", 0, 0);
        if spawn_local_ollama_serve() {
            return Ok(());
        }
        return Err(
            "Ollama è già installato ma non è stato possibile avviare `ollama serve`.".to_string(),
        );
    }

    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "Impossibile determinare la cartella utente macOS.".to_string())?;
        let applications = home.join("Applications");
        let target_app = applications.join("Ollama.app");
        if target_app.exists() {
            return Err(format!(
                "Ollama.app esiste già in {} ma non è raggiungibile. Verifica l'installazione e riavvia l'app.",
                target_app.display()
            ));
        }
        let archive = download_ollama_installer(
            app,
            "https://ollama.com/download/Ollama-darwin.zip",
            "Ollama-darwin.zip",
        )
        .await?;
        tokio::fs::create_dir_all(&applications)
            .await
            .map_err(|e| {
                let _ = std::fs::remove_file(&archive);
                format!("Impossibile creare la cartella Applicazioni utente: {}", e)
            })?;
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let unpack_dir = std::env::temp_dir().join(format!("syndai-ollama-{}", nonce));
        tokio::fs::create_dir(&unpack_dir)
            .await
            .map_err(|e| {
                let _ = std::fs::remove_file(&archive);
                format!("Impossibile preparare l'estrazione di Ollama: {}", e)
            })?;

        emit_ollama_install_progress(app, "extract", 0, 0);
        let unpack_result = TokioCommand::new("ditto")
            .args(["-x", "-k", "--rsrc"])
            .arg(&archive)
            .arg(&unpack_dir)
            .status()
            .await;
        if !matches!(unpack_result, Ok(status) if status.success()) {
            let _ = tokio::fs::remove_dir_all(&unpack_dir).await;
            let _ = tokio::fs::remove_file(&archive).await;
            return Err("Estrazione dell'archivio ufficiale Ollama non riuscita.".to_string());
        }

        let extracted_app = unpack_dir.join("Ollama.app");
        if !extracted_app.is_dir() {
            let _ = tokio::fs::remove_dir_all(&unpack_dir).await;
            let _ = tokio::fs::remove_file(&archive).await;
            return Err("L'archivio ufficiale Ollama non contiene Ollama.app.".to_string());
        }
        let copy_result = TokioCommand::new("ditto")
            .arg(&extracted_app)
            .arg(&target_app)
            .status()
            .await;
        let _ = tokio::fs::remove_dir_all(&unpack_dir).await;
        if !matches!(copy_result, Ok(status) if status.success()) {
            let _ = tokio::fs::remove_file(&archive).await;
            return Err(format!(
                "Installazione di Ollama in {} non riuscita.",
                target_app.display()
            ));
        }
        let _ = tokio::fs::remove_file(&archive).await;
        emit_ollama_install_progress(app, "start", 0, 0);
        TokioCommand::new("open")
            .arg("-a")
            .arg(&target_app)
            .arg("--args")
            .arg("hidden")
            .spawn()
            .map_err(|e| format!("Ollama è installato ma non si avvia: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        let installer = download_ollama_installer(
            app,
            "https://ollama.com/download/OllamaSetup.exe",
            "OllamaSetup.exe",
        )
        .await?;
        emit_ollama_install_progress(app, "installer", 0, 0);
        let status = match TokioCommand::new(installer.as_os_str()).status().await {
            Ok(status) => status,
            Err(error) => {
                let _ = tokio::fs::remove_file(&installer).await;
                return Err(format!(
                    "Impossibile avviare l'installer ufficiale Ollama: {}",
                    error
                ));
            }
        };
        let _ = tokio::fs::remove_file(&installer).await;
        if !status.success() {
            return Err(format!(
                "L'installer Ollama è terminato con codice {}.",
                status.code().unwrap_or(-1)
            ));
        }
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        for existing_install in [
            Path::new("/usr/local/lib/ollama"),
            Path::new("/usr/lib/ollama"),
            Path::new("/opt/ollama/lib/ollama"),
        ] {
            if existing_install.exists() {
                return Err(format!(
                    "È presente un'installazione Ollama in {}. Per sicurezza, aggiorna o rimuovi quella installazione prima di procedere.",
                    existing_install.display()
                ));
            }
        }
        let installer =
            download_ollama_installer(app, "https://ollama.com/install.sh", "ollama-install.sh")
                .await?;
        emit_ollama_install_progress(app, "installer", 0, 0);
        let status = match TokioCommand::new("pkexec")
            .arg("sh")
            .arg(&installer)
            .status()
            .await
        {
            Ok(status) => status,
            Err(error) => {
                let _ = tokio::fs::remove_file(&installer).await;
                return Err(format!(
                    "Avvio dell'installer Ollama con autorizzazione di sistema non riuscito (pkexec): {}. Installa Ollama da https://ollama.com/download/linux e riprova.",
                    error
                ));
            }
        };
        let _ = tokio::fs::remove_file(&installer).await;
        if !status.success() {
            return Err("Installazione Ollama annullata o non riuscita.".to_string());
        }
        return Ok(());
    }

    #[allow(unreachable_code)]
    Err("Installazione automatica di Ollama non supportata su questo sistema.".to_string())
}

#[tauri::command]
async fn install_ollama(app: AppHandle) -> Result<(), String> {
    if OLLAMA_INSTALL_IN_PROGRESS.swap(true, Ordering::SeqCst) {
        return Err("Installazione Ollama già in corso.".to_string());
    }
    let result = install_ollama_platform(&app).await;
    OLLAMA_INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
    result
}

/// Stato condiviso dell'applicazione gestito da Tauri.
pub(crate) struct AppState {
    pub(crate) http_client: reqwest::Client,
    is_sharing: Arc<AtomicBool>,
    cancel_generation: Arc<AtomicBool>,
    pub(crate) cancel_model_install: Arc<AtomicBool>,
    worker_cancellations: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    node_id: Arc<Mutex<Option<String>>>,
    auth_token: Arc<Mutex<Option<String>>>,
    server_url: Arc<Mutex<String>>,
    /// Contatore incrementale usato per terminare in modo sicuro i vecchi task di heartbeat.
    sharing_task_id: Arc<AtomicU64>,
    pub(crate) agent: agent::AgentState,
}

/// Stato VRAM/CPU di un modello attualmente caricato in Ollama (/api/ps).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OllamaLoadedModelInfo {
    name: String,
    size_bytes: u64,
    vram_bytes: u64,
    vram_percent: u8,
    context_length: Option<u32>,
}

fn default_ollama_backend() -> String {
    "ollama".to_string()
}

/// Stato di raggiungibilita' del servizio locale Ollama / OpenAI-compatible (vLLM / SGLang).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OllamaStatus {
    running: bool,
    version: Option<String>,
    endpoint: String,
    error: Option<String>,
    loaded_models: Vec<OllamaLoadedModelInfo>,
    cpu_offload_active: bool,
    #[serde(default = "default_ollama_backend")]
    backend: String,
}

/// Metadati di un modello installato in Ollama.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OllamaModel {
    name: String,
    size: u64,
    modified_at: Option<String>,
    family: Option<String>,
    parameter_size: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaTagItem>,
}

#[derive(Debug, Deserialize)]
struct OllamaTagItem {
    name: String,
    size: Option<u64>,
    modified_at: Option<String>,
    details: Option<OllamaTagDetails>,
}

#[derive(Debug, Deserialize)]
struct OllamaTagDetails {
    family: Option<String>,
    parameter_size: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OllamaVersionResponse {
    version: String,
}

#[derive(Debug, Deserialize)]
struct OllamaGenerateChunk {
    response: Option<String>,
    thinking: Option<String>,
    done: Option<bool>,
    error: Option<String>,
    eval_count: Option<u64>,
}

/// Payload emesso verso il frontend per ogni token ricevuto in streaming da Ollama.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OllamaStreamPayload {
    token: String,
    done: bool,
    model: String,
}

/// Payload emesso verso il frontend durante l'esecuzione di un job worker remoto (isolato dalla chat locale).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerJobChunkPayload {
    job_id: String,
    token: String,
    done: bool,
    model: String,
}

/// Risultato completo restituito al termine di un job eseguito come worker remoto.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerJobResult {
    job_id: String,
    full_response: String,
    tokens_generated: u64,
    duration_ms: u64,
    model: String,
}

/// Payload emesso a completamento dello stream.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OllamaDonePayload {
    full_response: String,
    model: String,
}

/// Specifiche hardware anonime rilevate sulla macchina locale per il sistema di Tiering.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HardwareSpecs {
    cpu_model: String,
    cpu_cores: usize,
    ram_gb: f64,
    gpu_name: Option<String>,
    gpu_vram_gb: f64,
    #[serde(default = "default_one_usize")]
    gpu_count: usize,
    measured_cpu_gflops: f64,
    #[serde(default)]
    measured_ram_bw_gbs: f64,
    estimated_gpu_tflops: f64,
    estimated_total_tflops: f64,
    os: String,
    node_label: String,
}

/// Raccomandazione automatica del motore AI ottimale per l'hardware rilevato.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineRecommendation {
    model_id: String,
    display_name: String,
    rationale_it: String,
    rationale_en: String,
    estimated_size_gb: f64,
    estimated_size_label: String,
    tier_profile: String,
    is_pro_node: bool,
    is_apple_silicon: bool,
    hardware_summary: String,
    #[serde(default)]
    estimated_tok_per_sec: f64,
}

/// Avanzamento streaming durante il download del modello via Ollama `/api/pull`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EngineInstallProgress {
    pub(crate) model_id: String,
    pub(crate) status: String,
    pub(crate) completed_bytes: u64,
    pub(crate) total_bytes: u64,
    pub(crate) percent: f64,
    pub(crate) speed_mbps: f64,
    pub(crate) done: bool,
}

/// Risultato finale dell'installazione del motore AI consigliato.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EngineInstallResult {
    model_id: String,
    display_name: String,
    success: bool,
    message: String,
}

#[derive(Debug, Deserialize)]
struct OllamaPullChunk {
    status: Option<String>,
    completed: Option<u64>,
    total: Option<u64>,
    error: Option<String>,
}

/// Stato restituito dai comandi di avvio/arresto della Sharing Mode.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharingStatus {
    is_sharing: bool,
    node_id: Option<String>,
    tier: Option<String>,
    credits: f64,
    server_url: String,
    message: String,
    auth_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerRegisterResponse {
    node_id: String,
    tier: String,
    credits: f64,
    #[serde(default)]
    auth_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerHeartbeatResponse {
    node_id: String,
    tier: String,
    credits: f64,
    #[serde(default)]
    credits_time_for_compute: f64,
    #[serde(default)]
    credits_earned_from_compute: f64,
    #[serde(default)]
    credits_spent_on_compute: f64,
    earned_this_tick: f64,
    is_sharing: bool,
    online_nodes: u64,
    sharing_nodes: u64,
    #[serde(default)]
    live_cpu_cores: u64,
    #[serde(default)]
    live_ram_gb: f64,
    #[serde(default)]
    live_vram_gb: f64,
    #[serde(default)]
    live_measured_cpu_gflops: f64,
    #[serde(default)]
    live_estimated_tflops: f64,
    #[serde(default)]
    sharing_cpu_cores: u64,
    #[serde(default)]
    sharing_ram_gb: f64,
    #[serde(default)]
    sharing_vram_gb: f64,
    #[serde(default)]
    sharing_measured_cpu_gflops: f64,
    #[serde(default)]
    sharing_estimated_tflops: f64,
    last_heartbeat: u64,
}

/// Evento inviato al frontend ad ogni heartbeat riuscito verso il server di coordinamento.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatEventPayload {
    node_id: String,
    tier: String,
    credits: f64,
    credits_time_for_compute: f64,
    credits_earned_from_compute: f64,
    credits_spent_on_compute: f64,
    earned_this_tick: f64,
    is_sharing: bool,
    online_nodes: u64,
    sharing_nodes: u64,
    live_cpu_cores: u64,
    live_ram_gb: f64,
    live_vram_gb: f64,
    live_measured_cpu_gflops: f64,
    live_estimated_tflops: f64,
    sharing_cpu_cores: u64,
    sharing_ram_gb: f64,
    sharing_vram_gb: f64,
    sharing_measured_cpu_gflops: f64,
    sharing_estimated_tflops: f64,
    last_heartbeat: u64,
}

/// Normalizza gli URL rimuovendo eventuali slash finali.
fn normalize_base_url(input: Option<String>, fallback: &str) -> String {
    let raw = input.unwrap_or_else(|| fallback.to_string());
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Converte una stringa tipo "16 GB" o "8192 MB" in gigabyte.
fn parse_vram_string_to_gb(raw: &str) -> f64 {
    let lower = raw.to_lowercase();
    let numeric_part: String = lower
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let value: f64 = numeric_part.parse().unwrap_or(0.0);

    if lower.contains("tb") {
        value * 1024.0
    } else if lower.contains("mb") || lower.contains("mib") {
        value / 1024.0
    } else {
        value
    }
}

fn system_ram_gb() -> f64 {
    let mut sys = System::new();
    sys.refresh_memory();
    ((sys.total_memory() as f64) / 1024.0_f64.powi(3) * 100.0).round() / 100.0
}

fn recommended_ollama_keep_alive(_ram_gb: f64) -> serde_json::Value {
    // Scarica subito il modello dalla RAM/VRAM appena termina ogni risposta,
    // ricaricando quello più adatto all'occorrenza.
    serde_json::json!(0)
}

fn spawn_ollama_unload(client: reqwest::Client, endpoint: String, model: String) {
    tokio::spawn(async move {
        let unload_url = format!("{}/api/generate", endpoint);
        let _ = client
            .post(&unload_url)
            .json(&serde_json::json!({
                "model": model,
                "keep_alive": 0,
                "stream": false
            }))
            .timeout(Duration::from_secs(3))
            .send()
            .await;
    });
}

fn estimate_model_layer_footprint(model_name: &str) -> (u32, f64) {
    let lower = model_name.to_ascii_lowercase();
    let is_q2 = lower.contains("q2_");
    let is_q3 = lower.contains("q3_");
    let is_q5 = lower.contains("q5_");
    let is_q6 = lower.contains("q6_");
    let is_q8 = lower.contains("q8_");

    let quant_mult = if is_q2 {
        0.60
    } else if is_q3 {
        0.76
    } else if is_q5 {
        1.22
    } else if is_q6 {
        1.42
    } else if is_q8 {
        1.78
    } else {
        1.0
    };

    let (layers, base_layer_gb) =
        if lower.contains(":1b") || lower.contains("1.5b") || lower.contains(":2b") {
            (24_u32, 0.06_f64)
        } else if lower.contains(":3b") || lower.contains(":4b") || lower.contains("3b") {
            (32_u32, 0.085_f64)
        } else if lower.contains("12b") || lower.contains("14b") || lower.contains("16b") {
            (42_u32, 0.21_f64)
        } else if lower.contains("32b") || lower.contains("34b") || lower.contains("70b") {
            (64_u32, 0.30_f64)
        } else {
            // Default 7B/8B coding models (qwen2.5-coder:7b, codellama:7b, ecc.)
            (32_u32, 0.145_f64)
        };

    (layers, base_layer_gb * quant_mult)
}

/// Calcola dinamicamente quanti layer caricare in GPU:
/// `num_gpu = (VRAM_libera_GB - 1.0_GB_sicurezza) / dimensione_layer_GB`
#[allow(dead_code)]
fn compute_optimal_num_gpu(
    free_vram_gb: f64,
    model_name: &str,
    gpu_name: Option<&str>,
) -> Option<u32> {
    compute_optimal_num_gpu_for_ctx(free_vram_gb, model_name, gpu_name, 4096)
}

fn compute_optimal_num_gpu_for_ctx(
    free_vram_gb: f64,
    model_name: &str,
    gpu_name: Option<&str>,
    num_ctx: u32,
) -> Option<u32> {
    if gpu_name.is_none() || !free_vram_gb.is_finite() || free_vram_gb <= 0.0 {
        return None;
    }
    let (total_layers, layer_gb) = estimate_model_layer_footprint(model_name);
    if layer_gb <= 0.0 {
        return None;
    }
    let reserve_gb = if num_ctx >= 12288 {
        2.25
    } else if num_ctx >= 6144 {
        1.75
    } else {
        1.0
    };
    let usable_gb = (free_vram_gb - reserve_gb).max(0.0);
    let computed = (usable_gb / layer_gb).floor() as u32;
    Some(computed.min(total_layers))
}

/// Rileva la VRAM effettivamente libera in tempo reale (nvidia-smi `memory.free` su GPU NVIDIA,
/// altrimenti memoria unificata disponibile / VRAM rilevata).
fn detect_live_free_vram_gb(ram_gb: f64) -> (Option<String>, f64) {
    if let Ok(output) = silent_command("nvidia-smi")
        .args([
            "--query-gpu=name,memory.free",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if let Some((gpu_name, free_gb, _)) = parse_nvidia_smi_csv(&stdout) {
                if free_gb > 0.0 {
                    return (Some(gpu_name), free_gb);
                }
            }
        }
    }

    let (gpu_name, total_vram_gb, _) = detect_gpu(ram_gb);
    if gpu_name
        .as_deref()
        .map(|n| n.to_ascii_lowercase().contains("apple"))
        .unwrap_or(false)
    {
        let mut sys = System::new();
        sys.refresh_memory();
        let avail_gb = (sys.available_memory() as f64) / 1024.0_f64.powi(3);
        let unified_free = (avail_gb * 0.75).min(total_vram_gb);
        return (gpu_name, (unified_free * 100.0).round() / 100.0);
    }

    (gpu_name, total_vram_gb)
}

fn build_ollama_generate_body_with_opts(
    target_model: &str,
    prompt: &str,
    system_prompt: &str,
    temperature: f64,
    max_tokens: u32,
    num_ctx: u32,
    images: Option<&[String]>,
    include_num_gpu: bool,
    disable_thinking: bool,
    keep_alive: serde_json::Value,
    repeat_penalty_override: Option<f64>,
    repeat_last_n_override: Option<u32>,
) -> serde_json::Value {
    let ram_gb = system_ram_gb();
    let num_gpu = if include_num_gpu {
        let (gpu_name, free_vram_gb) = detect_live_free_vram_gb(ram_gb);
        compute_optimal_num_gpu_for_ctx(free_vram_gb, target_model, gpu_name.as_deref(), num_ctx)
    } else {
        None
    };

    let repeat_penalty = repeat_penalty_override
        .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 1.5)
        .unwrap_or_else(|| {
            if temperature <= 0.15 {
                1.07
            } else if temperature >= 0.45 {
                1.15
            } else {
                1.10
            }
        });
    let repeat_last_n = repeat_last_n_override
        .map(|v| v.clamp(32, 512))
        .unwrap_or_else(|| if temperature >= 0.45 { 256 } else { 128 });
    let mut options = serde_json::json!({
        "temperature": temperature,
        "top_p": 0.9,
        "repeat_penalty": repeat_penalty,
        "repeat_last_n": repeat_last_n,
        "num_ctx": num_ctx,
        "num_predict": max_tokens
    });

    if let (Some(layers), Some(obj)) = (num_gpu, options.as_object_mut()) {
        obj.insert("num_gpu".to_string(), serde_json::json!(layers));
    }

    let mut body = serde_json::json!({
        "model": target_model,
        "prompt": prompt,
        "system": system_prompt,
        "stream": true,
        "keep_alive": keep_alive,
        "options": options
    });
    if disable_thinking {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("think".to_string(), serde_json::json!(false));
        }
    }

    if let (Some(imgs), Some(body_obj)) = (images, body.as_object_mut()) {
        if !imgs.is_empty() {
            body_obj.insert("images".to_string(), serde_json::json!(imgs));
        }
    }

    body
}

fn apply_structured_format(
    body: &mut serde_json::Value,
    backend: &str,
    json_schema: Option<&serde_json::Value>,
) {
    let Some(schema) = json_schema else {
        return;
    };
    let Some(obj) = body.as_object_mut() else {
        return;
    };
    if backend == "openai" {
        obj.insert(
            "response_format".to_string(),
            serde_json::json!({
                "type": "json_schema",
                "json_schema": {
                    "name": "syndicate_structured",
                    "strict": true,
                    "schema": schema
                }
            }),
        );
    } else {
        obj.insert("format".to_string(), schema.clone());
    }
}

fn build_relaxed_structured_body(body: &serde_json::Value, backend: &str) -> serde_json::Value {
    let mut next = body.clone();
    if let Some(obj) = next.as_object_mut() {
        if backend == "openai" {
            obj.remove("response_format");
        } else {
            obj.insert("format".to_string(), serde_json::json!("json"));
        }
    }
    next
}

fn normalize_pull_model_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("huggingface://") {
        let rest = trimmed["huggingface://".len()..].trim_start_matches('/');
        return format!("hf.co/{}", rest);
    }
    if lower.starts_with("https://huggingface.co/") {
        let rest = trimmed["https://huggingface.co/".len()..].trim_matches('/');
        return format!("hf.co/{}", rest);
    }
    if lower.starts_with("http://huggingface.co/") {
        let rest = trimmed["http://huggingface.co/".len()..].trim_matches('/');
        return format!("hf.co/{}", rest);
    }
    trimmed.to_string()
}

fn build_ollama_generate_body(
    target_model: &str,
    prompt: &str,
    system_prompt: &str,
    temperature: f64,
    max_tokens: u32,
    num_ctx: u32,
    images: Option<&[String]>,
) -> serde_json::Value {
    // Lascia allo scheduler nativo di Ollama la gestione di num_gpu/VRAM:
    // forzare num_gpu da `nvidia-smi memory.free` mentre il modello e' gia' in VRAM
    // causa falsi cali di memoria libera e reload/OOM tra richieste consecutive (Fase 1 -> Fase 2).
    build_ollama_generate_body_with_opts(
        target_model,
        prompt,
        system_prompt,
        temperature,
        max_tokens,
        num_ctx,
        images,
        false,
        true,
        serde_json::json!("10m"),
        None,
        None,
    )
}

fn build_ollama_worker_generate_body(
    target_model: &str,
    prompt: &str,
    system_prompt: &str,
    temperature: f64,
    max_tokens: u32,
    num_ctx: u32,
    images: Option<&[String]>,
) -> serde_json::Value {
    build_ollama_generate_body_with_opts(
        target_model,
        prompt,
        system_prompt,
        temperature,
        max_tokens,
        num_ctx,
        images,
        false,
        true,
        recommended_ollama_keep_alive(system_ram_gb()),
        None,
        None,
    )
}

/// Ritorna true solo se il testo contiene codice o testo utile fuori da semplici recinzioni ``` vuote.
fn has_visible_content(text: &str) -> bool {
    text.lines().any(|line| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return false;
        }
        if let Some(after_fence) = trimmed.strip_prefix("```") {
            let tag = after_fence.trim();
            if tag.is_empty()
                || tag
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+'))
            {
                return false;
            }
        }
        true
    })
}

/// Se un modello reasoning produce solo campo `thinking` lasciando `response` vuoto,
/// recupera eventuali blocchi markdown ```...``` non vuoti emessi durante il ragionamento.
fn recover_code_from_thinking(full_response: &str, thinking_buffer: &str) -> String {
    if has_visible_content(full_response) {
        return full_response.to_string();
    }
    let trimmed_thinking = thinking_buffer.trim();
    if trimmed_thinking.is_empty() {
        return String::new();
    }
    let mut blocks = Vec::new();
    let mut rest = trimmed_thinking;
    while let Some(start) = rest.find("```") {
        let after_open = &rest[start + 3..];
        if let Some(end_rel) = after_open.find("```") {
            let block_end = start + 3 + end_rel + 3;
            let candidate = rest[start..block_end].trim();
            if has_visible_content(candidate) {
                blocks.push(candidate.to_string());
            }
            rest = &rest[block_end..];
        } else {
            break;
        }
    }
    blocks.join("\n\n")
}

fn default_one_usize() -> usize {
    1
}

/// Risultato del parsing multi-GPU da CSV `nvidia-smi`: `(nomeFormattato, vramTotaleGb, numeroGpu)`.
fn parse_nvidia_smi_csv(stdout: &str) -> Option<(String, f64, usize)> {
    let mut rows: Vec<(String, f64)> = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split(',').collect();
        if parts.len() < 2 {
            continue;
        }
        let name = parts[0].trim().to_string();
        let mem_mb = parts[1].trim().parse::<f64>().ok().unwrap_or(0.0);
        if !name.is_empty() && mem_mb.is_finite() && mem_mb > 0.0 {
            rows.push((name, mem_mb));
        }
    }
    if rows.is_empty() {
        return None;
    }
    let count = rows.len();
    let total_mb: f64 = rows.iter().map(|(_, m)| *m).sum();
    let total_gb = (total_mb / 1024.0 * 100.0).round() / 100.0;
    let first_name = &rows[0].0;
    let display_name = if count == 1 {
        first_name.clone()
    } else if rows.iter().all(|(n, _)| n == first_name) {
        format!("{}× {}", count, first_name)
    } else {
        format!("{} + {} GPU", first_name, count - 1)
    };
    Some((display_name, total_gb, count))
}

/// Estrae delta testuale / segnale `[DONE]` / errore da una riga SSE OpenAI `/v1/chat/completions`.
fn extract_openai_sse_delta(raw_line: &str) -> Result<Option<(String, bool)>, String> {
    let trimmed = raw_line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return Ok(None);
    }
    let payload = if let Some(rest) = trimmed.strip_prefix("data:") {
        rest.trim()
    } else {
        trimmed
    };
    if payload == "[DONE]" {
        return Ok(Some((String::new(), true)));
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(payload) else {
        return Ok(None);
    };
    if let Some(err_msg) = val
        .get("error")
        .and_then(|e| e.get("message").or(Some(e)))
        .and_then(|v| v.as_str())
    {
        return Err(err_msg.to_string());
    }
    let choice = val
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first());
    let token = choice
        .and_then(|c| {
            c.get("delta")
                .and_then(|d| d.get("content"))
                .or_else(|| c.get("message").and_then(|m| m.get("content")))
        })
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let finished = choice
        .and_then(|c| c.get("finish_reason"))
        .map(|f| !f.is_null())
        .unwrap_or(false);
    if token.is_empty() && !finished {
        return Ok(None);
    }
    Ok(Some((token, finished)))
}

fn apply_optional_bearer(
    req: reqwest::RequestBuilder,
    api_key: Option<&str>,
) -> reqwest::RequestBuilder {
    match api_key.map(|k| k.trim()).filter(|k| !k.is_empty()) {
        Some(key) => req.bearer_auth(key),
        None => req,
    }
}

#[derive(Debug, Deserialize)]
struct OpenAiModelItem {
    id: String,
    #[serde(default)]
    owned_by: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAiModelsResponse {
    #[serde(default)]
    data: Vec<OpenAiModelItem>,
}

async fn detect_engine_backend(
    client: &reqwest::Client,
    endpoint: &str,
    api_key: Option<&str>,
) -> &'static str {
    let tags_url = format!("{}/api/tags", endpoint);
    if let Ok(resp) = client
        .get(&tags_url)
        .timeout(Duration::from_secs(2))
        .send()
        .await
    {
        if resp.status().is_success() {
            return "ollama";
        }
    }
    let v1_url = format!("{}/v1/models", endpoint);
    let req = apply_optional_bearer(client.get(&v1_url).timeout(Duration::from_secs(2)), api_key);
    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            return "openai";
        }
    }
    "ollama"
}

fn build_openai_chat_body(
    target_model: &str,
    prompt: &str,
    system_prompt: &str,
    temperature: f64,
    max_tokens: u32,
    images: Option<&[String]>,
) -> serde_json::Value {
    let user_content = match images {
        Some(imgs) if !imgs.is_empty() => {
            let mut parts = vec![serde_json::json!({ "type": "text", "text": prompt })];
            for b64 in imgs {
                parts.push(serde_json::json!({
                    "type": "image_url",
                    "image_url": { "url": format!("data:image/png;base64,{}", b64) }
                }));
            }
            serde_json::Value::Array(parts)
        }
        _ => serde_json::Value::String(prompt.to_string()),
    };

    serde_json::json!({
        "model": target_model,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_content }
        ],
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": true
    })
}

/// Rileva GPU e VRAM dedicata in modo best-effort sulle principali piattaforme, sommando multi-GPU.
fn detect_gpu(total_ram_gb: f64) -> (Option<String>, f64, usize) {
    // 1. Tentativo tramite nvidia-smi su tutte le GPU NVIDIA visibili (Linux / Windows)
    if let Ok(output) = silent_command("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if let Some((gpu_name, vram_gb, gpu_count)) = parse_nvidia_smi_csv(&stdout) {
                return (Some(gpu_name), vram_gb, gpu_count);
            }
        }
    }

    // 2. Su macOS legge SPDisplaysDataType tramite system_profiler
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("system_profiler")
            .args(["SPDisplaysDataType", "-json"])
            .output()
        {
            if output.status.success() {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    if let Some(displays) = json.get("SPDisplaysDataType").and_then(|v| v.as_array())
                    {
                        if let Some(primary) = displays.first() {
                            let model = primary
                                .get("sppci_model")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());

                            let vram_str = primary
                                .get("spdisplays_vram")
                                .or_else(|| primary.get("spdisplays_vram_shared"))
                                .and_then(|v| v.as_str());

                            let mut vram_gb = vram_str.map(parse_vram_string_to_gb).unwrap_or(0.0);

                            // Su Apple Silicon la memoria e' unificata: stimiamo ~75% utilizzabile come VRAM se non dichiarata
                            if vram_gb == 0.0 {
                                if let Some(ref name) = model {
                                    if name.to_lowercase().contains("apple") {
                                        vram_gb = (total_ram_gb * 0.75 * 10.0).round() / 10.0;
                                    }
                                }
                            }

                            if model.is_some() {
                                return (model, vram_gb, 1);
                            }
                        }
                    }
                }
            }
        }
    }

    (None, 0.0, 1)
}

/// Esegue un mini-benchmark FP32 multithread reale (~120ms, salvato in cache) per misurare i GFLOPS della CPU.
fn run_cpu_gflops_benchmark(cores: usize) -> f64 {
    *CACHED_CPU_GFLOPS.get_or_init(|| {
        let threads = cores.clamp(1, 16);
        let duration = Duration::from_millis(120);
        let start = Instant::now();
        let total_flops = AtomicU64::new(0);

        std::thread::scope(|scope| {
            for t in 0..threads {
                let flops_ref = &total_flops;
                scope.spawn(move || {
                    let mut a0 = 1.0001_f32 + (t as f32) * 0.001;
                    let mut a1 = 1.0002_f32;
                    let mut a2 = 1.0003_f32;
                    let mut a3 = 1.0004_f32;
                    let mut a4 = 1.0005_f32;
                    let mut a5 = 1.0006_f32;
                    let mut a6 = 1.0007_f32;
                    let mut a7 = 1.0008_f32;
                    let k = black_box(1.0000001_f32);
                    let c = black_box(0.0000001_f32);
                    let thread_start = Instant::now();
                    let mut local_flops: u64 = 0;

                    while thread_start.elapsed() < duration {
                        for _ in 0..1024 {
                            a0 = a0.mul_add(k, c);
                            a1 = a1.mul_add(k, c);
                            a2 = a2.mul_add(k, c);
                            a3 = a3.mul_add(k, c);
                            a4 = a4.mul_add(k, c);
                            a5 = a5.mul_add(k, c);
                            a6 = a6.mul_add(k, c);
                            a7 = a7.mul_add(k, c);
                        }
                        // 8 operazioni mul_add * 2 FLOP ciascuna * 1024 iterazioni = 16384 FLOP
                        local_flops += 16_384;
                    }

                    black_box(a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7);
                    flops_ref.fetch_add(local_flops, Ordering::Relaxed);
                });
            }
        });

        let elapsed = start.elapsed().as_secs_f64().max(0.001);
        let raw_gflops = (total_flops.load(Ordering::Relaxed) as f64) / elapsed / 1e9;
        // Compensa l'assenza di vettorizzazione SIMD nelle build dev non ottimizzate
        let calibrated = if cfg!(debug_assertions) {
            (raw_gflops * 12.0).min((threads as f64) * 25.0)
        } else {
            raw_gflops
        };
        (calibrated * 10.0).round() / 10.0
    })
}

/// Misura la banda sequenziale di lettura RAM (GB/s) stile `colibri/model_fit.py` (cache-busting 8 MB per thread).
fn run_ram_bandwidth_benchmark(cores: usize) -> f64 {
    *CACHED_RAM_BW_GBS.get_or_init(|| {
        let threads = cores.clamp(1, 4);
        let words_per_thread: usize = 1024 * 1024; // 8 MiB per thread (supera L2/L3 aggregata)
        let buffers: Vec<Vec<u64>> = (0..threads)
            .map(|t| {
                (0..words_per_thread)
                    .map(|i| ((i as u64).wrapping_add(t as u64)).wrapping_mul(0x9E37_79B9_7F4A_7C15))
                    .collect()
            })
            .collect();

        let duration = Duration::from_millis(100);
        let total_bytes = AtomicU64::new(0);
        let start = Instant::now();

        std::thread::scope(|scope| {
            for buf in &buffers {
                let bytes_ref = &total_bytes;
                scope.spawn(move || {
                    let thread_start = Instant::now();
                    let mut local_bytes: u64 = 0;
                    let mut acc: u64 = 0;
                    while thread_start.elapsed() < duration {
                        for chunk in buf.chunks_exact(8) {
                            acc = acc
                                .wrapping_add(chunk[0])
                                .wrapping_add(chunk[2])
                                .wrapping_add(chunk[4])
                                .wrapping_add(chunk[6]);
                        }
                        local_bytes += (buf.len() * std::mem::size_of::<u64>()) as u64;
                    }
                    black_box(acc);
                    bytes_ref.fetch_add(local_bytes, Ordering::Relaxed);
                });
            }
        });

        let elapsed = start.elapsed().as_secs_f64().max(0.001);
        let raw_gbs = (total_bytes.load(Ordering::Relaxed) as f64) / elapsed / 1e9;
        let clamped = raw_gbs.clamp(8.0, 600.0);
        (clamped * 10.0).round() / 10.0
    })
}

fn estimate_gpu_bandwidth_gbs(gpu_name: Option<&str>) -> f64 {
    let name = gpu_name.unwrap_or("").to_lowercase();
    if name.contains("5090") || name.contains("h200") {
        1790.0
    } else if name.contains("4090") || name.contains("h100") {
        1008.0
    } else if name.contains("3090") || name.contains("a100") {
        936.0
    } else if name.contains("4080") || name.contains("3080") {
        730.0
    } else if name.contains("4070") || name.contains("7900") {
        504.0
    } else if name.contains("3060") || name.contains("4060") || name.contains("7600") {
        320.0
    } else {
        260.0
    }
}

/// Stima fisica dei tok/s in decode: banda memoria effettiva divisa per i byte attivi per token (densi vs MoE).
fn estimate_decode_tok_per_sec(
    specs: &HardwareSpecs,
    model_size_gb: f64,
    is_moe: bool,
    is_apple_silicon: bool,
) -> f64 {
    let active_gb = if is_moe {
        (model_size_gb * 0.16).max(2.2)
    } else {
        model_size_gb.max(0.5)
    };
    let ram_bw = if specs.measured_ram_bw_gbs > 0.0 {
        specs.measured_ram_bw_gbs
    } else {
        30.0
    };
    let effective_bw = if is_apple_silicon {
        ram_bw.max(80.0) * 0.72
    } else if specs.gpu_vram_gb >= model_size_gb && specs.gpu_vram_gb > 0.0 {
        estimate_gpu_bandwidth_gbs(specs.gpu_name.as_deref()) * 0.72
    } else {
        ram_bw * 0.78
    };
    let tok_s = (effective_bw / active_gb).clamp(0.5, 220.0);
    (tok_s * 10.0).round() / 10.0
}

/// Stima i TFLOPS FP32 della GPU calibrati in base alla classe hardware (integrata vs dedicata vs Apple Silicon).
fn estimate_gpu_tflops(gpu_name: Option<&str>, gpu_vram_gb: f64) -> f64 {
    if gpu_vram_gb <= 0.0 {
        return 0.0;
    }

    let name = gpu_name.unwrap_or("").to_lowercase();
    let tflops_per_gb = if name.contains("rtx 5090")
        || name.contains("rtx 4090")
        || name.contains("h100")
        || name.contains("h200")
    {
        2.8
    } else if name.contains("rtx 4080")
        || name.contains("rtx 4070")
        || name.contains("rtx 3090")
        || name.contains("rtx 3080")
        || name.contains("a100")
        || name.contains("a6000")
    {
        1.6
    } else if name.contains("rtx")
        || name.contains("quadro")
        || name.contains("tesla")
        || name.contains("nvidia")
        || name.contains("rx 9")
        || name.contains("rx 7")
        || name.contains("rx 6")
    {
        1.0
    } else if name.contains("gtx")
        || name.contains("radeon pro")
        || name.contains("rx 5")
        || name.contains("rx 4")
    {
        0.55
    } else if name.contains("apple") && (name.contains("max") || name.contains("ultra")) {
        0.45
    } else if name.contains("apple") {
        0.32
    } else if name.contains("intel") && name.contains("arc") {
        0.85
    } else if name.contains("intel") && name.contains("iris") {
        0.45
    } else if name.contains("uhd")
        || name.contains("hd graphics")
        || name.contains("vega")
        || name.contains("integrated")
    {
        0.25
    } else {
        0.40
    };

    ((gpu_vram_gb * tflops_per_gb) * 100.0).round() / 100.0
}

/// Raccoglie le specifiche hardware locali usando `sysinfo`, il benchmark CPU reale e il detector GPU calibrato.
fn collect_hardware_specs() -> HardwareSpecs {
    let mut sys = System::new_all();
    sys.refresh_all();

    let total_ram_bytes = sys.total_memory();
    let ram_gb = ((total_ram_bytes as f64) / 1024.0_f64.powi(3) * 100.0).round() / 100.0;

    let cpu_cores = sys.cpus().len().max(1);
    let cpu_model = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "CPU Sconosciuta".to_string());

    let os_name = System::name().unwrap_or_else(|| std::env::consts::OS.to_string());
    let os_version = System::os_version().unwrap_or_default();
    let os = if os_version.is_empty() {
        os_name
    } else {
        format!("{} {}", os_name, os_version)
    };

    // Etichetta anonima: non legge mai l'hostname OS per proteggere i dati personali
    let node_label = "SYND-Node".to_string();
    let (gpu_name, gpu_vram_gb, gpu_count) = detect_gpu(ram_gb);
    let measured_cpu_gflops = run_cpu_gflops_benchmark(cpu_cores);
    let measured_ram_bw_gbs = run_ram_bandwidth_benchmark(cpu_cores);
    // `estimate_gpu_tflops` usa gia' `gpu_vram_gb` totale aggregata -> scala linearmente senza moltiplicare due volte
    let estimated_gpu_tflops = estimate_gpu_tflops(gpu_name.as_deref(), gpu_vram_gb);
    let estimated_total_tflops =
        (((measured_cpu_gflops / 1000.0) + estimated_gpu_tflops) * 100.0).round() / 100.0;

    HardwareSpecs {
        cpu_model,
        cpu_cores,
        ram_gb,
        gpu_name,
        gpu_vram_gb,
        gpu_count,
        measured_cpu_gflops,
        measured_ram_bw_gbs,
        estimated_gpu_tflops,
        estimated_total_tflops,
        os,
        node_label,
    }
}

#[derive(Debug, Deserialize)]
struct OllamaPsModelItem {
    name: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    size_vram: u64,
    context_length: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct OllamaPsResponse {
    #[serde(default)]
    models: Vec<OllamaPsModelItem>,
}

async fn fetch_ollama_ps_info(
    client: &reqwest::Client,
    endpoint: &str,
) -> (Vec<OllamaLoadedModelInfo>, bool) {
    let ps_url = format!("{}/api/ps", endpoint);
    let Ok(resp) = client
        .get(&ps_url)
        .timeout(Duration::from_millis(1500))
        .send()
        .await
    else {
        return (Vec::new(), false);
    };
    if !resp.status().is_success() {
        return (Vec::new(), false);
    }
    let Ok(parsed) = resp.json::<OllamaPsResponse>().await else {
        return (Vec::new(), false);
    };
    let loaded: Vec<OllamaLoadedModelInfo> = parsed
        .models
        .into_iter()
        .map(|m| {
            let vram_pct = if m.size > 0 {
                ((m.size_vram.min(m.size) as f64 / m.size as f64) * 100.0).round() as u8
            } else {
                0
            };
            OllamaLoadedModelInfo {
                name: m.name,
                size_bytes: m.size,
                vram_bytes: m.size_vram,
                vram_percent: vram_pct,
                context_length: m.context_length,
            }
        })
        .collect();
    let cpu_offload = loaded.iter().any(|m| m.size_bytes > 0 && m.vram_percent < 90);
    (loaded, cpu_offload)
}

/// Verifica se l'engine locale (Ollama o server OpenAI-compatible vLLM/SGLang) risponde.
#[tauri::command]
async fn check_ollama_status(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<OllamaStatus, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let version_url = format!("{}/api/version", endpoint);

    if let Ok(resp) = state
        .http_client
        .get(&version_url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        if resp.status().is_success() {
            let parsed = resp.json::<OllamaVersionResponse>().await.ok();
            let (loaded_models, cpu_offload_active) =
                fetch_ollama_ps_info(&state.http_client, &endpoint).await;
            return Ok(OllamaStatus {
                running: true,
                version: parsed.map(|v| v.version),
                endpoint,
                error: None,
                loaded_models,
                cpu_offload_active,
                backend: "ollama".to_string(),
            });
        }
    }

    let tags_url = format!("{}/api/tags", endpoint);
    if let Ok(tags_resp) = state
        .http_client
        .get(&tags_url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        if tags_resp.status().is_success() {
            let (loaded_models, cpu_offload_active) =
                fetch_ollama_ps_info(&state.http_client, &endpoint).await;
            return Ok(OllamaStatus {
                running: true,
                version: None,
                endpoint,
                error: None,
                loaded_models,
                cpu_offload_active,
                backend: "ollama".to_string(),
            });
        }
    }

    // Fallback OpenAI-compatible (/v1/models) per vLLM / SGLang / LM Studio
    let v1_url = format!("{}/v1/models", endpoint);
    let v1_req = apply_optional_bearer(
        state.http_client.get(&v1_url).timeout(Duration::from_secs(3)),
        engine_api_key.as_deref(),
    );
    if let Ok(v1_resp) = v1_req.send().await {
        if v1_resp.status().is_success() {
            return Ok(OllamaStatus {
                running: true,
                version: Some("vLLM / OpenAI".to_string()),
                endpoint,
                error: None,
                loaded_models: Vec::new(),
                cpu_offload_active: false,
                backend: "openai".to_string(),
            });
        }
    }

    Ok(OllamaStatus {
        running: false,
        version: None,
        endpoint,
        error: Some(
            "Nessun motore locale (Ollama o vLLM / OpenAI) raggiungibile all'endpoint configurato."
                .to_string(),
        ),
        loaded_models: Vec::new(),
        cpu_offload_active: false,
        backend: "ollama".to_string(),
    })
}

fn is_local_engine_endpoint(endpoint: &str) -> bool {
    let lower = endpoint.trim().to_ascii_lowercase();
    lower.starts_with("http://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("https://localhost")
        || lower.starts_with("https://127.0.0.1")
}

fn spawn_local_ollama_serve() -> bool {
    for bin in ollama_binary_candidates() {
        if let Ok(_child) = silent_command(&bin)
            .arg("serve")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            return true;
        }
    }
    false
}

fn ollama_binary_candidates() -> Vec<String> {
    let mut candidates: Vec<String> = vec!["ollama".to_string()];
    #[cfg(target_os = "macos")]
    {
        candidates.push("/usr/local/bin/ollama".to_string());
        candidates.push("/opt/homebrew/bin/ollama".to_string());
        candidates.push("/Applications/Ollama.app/Contents/Resources/ollama".to_string());
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(format!(
                "{}/Applications/Ollama.app/Contents/Resources/ollama",
                home
            ));
        }
    }
    #[cfg(target_os = "linux")]
    {
        candidates.push("/usr/local/bin/ollama".to_string());
        candidates.push("/usr/bin/ollama".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            candidates.push(format!("{}\\Programs\\Ollama\\ollama.exe", local_app_data));
        }
    }
    candidates
}

/// Avvia automaticamente `ollama serve` in background se l'endpoint e' locale e non risponde,
/// attendendo fino a ~8 secondi che il demone diventi operativo (workerReady=true).
#[tauri::command]
async fn ensure_ollama_running(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<OllamaStatus, String> {
    let initial = check_ollama_status(state.clone(), ollama_url.clone(), engine_api_key.clone()).await?;
    if initial.running || !is_local_engine_endpoint(&initial.endpoint) {
        return Ok(initial);
    }

    if !spawn_local_ollama_serve() {
        return Ok(initial);
    }

    for _ in 0..16 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if let Ok(status) =
            check_ollama_status(state.clone(), ollama_url.clone(), engine_api_key.clone()).await
        {
            if status.running {
                return Ok(status);
            }
        }
    }

    check_ollama_status(state, ollama_url, engine_api_key).await
}

/// Elenca i modelli disponibili su Ollama (/api/tags) oppure su backend OpenAI (/v1/models).
#[tauri::command]
async fn list_models(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<Vec<OllamaModel>, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let backend = detect_engine_backend(&state.http_client, &endpoint, engine_api_key.as_deref()).await;

    if backend == "openai" {
        let v1_url = format!("{}/v1/models", endpoint);
        let resp = apply_optional_bearer(
            state.http_client.get(&v1_url).timeout(Duration::from_secs(5)),
            engine_api_key.as_deref(),
        )
        .send()
        .await
        .map_err(|_| format!("Impossibile contattare l'endpoint OpenAI/vLLM ({}).", endpoint))?;
        if !resp.status().is_success() {
            return Err(format!("Errore recupero modelli OpenAI/vLLM (HTTP {}).", resp.status()));
        }
        let parsed = resp
            .json::<OpenAiModelsResponse>()
            .await
            .map_err(|e| format!("Risposta /v1/models non valida: {}", e))?;
        return Ok(parsed
            .data
            .into_iter()
            .map(|m| OllamaModel {
                name: m.id,
                size: 0,
                modified_at: None,
                family: m.owned_by,
                parameter_size: None,
            })
            .collect());
    }

    let url = format!("{}/api/tags", endpoint);
    let resp = state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|_| {
            format!("Impossibile contattare Ollama su {}. Avvia Ollama o configura vLLM e riprova.", endpoint)
        })?;

    if !resp.status().is_success() {
        return Err(format!(
            "Errore durante il recupero dei modelli Ollama (HTTP {}).",
            resp.status()
        ));
    }

    let parsed = resp
        .json::<OllamaTagsResponse>()
        .await
        .map_err(|e| format!("Risposta modelli Ollama non valida: {}", e))?;

    Ok(parsed
        .models
        .into_iter()
        .map(|m| OllamaModel {
            name: m.name,
            size: m.size.unwrap_or(0),
            modified_at: m.modified_at,
            family: m.details.as_ref().and_then(|d| d.family.clone()),
            parameter_size: m.details.as_ref().and_then(|d| d.parameter_size.clone()),
        })
        .collect())
}

/// Rileva in tempo reale durante lo streaming (stile Carillon `LoopWatch`) se la coda del testo
/// ripete consecutivamente lo stesso blocco fino a `max_pat` byte, filtrando i separatori banali
/// e restituendo un indice di taglio sicuro al confine UTF-8 (mantenendo 1 copia pulita).
fn find_repeated_tail_loop(
    text: &str,
    min_pat: usize,
    max_pat: usize,
    copies_for_small: usize,
    large_pat_threshold: usize,
    min_total_bytes: usize,
) -> Option<usize> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    if len < min_total_bytes || len < min_pat * 3 || min_pat < 4 {
        return None;
    }

    let tail4 = &bytes[len - 4..len];
    let max_candidate = (len / 3).min(max_pat);

    for pat_len in min_pat..=max_candidate {
        let copies_needed = if pat_len >= large_pat_threshold {
            3
        } else {
            copies_for_small.max(3)
        };
        let total_span = pat_len.saturating_mul(copies_needed);
        if total_span > len || total_span < min_total_bytes {
            continue;
        }

        // Prefiltro O(1) sugli ultimi 4 byte del penultimo blocco per scartare >99.9% dei candidati
        if &bytes[len - pat_len - 4..len - pat_len] != tail4 {
            continue;
        }

        let tail_block = &bytes[len - pat_len..len];
        let mut all_equal = true;
        for copy_idx in 1..copies_needed {
            let end = len - copy_idx * pat_len;
            let start = end - pat_len;
            if &bytes[start..end] != tail_block {
                all_equal = false;
                break;
            }
        }
        if !all_equal {
            continue;
        }

        // Evita falsi positivi su separatori o spazi ripetuti (es. "=====", "-----", spazi multipli)
        let meaningful_bytes = tail_block
            .iter()
            .filter(|b| b.is_ascii_alphanumeric() || **b >= 0x80)
            .count();
        if meaningful_bytes < 8 {
            continue;
        }

        // Taglia tutte le copie ridondanti lasciando la prima occorrenza sul confine UTF-8 valido
        let mut cut = len - (copies_needed - 1) * pat_len;
        while cut > 0 && !text.is_char_boundary(cut) {
            cut -= 1;
        }
        return Some(cut);
    }

    None
}

/// Loop Brake sull'output principale:
/// - Blocchi medi/lunghi (>= 160 byte, es. paragrafi/prose/blocchi codice): ferma alla 3a copia (fino a 4096 byte)
/// - Blocchi brevi (64..159 byte, es. singole frasi ripetute): ferma alla 4a copia (evita falsi positivi su tabelle 3x)
fn detect_repetitive_loop(text: &str) -> Option<usize> {
    find_repeated_tail_loop(text, 64, 4096, 4, 160, 256)
}

/// Loop Brake dedicato al canale <think> dei modelli reasoning:
/// soglia piu' reattiva (3 copie su blocchi >= 32 byte, minimo 96 byte totali, fino a 2048 byte).
fn detect_thinking_loop(thinking: &str) -> Option<usize> {
    find_repeated_tail_loop(thinking, 32, 2048, 3, 32, 96)
}

/// Interrompe immediatamente la generazione Ollama in corso.
#[tauri::command]
fn cancel_generation(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_generation.store(true, Ordering::SeqCst);
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DroppedAttachmentPayload {
    name: String,
    kind: String,
    mime_type: String,
    size_bytes: u64,
    base64: Option<String>,
    text_content: Option<String>,
    truncated: bool,
}

pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[tauri::command]
fn read_dropped_attachment(file_path: String) -> Result<DroppedAttachmentPayload, String> {
    let path = std::path::Path::new(&file_path);
    if !path.exists() || !path.is_file() {
        return Err(format!("'{}' non è un file valido.", file_path));
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment")
        .to_string();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Impossibile leggere '{}': {}", name, e))?;
    let size_bytes = meta.len();

    let image_mime = match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    };

    if let Some(mime) = image_mime {
        if size_bytes > 15 * 1024 * 1024 {
            return Err(format!("{}: immagine troppo grande (max 15 MB).", name));
        }
        let bytes = std::fs::read(path)
            .map_err(|e| format!("Errore lettura immagine '{}': {}", name, e))?;
        return Ok(DroppedAttachmentPayload {
            name,
            kind: "image".to_string(),
            mime_type: mime.to_string(),
            size_bytes,
            base64: Some(encode_base64(&bytes)),
            text_content: None,
            truncated: false,
        });
    }

    if matches!(
        ext.as_str(),
        "pdf"
            | "zip"
            | "tar"
            | "gz"
            | "7z"
            | "rar"
            | "exe"
            | "dmg"
            | "pkg"
            | "app"
            | "bin"
            | "mp4"
            | "mov"
            | "avi"
            | "mp3"
            | "wav"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "sqlite"
            | "db"
    ) {
        return Err(format!(
            "{}: formato binario non testuale; usa file di codice, testo, JSON, CSV o immagini.",
            name
        ));
    }

    if size_bytes > 2 * 1024 * 1024 {
        return Err(format!("{}: file di testo troppo grande (max 2 MB).", name));
    }

    let bytes =
        std::fs::read(path).map_err(|e| format!("Errore lettura file '{}': {}", name, e))?;
    if bytes.contains(&0) {
        return Err(format!(
            "{}: contiene byte binari non leggibili come testo.",
            name
        ));
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    const MAX_CHARS: usize = 24_000;
    let mut chars = text.chars();
    let truncated_str: String = chars.by_ref().take(MAX_CHARS).collect();
    let truncated = chars.next().is_some();

    Ok(DroppedAttachmentPayload {
        name,
        kind: "text".to_string(),
        mime_type: "text/plain".to_string(),
        size_bytes,
        base64: None,
        text_content: Some(truncated_str),
        truncated,
    })
}

fn friendly_ollama_http_error(
    status: reqwest::StatusCode,
    err_body: &str,
    target_model: &str,
    worker_prefix: bool,
) -> String {
    let lower = err_body.to_ascii_lowercase();
    if status.as_u16() == 404 || lower.contains("not found") {
        if worker_prefix {
            return format!(
                "Modello worker '{}' non trovato su Ollama locale.",
                target_model
            );
        }
        return format!(
            "Modello '{}' non trovato in locale. Esegui `ollama pull {}` oppure seleziona un modello disponibile.",
            target_model, target_model
        );
    }
    if status.as_u16() == 400
        && (lower.contains("multimodal") || lower.contains("does not support"))
    {
        return format!(
            "Il modello '{}' non supporta richieste con immagini (multimodali). Seleziona o installa un modello vision (es. `ollama pull qwen3.5:4b` o `gemma4`) oppure usa Auto/Rete con un nodo vision online.",
            target_model
        );
    }
    if worker_prefix {
        format!("Errore Ollama worker (HTTP {}): {}", status, err_body)
    } else {
        format!("Errore Ollama (HTTP {}): {}", status, err_body)
    }
}

/// Chiama Ollama `/api/generate` in modalita' streaming ottimizzata per velocita', precisione e anti-loop.
#[tauri::command]
async fn generate_code(
    app: AppHandle,
    state: State<'_, AppState>,
    prompt: String,
    model: String,
    ollama_url: Option<String>,
    language: Option<String>,
    system_override: Option<String>,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    num_ctx: Option<u32>,
    repeat_penalty: Option<f64>,
    repeat_last_n: Option<u32>,
    json_schema: Option<serde_json::Value>,
    emit_stream: Option<bool>,
    images: Option<Vec<String>>,
    engine_api_key: Option<String>,
) -> Result<String, String> {
    state.cancel_generation.store(false, Ordering::SeqCst);

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let backend = detect_engine_backend(&state.http_client, &endpoint, engine_api_key.as_deref()).await;
    let url = if backend == "openai" {
        format!("{}/v1/chat/completions", endpoint)
    } else {
        format!("{}/api/generate", endpoint)
    };
    let target_model = if model.trim().is_empty() {
        "codellama:7b".to_string()
    } else {
        model.trim().to_string()
    };
    let explanation_lang = match language.as_deref() {
        Some("en") => "English",
        _ => "Italian",
    };
    let system_prompt = system_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            format!(
                "You are Syndai, Syndicate AI's ultra-concise coding assistant. When generating or editing code, output ONLY clean, bug-free code inside fenced markdown block(s) with NO intro, NO outro, and NO post-code explanation. Answer concisely in {} only for non-coding questions.",
                explanation_lang
            )
        });

    let resolved_temp = temperature.unwrap_or(0.2);
    let resolved_max_tokens = max_tokens.unwrap_or(1024);
    let default_ctx = if prompt.len() < 1600 { 2048 } else { 4096 };
    let resolved_num_ctx = num_ctx.unwrap_or(default_ctx).clamp(512, 32768);
    let should_emit = emit_stream.unwrap_or(true);

    let mut body = if backend == "openai" {
        build_openai_chat_body(
            &target_model,
            &prompt,
            &system_prompt,
            resolved_temp,
            resolved_max_tokens,
            images.as_deref(),
        )
    } else {
        build_ollama_generate_body_with_opts(
            &target_model,
            &prompt,
            &system_prompt,
            resolved_temp,
            resolved_max_tokens,
            resolved_num_ctx,
            images.as_deref(),
            false,
            true,
            serde_json::json!("10m"),
            repeat_penalty,
            repeat_last_n,
        )
    };
    apply_structured_format(&mut body, backend, json_schema.as_ref());

    let initial_response = apply_optional_bearer(
        state.http_client.post(&url).json(&body),
        if backend == "openai" {
            engine_api_key.as_deref()
        } else {
            None
        },
    )
    .send()
    .await
    .map_err(|_| {
        let msg = if backend == "openai" {
            format!("Endpoint OpenAI/vLLM ({}) non raggiungibile.", endpoint)
        } else {
            "Ollama non e' raggiungibile. Scaricalo da https://ollama.com/download e avvialo prima di generare codice.".to_string()
        };
        let _ = app.emit("ollama-error", msg.clone());
        msg
    })?;

    let response = if !initial_response.status().is_success()
        && json_schema.is_some()
        && (initial_response.status().as_u16() == 400 || initial_response.status().as_u16() == 422)
    {
        let relaxed_body = build_relaxed_structured_body(&body, backend);
        apply_optional_bearer(
            state.http_client.post(&url).json(&relaxed_body),
            if backend == "openai" {
                engine_api_key.as_deref()
            } else {
                None
            },
        )
        .send()
        .await
        .map_err(|e| format!("Errore fallback structured output: {}", e))?
    } else {
        initial_response
    };

    if !response.status().is_success() {
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        let friendly = friendly_ollama_http_error(status, &err_body, &target_model, false);
        let _ = app.emit("ollama-error", friendly.clone());
        return Err(friendly);
    }

    let mut stream = response.bytes_stream();
    let mut line_buffer = String::new();
    let mut full_response = String::new();
    let mut thinking_buffer = String::new();
    let mut done_emitted = false;

    while let Some(chunk_res) = stream.next().await {
        if state.cancel_generation.load(Ordering::SeqCst) {
            break;
        }

        let chunk = chunk_res.map_err(|e| {
            let msg = format!("Connessione interrotta durante lo streaming: {}", e);
            let _ = app.emit("ollama-error", msg.clone());
            msg
        })?;

        let chunk_str = String::from_utf8_lossy(&chunk);
        line_buffer.push_str(&chunk_str);

        while let Some(newline_idx) = line_buffer.find('\n') {
            if state.cancel_generation.load(Ordering::SeqCst) {
                break;
            }

            let line = line_buffer[..newline_idx].trim().to_string();
            line_buffer.drain(..=newline_idx);

            if line.is_empty() {
                continue;
            }

            let parsed_step: Option<(String, bool)> = if backend == "openai" {
                match extract_openai_sse_delta(&line) {
                    Ok(v) => v,
                    Err(err) => {
                        let _ = app.emit("ollama-error", err.clone());
                        return Err(err);
                    }
                }
            } else if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(&line) {
                if let Some(err) = parsed.error {
                    let _ = app.emit("ollama-error", err.clone());
                    return Err(err);
                }
                let thinking_chunk = parsed.thinking.unwrap_or_default();
                if !thinking_chunk.is_empty() {
                    thinking_buffer.push_str(&thinking_chunk);
                    if let Some(think_cut) = detect_thinking_loop(&thinking_buffer) {
                        thinking_buffer.truncate(think_cut);
                        if backend == "ollama" {
                            spawn_ollama_unload(
                                state.http_client.clone(),
                                endpoint.clone(),
                                target_model.clone(),
                            );
                        }
                        if !has_visible_content(&full_response) {
                            let recovered = recover_code_from_thinking(&full_response, &thinking_buffer);
                            if has_visible_content(&recovered) {
                                full_response = recovered;
                                if should_emit {
                                    let _ = app.emit(
                                        "ollama-chunk",
                                        OllamaStreamPayload {
                                            token: full_response.clone(),
                                            done: true,
                                            model: target_model.clone(),
                                        },
                                    );
                                }
                            } else {
                                let err_msg = format!(
                                    "Loop Brake: il modello '{}' e' entrato in un loop ripetitivo nel ragionamento (<think>). Riprova o usa un modello non-thinking.",
                                    target_model
                                );
                                let _ = app.emit("ollama-error", err_msg.clone());
                                return Err(err_msg);
                            }
                        }
                        if should_emit && !done_emitted {
                            let _ = app.emit(
                                "ollama-done",
                                OllamaDonePayload {
                                    full_response: full_response.clone(),
                                    model: target_model.clone(),
                                },
                            );
                        }
                        return Ok(full_response);
                    }
                }
                Some((
                    parsed.response.unwrap_or_default(),
                    parsed.done.unwrap_or(false),
                ))
            } else {
                None
            };

            if let Some((token, done)) = parsed_step {
                if !token.is_empty() {
                    full_response.push_str(&token);

                    if let Some(cut_idx) = detect_repetitive_loop(&full_response) {
                        full_response.truncate(cut_idx);
                        if backend == "ollama" {
                            spawn_ollama_unload(
                                state.http_client.clone(),
                                endpoint.clone(),
                                target_model.clone(),
                            );
                        }
                        if should_emit {
                            let _ = app.emit(
                                "ollama-done",
                                OllamaDonePayload {
                                    full_response: full_response.clone(),
                                    model: target_model.clone(),
                                },
                            );
                        }
                        return Ok(full_response);
                    }

                    if should_emit {
                        let _ = app.emit(
                            "ollama-chunk",
                            OllamaStreamPayload {
                                token,
                                done,
                                model: target_model.clone(),
                            },
                        );
                    }
                }

                if done && should_emit && !done_emitted {
                    done_emitted = true;
                    let _ = app.emit(
                        "ollama-done",
                        OllamaDonePayload {
                            full_response: full_response.clone(),
                            model: target_model.clone(),
                        },
                    );
                }
            }
        }
    }

    let trailing = line_buffer.trim();
    if !trailing.is_empty() && !state.cancel_generation.load(Ordering::SeqCst) {
        if backend == "openai" {
            if let Ok(Some((token, done))) = extract_openai_sse_delta(trailing) {
                if !token.is_empty() {
                    full_response.push_str(&token);
                    if should_emit {
                        let _ = app.emit(
                            "ollama-chunk",
                            OllamaStreamPayload {
                                token,
                                done,
                                model: target_model.clone(),
                            },
                        );
                    }
                }
            }
        } else if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(trailing) {
            if let Some(thinking_chunk) = parsed.thinking {
                if !thinking_chunk.is_empty() {
                    thinking_buffer.push_str(&thinking_chunk);
                }
            }
            if let Some(token) = parsed.response {
                if !token.is_empty() {
                    full_response.push_str(&token);
                    if should_emit {
                        let _ = app.emit(
                            "ollama-chunk",
                            OllamaStreamPayload {
                                token,
                                done: parsed.done.unwrap_or(true),
                                model: target_model.clone(),
                            },
                        );
                    }
                }
            }
        }
    }

    if state.cancel_generation.load(Ordering::SeqCst) {
        if backend == "ollama" {
            spawn_ollama_unload(
                state.http_client.clone(),
                endpoint.clone(),
                target_model.clone(),
            );
        }
    } else if !has_visible_content(&full_response) {
        let recovered = recover_code_from_thinking(&full_response, &thinking_buffer);
        if has_visible_content(&recovered) {
            full_response = recovered;
            if should_emit {
                let _ = app.emit(
                    "ollama-chunk",
                    OllamaStreamPayload {
                        token: full_response.clone(),
                        done: true,
                        model: target_model.clone(),
                    },
                );
            }
        } else {
            let err_msg = format!(
                "Il modello '{}' non ha prodotto alcuna risposta visibile (solo ragionamento interno o output vuoto).",
                target_model
            );
            let _ = app.emit("ollama-error", err_msg.clone());
            return Err(err_msg);
        }
    }

    Ok(full_response)
}

/// Annulla immediatamente un job worker remoto identificato da `job_id`.
#[tauri::command]
fn cancel_worker_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    let guard = state.worker_cancellations.lock().map_err(|e| e.to_string())?;
    if let Some(flag) = guard.get(&job_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

/// Esegue un task di inferenza su Ollama per conto di un nodo remoto della rete SYND,
/// emettendo i chunk sull'evento isolato `worker-job-chunk`.
#[tauri::command]
async fn execute_worker_task(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    prompt: String,
    model: String,
    ollama_url: Option<String>,
    language: Option<String>,
    system_override: Option<String>,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    num_ctx: Option<u32>,
    repeat_penalty: Option<f64>,
    repeat_last_n: Option<u32>,
    json_schema: Option<serde_json::Value>,
    images: Option<Vec<String>>,
    engine_api_key: Option<String>,
) -> Result<WorkerJobResult, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.worker_cancellations.lock().map_err(|e| e.to_string())?;
        guard.insert(job_id.clone(), Arc::clone(&cancel_flag));
    }

    struct CancelCleanup {
        map: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
        job_id: String,
    }
    impl Drop for CancelCleanup {
        fn drop(&mut self) {
            if let Ok(mut guard) = self.map.lock() {
                guard.remove(&self.job_id);
            }
        }
    }
    let _cleanup = CancelCleanup {
        map: Arc::clone(&state.worker_cancellations),
        job_id: job_id.clone(),
    };

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let backend = detect_engine_backend(&state.http_client, &endpoint, engine_api_key.as_deref()).await;
    let url = if backend == "openai" {
        format!("{}/v1/chat/completions", endpoint)
    } else {
        format!("{}/api/generate", endpoint)
    };
    let target_model = if model.trim().is_empty() {
        "codellama:7b".to_string()
    } else {
        model.trim().to_string()
    };
    let explanation_lang = match language.as_deref() {
        Some("en") => "English",
        _ => "Italian",
    };
    let system_prompt = system_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            format!(
                "You are Syndai, Syndicate AI's ultra-concise coding assistant. When generating or editing code, output ONLY clean, bug-free code inside fenced markdown block(s) with NO intro, NO outro, and NO post-code explanation. Answer concisely in {} only for non-coding questions.",
                explanation_lang
            )
        });

    let resolved_temp = temperature.unwrap_or(0.2);
    let resolved_max_tokens = max_tokens.unwrap_or(1024);
    let default_worker_ctx = if prompt.len() < 1600 { 1024 } else { 2048 };
    let resolved_worker_ctx = num_ctx.unwrap_or(default_worker_ctx).clamp(512, 16384);
    let started = Instant::now();

    let mut body = if backend == "openai" {
        build_openai_chat_body(
            &target_model,
            &prompt,
            &system_prompt,
            resolved_temp,
            resolved_max_tokens,
            images.as_deref(),
        )
    } else {
        build_ollama_generate_body_with_opts(
            &target_model,
            &prompt,
            &system_prompt,
            resolved_temp,
            resolved_max_tokens,
            resolved_worker_ctx,
            images.as_deref(),
            false,
            true,
            recommended_ollama_keep_alive(system_ram_gb()),
            repeat_penalty,
            repeat_last_n,
        )
    };
    apply_structured_format(&mut body, backend, json_schema.as_ref());

    let initial_response = apply_optional_bearer(
        state.http_client.post(&url).json(&body),
        if backend == "openai" {
            engine_api_key.as_deref()
        } else {
            None
        },
    )
    .send()
    .await
    .map_err(|e| format!("Engine locale del worker non raggiungibile: {}", e))?;

    let response = if !initial_response.status().is_success() && backend == "ollama" {
        let status = initial_response.status();
        let err_body = initial_response.text().await.unwrap_or_default();
        let lower_err = err_body.to_ascii_lowercase();
        let is_schema_rejection =
            json_schema.is_some() && (status.as_u16() == 400 || status.as_u16() == 422)
                && (lower_err.contains("format") || lower_err.contains("schema"));
        let is_context_length_err =
            lower_err.contains("context length") || lower_err.contains("longer than the context");
        let can_recover_oom_or_think = status.as_u16() == 500
            || lower_err.contains("think")
            || lower_err.contains("memory")
            || lower_err.contains("cuda")
            || lower_err.contains("alloc");
        if is_schema_rejection {
            let relaxed_body = build_relaxed_structured_body(&body, backend);
            let retry_resp = state
                .http_client
                .post(&url)
                .json(&relaxed_body)
                .send()
                .await
                .map_err(|e| format!("Engine locale del worker non raggiungibile (schema retry): {}", e))?;
            if !retry_resp.status().is_success() {
                let r_status = retry_resp.status();
                let r_body = retry_resp.text().await.unwrap_or_default();
                return Err(friendly_ollama_http_error(r_status, &r_body, &target_model, true));
            }
            retry_resp
        } else if is_context_length_err || can_recover_oom_or_think {
            let safe_ctx = if is_context_length_err {
                let est_tokens = ((prompt.len() + system_prompt.len()) / 2) as u32 + 2048;
                est_tokens.clamp(resolved_worker_ctx.saturating_add(2048), 24576)
            } else {
                resolved_worker_ctx.min(4096)
            };
            let mut safe_body = build_ollama_generate_body_with_opts(
                &target_model,
                &prompt,
                &system_prompt,
                resolved_temp,
                resolved_max_tokens.min(4096),
                safe_ctx,
                images.as_deref(),
                false,
                !lower_err.contains("think"),
                recommended_ollama_keep_alive(system_ram_gb()),
                repeat_penalty,
                repeat_last_n,
            );
            apply_structured_format(&mut safe_body, backend, json_schema.as_ref());
            let retry_resp = state
                .http_client
                .post(&url)
                .json(&safe_body)
                .send()
                .await
                .map_err(|e| format!("Engine locale del worker non raggiungibile (retry): {}", e))?;
            if !retry_resp.status().is_success() {
                let r_status = retry_resp.status();
                let r_body = retry_resp.text().await.unwrap_or_default();
                return Err(friendly_ollama_http_error(r_status, &r_body, &target_model, true));
            }
            retry_resp
        } else {
            return Err(friendly_ollama_http_error(status, &err_body, &target_model, true));
        }
    } else if !initial_response.status().is_success()
        && json_schema.is_some()
        && (initial_response.status().as_u16() == 400 || initial_response.status().as_u16() == 422)
    {
        let relaxed_body = build_relaxed_structured_body(&body, backend);
        let retry_resp = apply_optional_bearer(
            state.http_client.post(&url).json(&relaxed_body),
            engine_api_key.as_deref(),
        )
        .send()
        .await
        .map_err(|e| format!("Engine worker OpenAI/vLLM non raggiungibile (schema retry): {}", e))?;
        if !retry_resp.status().is_success() {
            let r_status = retry_resp.status();
            let r_body = retry_resp.text().await.unwrap_or_default();
            return Err(friendly_ollama_http_error(r_status, &r_body, &target_model, true));
        }
        retry_resp
    } else if !initial_response.status().is_success() {
        let status = initial_response.status();
        let err_body = initial_response.text().await.unwrap_or_default();
        return Err(friendly_ollama_http_error(status, &err_body, &target_model, true));
    } else {
        initial_response
    };

    let mut stream = response.bytes_stream();
    let mut line_buffer = String::new();
    let mut full_response = String::new();
    let mut thinking_buffer = String::new();
    let mut token_chunks: u64 = 0;
    let mut eval_count: Option<u64> = None;

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Job annullato dal nodo richiedente.".to_string());
        }

        let chunk = chunk_res
            .map_err(|e| format!("Stream worker interrotto: {}", e))?;
        let chunk_str = String::from_utf8_lossy(&chunk);
        line_buffer.push_str(&chunk_str);

        while let Some(newline_idx) = line_buffer.find('\n') {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("Job annullato dal nodo richiedente.".to_string());
            }

            let line = line_buffer[..newline_idx].trim().to_string();
            line_buffer.drain(..=newline_idx);
            if line.is_empty() {
                continue;
            }

            let parsed_step: Option<(String, bool)> = if backend == "openai" {
                extract_openai_sse_delta(&line)?
            } else if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(&line) {
                if let Some(err) = parsed.error {
                    return Err(err);
                }
                if parsed.eval_count.is_some() {
                    eval_count = parsed.eval_count;
                }
                if let Some(thinking_chunk) = parsed.thinking {
                    if !thinking_chunk.is_empty() {
                        thinking_buffer.push_str(&thinking_chunk);
                        if let Some(think_cut) = detect_thinking_loop(&thinking_buffer) {
                            thinking_buffer.truncate(think_cut);
                            if backend == "ollama" {
                                spawn_ollama_unload(
                                    state.http_client.clone(),
                                    endpoint.clone(),
                                    target_model.clone(),
                                );
                            }
                            if !has_visible_content(&full_response) {
                                let recovered = recover_code_from_thinking(&full_response, &thinking_buffer);
                                if has_visible_content(&recovered) {
                                    full_response = recovered;
                                } else {
                                    return Err(format!(
                                        "Loop Brake worker: il modello '{}' e' entrato in un loop ripetitivo in <think>.",
                                        target_model
                                    ));
                                }
                            }
                            let duration_ms = started.elapsed().as_millis() as u64;
                            return Ok(WorkerJobResult {
                                job_id,
                                full_response,
                                tokens_generated: eval_count.unwrap_or(token_chunks),
                                duration_ms,
                                model: target_model,
                            });
                        }
                    }
                }
                Some((
                    parsed.response.unwrap_or_default(),
                    parsed.done.unwrap_or(false),
                ))
            } else {
                None
            };

            if let Some((token, done)) = parsed_step {
                if !token.is_empty() {
                    token_chunks += 1;
                    full_response.push_str(&token);

                    if let Some(cut_idx) = detect_repetitive_loop(&full_response) {
                        full_response.truncate(cut_idx);
                        if backend == "ollama" {
                            spawn_ollama_unload(
                                state.http_client.clone(),
                                endpoint.clone(),
                                target_model.clone(),
                            );
                        }
                        let duration_ms = started.elapsed().as_millis() as u64;
                        return Ok(WorkerJobResult {
                            job_id,
                            full_response,
                            tokens_generated: eval_count.unwrap_or(token_chunks),
                            duration_ms,
                            model: target_model,
                        });
                    }

                    let _ = app.emit(
                        "worker-job-chunk",
                        WorkerJobChunkPayload {
                            job_id: job_id.clone(),
                            token,
                            done,
                            model: target_model.clone(),
                        },
                    );
                }
            }
        }
    }

    let trailing = line_buffer.trim();
    if !trailing.is_empty() && !cancel_flag.load(Ordering::SeqCst) {
        if backend == "openai" {
            if let Ok(Some((token, done))) = extract_openai_sse_delta(trailing) {
                if !token.is_empty() {
                    token_chunks += 1;
                    full_response.push_str(&token);
                    let _ = app.emit(
                        "worker-job-chunk",
                        WorkerJobChunkPayload {
                            job_id: job_id.clone(),
                            token,
                            done,
                            model: target_model.clone(),
                        },
                    );
                }
            }
        } else if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(trailing) {
            if parsed.eval_count.is_some() {
                eval_count = parsed.eval_count;
            }
            if let Some(thinking_chunk) = parsed.thinking {
                if !thinking_chunk.is_empty() {
                    thinking_buffer.push_str(&thinking_chunk);
                }
            }
            if let Some(token) = parsed.response {
                if !token.is_empty() {
                    token_chunks += 1;
                    full_response.push_str(&token);
                    let _ = app.emit(
                        "worker-job-chunk",
                        WorkerJobChunkPayload {
                            job_id: job_id.clone(),
                            token,
                            done: parsed.done.unwrap_or(true),
                            model: target_model.clone(),
                        },
                    );
                }
            }
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        if backend == "ollama" {
            spawn_ollama_unload(
                state.http_client.clone(),
                endpoint.clone(),
                target_model.clone(),
            );
        }
        return Err("Job annullato dal nodo richiedente.".to_string());
    }

    if !has_visible_content(&full_response) {
        let recovered = recover_code_from_thinking(&full_response, &thinking_buffer);
        if has_visible_content(&recovered) {
            full_response = recovered;
            let _ = app.emit(
                "worker-job-chunk",
                WorkerJobChunkPayload {
                    job_id: job_id.clone(),
                    token: full_response.clone(),
                    done: true,
                    model: target_model.clone(),
                },
            );
        } else {
            return Err(format!(
                "Il modello '{}' non ha prodotto alcuna risposta visibile (thinking tokens esauriti).",
                target_model
            ));
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    Ok(WorkerJobResult {
        job_id,
        full_response,
        tokens_generated: eval_count.unwrap_or(token_chunks),
        duration_ms,
        model: target_model,
    })
}

/// Espone al frontend le specifiche hardware rilevate sul dispositivo.
#[tauri::command]
fn get_hardware_specs() -> Result<HardwareSpecs, String> {
    Ok(collect_hardware_specs())
}

fn should_emit_heartbeat_network_error(consecutive_failures: u8) -> bool {
    consecutive_failures >= 3 && (consecutive_failures == 3 || (consecutive_failures - 3) % 6 == 0)
}

async fn send_heartbeat_request(
    client: &reqwest::Client,
    hb_url: &str,
    node_id: &str,
    token: Option<&str>,
) -> Result<reqwest::Response, reqwest::Error> {
    let build = |close_conn: bool| {
        let mut req = client
            .post(hb_url)
            .timeout(Duration::from_secs(8))
            .json(&serde_json::json!({
                "nodeId": node_id,
                "sharing": true
            }));
        if let Some(tok) = token {
            req = req.header("X-Synd-Token", tok);
        }
        if close_conn {
            req = req.header("Connection", "close");
        }
        req
    };

    match build(false).send().await {
        Ok(resp) => Ok(resp),
        Err(_) => {
            tokio::time::sleep(Duration::from_millis(250)).await;
            build(true).send().await
        }
    }
}

/// Registra il nodo sul server di coordinamento e avvia il loop di heartbeat ogni 5 secondi.
#[tauri::command]
async fn start_sharing_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: Option<String>,
    node_name: Option<String>,
    existing_node_id: Option<String>,
    auth_token: Option<String>,
    public_key: Option<String>,
    auth_timestamp: Option<u64>,
    signature: Option<String>,
) -> Result<SharingStatus, String> {
    let resolved_server = normalize_base_url(server_url, DEFAULT_SERVER_URL);
    let specs = collect_hardware_specs();
    let preferred_name = node_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| specs.node_label.clone());

    let register_url = format!("{}/register", resolved_server);
    let mut register_body = serde_json::json!({
        "nodeId": existing_node_id,
        "name": preferred_name,
        "cpuModel": specs.cpu_model,
        "cpuCores": specs.cpu_cores,
        "ramGb": specs.ram_gb,
        "gpuName": specs.gpu_name,
        "gpuVramGb": specs.gpu_vram_gb,
        "gpuCount": specs.gpu_count,
        "measuredCpuGflops": specs.measured_cpu_gflops,
    });
    if let (Some(pk), Some(ts), Some(sig)) = (public_key, auth_timestamp, signature) {
        if let Some(obj) = register_body.as_object_mut() {
            obj.insert("publicKey".to_string(), serde_json::json!(pk));
            obj.insert("authTimestamp".to_string(), serde_json::json!(ts));
            obj.insert("signature".to_string(), serde_json::json!(sig));
        }
    }

    let register_resp = state
        .http_client
        .post(&register_url)
        .timeout(Duration::from_secs(5))
        .json(&register_body)
        .send()
        .await
        .map_err(|_| {
            format!(
                "Impossibile connettersi al server di coordinamento ({}). Avvialo con `npm run dev:server`.",
                resolved_server
            )
        })?;

    if !register_resp.status().is_success() {
        let status = register_resp.status();
        let text = register_resp.text().await.unwrap_or_default();
        return Err(format!(
            "Registrazione nodo fallita (HTTP {}): {}",
            status, text
        ));
    }

    let registered = register_resp
        .json::<ServerRegisterResponse>()
        .await
        .map_err(|e| format!("Risposta di registrazione non valida: {}", e))?;

    let resolved_token = registered
        .auth_token
        .clone()
        .or(auth_token)
        .filter(|s| !s.trim().is_empty());

    // Salva lo stato corrente di condivisione e genera un nuovo task ID univoco
    {
        let mut nid = state.node_id.lock().map_err(|e| e.to_string())?;
        *nid = Some(registered.node_id.clone());
    }
    {
        let mut tok = state.auth_token.lock().map_err(|e| e.to_string())?;
        *tok = resolved_token.clone();
    }
    {
        let mut srv = state.server_url.lock().map_err(|e| e.to_string())?;
        *srv = resolved_server.clone();
    }

    state.is_sharing.store(true, Ordering::SeqCst);
    let current_task_id = state.sharing_task_id.fetch_add(1, Ordering::SeqCst) + 1;

    // Invia immediatamente il primo heartbeat di attivazione per avviare il timer crediti sul server
    let heartbeat_url = format!("{}/heartbeat", resolved_server);
    let mut initial_credits = registered.credits;
    let mut first_req = state
        .http_client
        .post(&heartbeat_url)
        .timeout(Duration::from_secs(5))
        .json(&serde_json::json!({
            "nodeId": registered.node_id,
            "sharing": true
        }));
    if let Some(ref tok) = resolved_token {
        first_req = first_req.header("X-Synd-Token", tok);
    }
    if let Ok(first_hb) = first_req.send().await {
        if let Ok(parsed_hb) = first_hb.json::<ServerHeartbeatResponse>().await {
            initial_credits = parsed_hb.credits;
            let _ = app.emit(
                "synd-heartbeat",
                HeartbeatEventPayload {
                    node_id: parsed_hb.node_id,
                    tier: parsed_hb.tier,
                    credits: parsed_hb.credits,
                    credits_time_for_compute: parsed_hb.credits_time_for_compute,
                    credits_earned_from_compute: parsed_hb.credits_earned_from_compute,
                    credits_spent_on_compute: parsed_hb.credits_spent_on_compute,
                    earned_this_tick: parsed_hb.earned_this_tick,
                    is_sharing: parsed_hb.is_sharing,
                    online_nodes: parsed_hb.online_nodes,
                    sharing_nodes: parsed_hb.sharing_nodes,
                    live_cpu_cores: parsed_hb.live_cpu_cores,
                    live_ram_gb: parsed_hb.live_ram_gb,
                    live_vram_gb: parsed_hb.live_vram_gb,
                    live_measured_cpu_gflops: parsed_hb.live_measured_cpu_gflops,
                    live_estimated_tflops: parsed_hb.live_estimated_tflops,
                    sharing_cpu_cores: parsed_hb.sharing_cpu_cores,
                    sharing_ram_gb: parsed_hb.sharing_ram_gb,
                    sharing_vram_gb: parsed_hb.sharing_vram_gb,
                    sharing_measured_cpu_gflops: parsed_hb.sharing_measured_cpu_gflops,
                    sharing_estimated_tflops: parsed_hb.sharing_estimated_tflops,
                    last_heartbeat: parsed_hb.last_heartbeat,
                },
            );
        }
    }

    // Clona i riferimenti per il task asincrono in background
    let client = state.http_client.clone();
    let is_sharing_flag = Arc::clone(&state.is_sharing);
    let task_counter = Arc::clone(&state.sharing_task_id);
    let node_id_clone = registered.node_id.clone();
    let auth_token_ref = Arc::clone(&state.auth_token);
    let server_clone = resolved_server.clone();
    let app_handle = app.clone();

    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(HEARTBEAT_INTERVAL_SECS));
        // Consuma il primo tick immediato dato che abbiamo gia' inviato il ping iniziale
        interval.tick().await;
        let mut consecutive_401: u8 = 0;
        let mut consecutive_network_errors: u8 = 0;

        loop {
            interval.tick().await;

            if !is_sharing_flag.load(Ordering::SeqCst)
                || task_counter.load(Ordering::SeqCst) != current_task_id
            {
                break;
            }

            let hb_url = format!("{}/heartbeat", server_clone);
            let current_tok = auth_token_ref.lock().ok().and_then(|g| g.clone());
            match send_heartbeat_request(&client, &hb_url, &node_id_clone, current_tok.as_deref()).await {
                Ok(resp) if resp.status().is_success() => {
                    consecutive_401 = 0;
                    consecutive_network_errors = 0;
                    if let Ok(parsed) = resp.json::<ServerHeartbeatResponse>().await {
                        let _ = app_handle.emit(
                            "synd-heartbeat",
                            HeartbeatEventPayload {
                                node_id: parsed.node_id,
                                tier: parsed.tier,
                                credits: parsed.credits,
                                credits_time_for_compute: parsed.credits_time_for_compute,
                                credits_earned_from_compute: parsed.credits_earned_from_compute,
                                credits_spent_on_compute: parsed.credits_spent_on_compute,
                                earned_this_tick: parsed.earned_this_tick,
                                is_sharing: parsed.is_sharing,
                                online_nodes: parsed.online_nodes,
                                sharing_nodes: parsed.sharing_nodes,
                                live_cpu_cores: parsed.live_cpu_cores,
                                live_ram_gb: parsed.live_ram_gb,
                                live_vram_gb: parsed.live_vram_gb,
                                live_measured_cpu_gflops: parsed.live_measured_cpu_gflops,
                                live_estimated_tflops: parsed.live_estimated_tflops,
                                sharing_cpu_cores: parsed.sharing_cpu_cores,
                                sharing_ram_gb: parsed.sharing_ram_gb,
                                sharing_vram_gb: parsed.sharing_vram_gb,
                                sharing_measured_cpu_gflops: parsed.sharing_measured_cpu_gflops,
                                sharing_estimated_tflops: parsed.sharing_estimated_tflops,
                                last_heartbeat: parsed.last_heartbeat,
                            },
                        );
                    }
                }
                Ok(resp) if resp.status() == reqwest::StatusCode::UNAUTHORIZED => {
                    consecutive_network_errors = 0;
                    consecutive_401 = consecutive_401.saturating_add(1);
                    let _ = app_handle.emit("synd-auth-expired", "401");
                    if consecutive_401 >= 2 {
                        let _ = app_handle.emit(
                            "synd-error",
                            format!("Heartbeat rifiutato dal server (HTTP {}).", resp.status()),
                        );
                    }
                    if consecutive_401 >= 3 {
                        if task_counter.load(Ordering::SeqCst) == current_task_id {
                            is_sharing_flag.store(false, Ordering::SeqCst);
                        }
                        break;
                    }
                }
                Ok(resp) => {
                    consecutive_401 = 0;
                    consecutive_network_errors = 0;
                    let _ = app_handle.emit(
                        "synd-error",
                        format!("Heartbeat rifiutato dal server (HTTP {}).", resp.status()),
                    );
                }
                Err(_) => {
                    consecutive_network_errors = consecutive_network_errors.saturating_add(1);
                    if should_emit_heartbeat_network_error(consecutive_network_errors) {
                        let _ = app_handle.emit(
                            "synd-error",
                            "Server di coordinamento momentaneamente non raggiungibile.".to_string(),
                        );
                    }
                }
            }
        }
    });

    Ok(SharingStatus {
        is_sharing: true,
        node_id: Some(registered.node_id),
        tier: Some(registered.tier),
        credits: initial_credits,
        server_url: resolved_server,
        message: "Sharing Mode attiva: heartbeat ogni 5 secondi.".to_string(),
        auth_token: resolved_token,
    })
}

/// Disattiva la Sharing Mode, ferma il task di heartbeat e notifica il server.
#[tauri::command]
async fn stop_sharing_mode(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SharingStatus, String> {
    state.is_sharing.store(false, Ordering::SeqCst);
    state.sharing_task_id.fetch_add(1, Ordering::SeqCst);

    let current_node_id = state.node_id.lock().map_err(|e| e.to_string())?.clone();
    let current_auth_token = state.auth_token.lock().map_err(|e| e.to_string())?.clone();
    let current_server_url = state.server_url.lock().map_err(|e| e.to_string())?.clone();

    let mut credits = 0.0;
    let mut tier = None;

    if let Some(ref nid) = current_node_id {
        let hb_url = format!("{}/heartbeat", current_server_url);
        let mut stop_req = state
            .http_client
            .post(&hb_url)
            .timeout(Duration::from_secs(3))
            .json(&serde_json::json!({
                "nodeId": nid,
                "sharing": false
            }));
        if let Some(ref tok) = current_auth_token {
            stop_req = stop_req.header("X-Synd-Token", tok);
        }
        if let Ok(resp) = stop_req.send().await {
            if let Ok(parsed) = resp.json::<ServerHeartbeatResponse>().await {
                credits = parsed.credits;
                tier = Some(parsed.tier.clone());
                let _ = app.emit(
                    "synd-heartbeat",
                    HeartbeatEventPayload {
                        node_id: parsed.node_id,
                        tier: parsed.tier,
                        credits: parsed.credits,
                        credits_time_for_compute: parsed.credits_time_for_compute,
                        credits_earned_from_compute: parsed.credits_earned_from_compute,
                        credits_spent_on_compute: parsed.credits_spent_on_compute,
                        earned_this_tick: parsed.earned_this_tick,
                        is_sharing: false,
                        online_nodes: parsed.online_nodes,
                        sharing_nodes: parsed.sharing_nodes,
                        live_cpu_cores: parsed.live_cpu_cores,
                        live_ram_gb: parsed.live_ram_gb,
                        live_vram_gb: parsed.live_vram_gb,
                        live_measured_cpu_gflops: parsed.live_measured_cpu_gflops,
                        live_estimated_tflops: parsed.live_estimated_tflops,
                        sharing_cpu_cores: parsed.sharing_cpu_cores,
                        sharing_ram_gb: parsed.sharing_ram_gb,
                        sharing_vram_gb: parsed.sharing_vram_gb,
                        sharing_measured_cpu_gflops: parsed.sharing_measured_cpu_gflops,
                        sharing_estimated_tflops: parsed.sharing_estimated_tflops,
                        last_heartbeat: parsed.last_heartbeat,
                    },
                );
            }
        }
    }

    Ok(SharingStatus {
        is_sharing: false,
        node_id: current_node_id,
        tier,
        credits,
        server_url: current_server_url,
        message: "Sharing Mode disattivata.".to_string(),
        auth_token: current_auth_token,
    })
}

/// Aggiorna l'authToken live in AppState; se revocato (`None`), ferma subito il loop heartbeat.
#[tauri::command]
fn sync_auth_token(state: State<'_, AppState>, auth_token: Option<String>) -> Result<(), String> {
    let cleaned = auth_token.filter(|s| !s.trim().is_empty());
    let revoked = cleaned.is_none();
    {
        let mut tok = state.auth_token.lock().map_err(|e| e.to_string())?;
        *tok = cleaned;
    }
    if revoked {
        state.is_sharing.store(false, Ordering::SeqCst);
        state.sharing_task_id.fetch_add(1, Ordering::SeqCst);
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCheckResult {
    update_available: bool,
    can_auto_update: bool,
    local_version: String,
    remote_version: Option<String>,
    local_commit: Option<String>,
    remote_commit: Option<String>,
    branch: String,
    project_dir: Option<String>,
    release_url: Option<String>,
    error: Option<String>,
}

static GUI_SAFE_PATH_ENV: OnceLock<String> = OnceLock::new();

fn build_gui_safe_path_env() -> String {
    let existing = std::env::var("PATH").unwrap_or_default();
    let sep = if cfg!(target_os = "windows") { ";" } else { ":" };
    let mut dirs: Vec<String> = existing
        .split(sep)
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .collect();

    let mut push_if_dir = |p: PathBuf| {
        if p.is_dir() {
            let s = p.to_string_lossy().to_string();
            if !dirs.contains(&s) {
                dirs.push(s);
            }
        }
    };

    #[cfg(not(target_os = "windows"))]
    {
        for fixed in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/Library/Frameworks/Python.framework/Versions/Current/bin",
        ] {
            push_if_dir(PathBuf::from(fixed));
        }
        if let Ok(home) = std::env::var("HOME") {
            let home_path = PathBuf::from(&home);
            push_if_dir(home_path.join(".cargo").join("bin"));
            push_if_dir(home_path.join(".local").join("bin"));
            push_if_dir(home_path.join(".volta").join("bin"));
            let nvm_dir = home_path.join(".nvm").join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
                let mut versions: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok().map(|entry| entry.path().join("bin")))
                    .filter(|p| p.is_dir())
                    .collect();
                versions.sort();
                if let Some(latest) = versions.pop() {
                    push_if_dir(latest);
                }
            }
        }
    }

    dirs.join(sep)
}

pub(crate) fn gui_safe_path_env() -> &'static str {
    GUI_SAFE_PATH_ENV.get_or_init(build_gui_safe_path_env).as_str()
}

fn resolve_command_binary(program: &str, path_env: &str) -> String {
    if program.contains('/') || program.contains('\\') {
        return program.to_string();
    }
    let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
    for dir in path_env.split(sep) {
        if dir.trim().is_empty() {
            continue;
        }
        let candidate = Path::new(dir).join(program);
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
        #[cfg(target_os = "windows")]
        for ext in ["exe", "cmd", "bat"] {
            let win_cand = Path::new(dir).join(format!("{}.{}", program, ext));
            if win_cand.is_file() {
                return win_cand.to_string_lossy().to_string();
            }
        }
    }
    program.to_string()
}

pub(crate) fn silent_command(program: &str) -> Command {
    let path_env = gui_safe_path_env();
    let resolved = resolve_command_binary(program, path_env);
    #[allow(unused_mut)]
    let mut cmd = Command::new(resolved);
    if !path_env.is_empty() {
        cmd.env("PATH", path_env);
    }
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

fn is_syndicate_repo(dir: &Path) -> bool {
    dir.join(".git").exists() && dir.join("package.json").is_file()
}

fn resolve_project_dir() -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("SYNDICATE_PROJECT_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if is_syndicate_repo(&candidate) {
                return Some(candidate);
            }
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        for ancestor in exe_path.ancestors() {
            if is_syndicate_repo(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors() {
            if is_syndicate_repo(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    None
}

fn resolve_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return Some(PathBuf::from(profile));
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return Some(PathBuf::from(home));
            }
        }
    }
    None
}

fn git_stdout(project_dir: &Path, args: &[&str]) -> Result<String, String> {
    let output = silent_command("git")
        .args(args)
        .current_dir(project_dir)
        .output()
        .map_err(|e| format!("Impossibile eseguire git: {}", e))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("Comando git fallito ({})", output.status)
        } else {
            err
        })
    }
}

fn short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    let core = cleaned.split(['-', '+']).next()?.trim();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_semver(remote: &str, local: &str) -> bool {
    match (parse_semver_tuple(remote), parse_semver_tuple(local)) {
        (Some(r), Some(l)) => r > l,
        _ => false,
    }
}

#[derive(Debug, Clone)]
struct LatestReleaseMeta {
    version: String,
    html_url: String,
    asset_name: Option<String>,
    asset_download_url: Option<String>,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LinuxPackageKind {
    AppImage,
    Rpm,
    Deb,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsInstallKind {
    Nsis,
    Msi,
}

fn is_allowed_github_download_url(url: &str) -> bool {
    url.starts_with("https://github.com/")
        || url.starts_with("https://objects.githubusercontent.com/")
        || url.starts_with("https://release-assets.githubusercontent.com/")
}

#[cfg(target_os = "linux")]
fn detect_linux_package_kind() -> LinuxPackageKind {
    if std::env::var_os("APPIMAGE").is_some() {
        return LinuxPackageKind::AppImage;
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Ok(out) = Command::new("rpm").arg("-qf").arg(&exe_path).output() {
            if out.status.success() {
                return LinuxPackageKind::Rpm;
            }
        }
        if let Ok(out) = Command::new("dpkg-query").arg("-S").arg(&exe_path).output() {
            if out.status.success() {
                return LinuxPackageKind::Deb;
            }
        }
    }

    if Path::new("/etc/fedora-release").exists()
        || Path::new("/etc/redhat-release").exists()
        || Path::new("/usr/bin/dnf").exists()
        || Path::new("/usr/bin/zypper").exists()
        || Path::new("/usr/bin/rpm").exists()
    {
        return LinuxPackageKind::Rpm;
    }

    if Path::new("/etc/debian_version").exists() || Path::new("/usr/bin/dpkg").exists() {
        return LinuxPackageKind::Deb;
    }

    LinuxPackageKind::Unknown
}

#[cfg(not(target_os = "linux"))]
fn detect_linux_package_kind() -> LinuxPackageKind {
    LinuxPackageKind::Unknown
}

fn detect_windows_install_kind() -> WindowsInstallKind {
    if let Ok(exe_path) = std::env::current_exe() {
        let lower = exe_path.to_string_lossy().to_ascii_lowercase();
        if lower.contains("\\program files") {
            return WindowsInstallKind::Msi;
        }
    }
    WindowsInstallKind::Nsis
}

fn select_release_installer_asset_for(
    json: &serde_json::Value,
    os: &str,
    arch: &str,
    linux_pkg: LinuxPackageKind,
    win_pkg: WindowsInstallKind,
) -> Option<(String, String)> {
    let preferred_suffixes: &[&str] = match (os, arch) {
        ("macos", "aarch64") => &["_aarch64.dmg", ".dmg"],
        ("macos", "x86_64") => &["_x64.dmg", ".dmg"],
        ("windows", "x86_64") | ("windows", "aarch64") => match win_pkg {
            WindowsInstallKind::Msi => &["_x64_en-US.msi", ".msi", "_x64-setup.exe", ".exe"],
            WindowsInstallKind::Nsis => &["_x64-setup.exe", ".exe", "_x64_en-US.msi", ".msi"],
        },
        ("linux", "x86_64") => match linux_pkg {
            LinuxPackageKind::AppImage => &[".AppImage"],
            LinuxPackageKind::Rpm => &[".rpm", ".AppImage"],
            LinuxPackageKind::Deb => &[".deb", ".AppImage"],
            LinuxPackageKind::Unknown => &[".AppImage", ".rpm", ".deb"],
        },
        _ => return None,
    };

    let assets = json.get("assets")?.as_array()?;
    for suffix in preferred_suffixes {
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            let dl = asset
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if name.ends_with(suffix) && is_allowed_github_download_url(dl) {
                return Some((name.to_string(), dl.to_string()));
            }
        }
    }
    None
}

async fn fetch_latest_github_release(client: &reqwest::Client) -> Option<LatestReleaseMeta> {
    let rel_api = "https://api.github.com/repos/willmartAQE/SyndicateAI/releases/latest";
    let resp = client
        .get(rel_api)
        .header("User-Agent", "SyndicateAI-Updater")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json = resp.json::<serde_json::Value>().await.ok()?;
    let version = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    if version.is_empty() {
        return None;
    }
    let html_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| "https://github.com/willmartAQE/SyndicateAI/releases/latest".to_string());

    let linux_pkg = detect_linux_package_kind();
    let win_pkg = detect_windows_install_kind();
    let (asset_name, asset_download_url) = match select_release_installer_asset_for(
        &json,
        std::env::consts::OS,
        std::env::consts::ARCH,
        linux_pkg,
        win_pkg,
    ) {
        Some((name, url)) => (Some(name), Some(url)),
        None => (None, None),
    };

    Some(LatestReleaseMeta {
        version,
        html_url,
        asset_name,
        asset_download_url,
    })
}

/// Confronta il commit locale `HEAD` con `origin/<branch>` senza modificare il repository.
/// Se installato tramite installer (.exe/.dmg/.pkg/.rpm/.deb senza repo Git), controlla GitHub Releases.
#[tauri::command]
async fn check_app_update(state: State<'_, AppState>) -> Result<UpdateCheckResult, String> {
    let local_version = env!("CARGO_PKG_VERSION").to_string();
    let local_ver_clone = local_version.clone();

    let (mut result, full_remote_sha) = tokio::task::spawn_blocking(move || {
        let project_dir = match resolve_project_dir() {
            Some(dir) => dir,
            None => {
                return (
                    UpdateCheckResult {
                        update_available: false,
                        can_auto_update: false,
                        local_version: local_ver_clone,
                        remote_version: None,
                        local_commit: None,
                        remote_commit: None,
                        branch: "main".to_string(),
                        project_dir: None,
                        release_url: None,
                        error: None,
                    },
                    None,
                );
            }
        };

        let project_dir_str = Some(project_dir.to_string_lossy().to_string());
        let local_sha = match git_stdout(&project_dir, &["rev-parse", "HEAD"]) {
            Ok(s) if !s.is_empty() => s,
            Ok(_) | Err(_) => {
                return (
                    UpdateCheckResult {
                        update_available: false,
                        can_auto_update: false,
                        local_version: local_ver_clone,
                        remote_version: None,
                        local_commit: None,
                        remote_commit: None,
                        branch: "main".to_string(),
                        project_dir: project_dir_str,
                        release_url: None,
                        error: Some("Commit locale non rilevato.".to_string()),
                    },
                    None,
                );
            }
        };

        let raw_branch = git_stdout(&project_dir, &["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap_or_else(|_| "main".to_string());
        let branch = if raw_branch.is_empty() || raw_branch == "HEAD" {
            "main".to_string()
        } else {
            raw_branch
        };

        let refspec = format!("refs/heads/{}", branch);
        let remote_out = git_stdout(&project_dir, &["ls-remote", "origin", &refspec]).or_else(
            |_| git_stdout(&project_dir, &["ls-remote", "origin", "refs/heads/main"]),
        );

        let remote_sha = match remote_out {
            Ok(text) => text
                .split_whitespace()
                .next()
                .map(str::to_string)
                .unwrap_or_default(),
            Err(err) => {
                return (
                    UpdateCheckResult {
                        update_available: false,
                        can_auto_update: true,
                        local_version: local_ver_clone,
                        remote_version: None,
                        local_commit: Some(short_sha(&local_sha)),
                        remote_commit: None,
                        branch,
                        project_dir: project_dir_str,
                        release_url: None,
                        error: Some(err),
                    },
                    None,
                );
            }
        };

        if remote_sha.is_empty() {
            return (
                UpdateCheckResult {
                    update_available: false,
                    can_auto_update: true,
                    local_version: local_ver_clone,
                    remote_version: None,
                    local_commit: Some(short_sha(&local_sha)),
                    remote_commit: None,
                    branch,
                    project_dir: project_dir_str,
                    release_url: None,
                    error: Some("Ref remoto non trovato.".to_string()),
                },
                None,
            );
        }

        let update_available = if remote_sha == local_sha {
            false
        } else {
            // Evita falsi alert se il repo locale ha commit avanti rispetto a origin
            match silent_command("git")
                .args(["merge-base", "--is-ancestor", &remote_sha, "HEAD"])
                .current_dir(&project_dir)
                .status()
            {
                Ok(status) => !status.success(),
                Err(_) => true,
            }
        };

        (
            UpdateCheckResult {
                update_available,
                can_auto_update: true,
                local_version: local_ver_clone,
                remote_version: None,
                local_commit: Some(short_sha(&local_sha)),
                remote_commit: Some(short_sha(&remote_sha)),
                branch,
                project_dir: project_dir_str,
                release_url: None,
                error: None,
            },
            if update_available {
                Some(remote_sha)
            } else {
                None
            },
        )
    })
    .await
    .map_err(|e| format!("Errore controllo aggiornamento: {}", e))?;

    if result.update_available {
        if let Some(sha) = full_remote_sha {
            let pkg_url = format!(
                "https://raw.githubusercontent.com/willmartAQE/SyndicateAI/{}/package.json",
                sha
            );
            if let Ok(resp) = state
                .http_client
                .get(&pkg_url)
                .timeout(Duration::from_secs(3))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(ver) = json.get("version").and_then(|v| v.as_str()) {
                            let trimmed = ver.trim();
                            if !trimmed.is_empty() {
                                result.remote_version = Some(trimmed.to_string());
                            }
                        }
                    }
                }
            }
        }
    } else if !result.can_auto_update && result.project_dir.is_none() {
        // Fallback per installer nativi (.exe / .dmg / .pkg / .rpm / .deb / .AppImage) senza clone Git
        if let Some(meta) = fetch_latest_github_release(&state.http_client).await {
            if is_newer_semver(&meta.version, &result.local_version) {
                result.update_available = true;
                result.remote_version = Some(meta.version);
                result.release_url = Some(meta.html_url);
                result.can_auto_update = meta.asset_download_url.is_some();
            }
        }
    }

    Ok(result)
}

/// Apre un URL HTTPS/HTTP esterno nel browser predefinito di sistema.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("URL esterno non valido.".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Impossibile aprire il browser: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Impossibile aprire il browser: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        silent_command("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("Impossibile aprire il browser: {}", e))?;
    }

    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn sh_quote(val: &str) -> String {
    format!("'{}'", val.replace('\'', "'\\''"))
}

#[cfg(target_os = "windows")]
fn ps_quote(val: &str) -> String {
    format!("'{}'", val.replace('\'', "''"))
}

#[cfg(target_os = "linux")]
fn find_linux_executable(name: &str) -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for sys_dir in ["/usr/bin", "/usr/local/bin", "/bin"] {
        let candidate = Path::new(sys_dir).join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Avvia uno script bash di aggiornamento dentro un emulatore di terminale desktop su Linux
/// (ptyxis, kgx, gnome-terminal, konsole, xfce4-terminal, ecc.) con fallback in background.
#[cfg(target_os = "linux")]
fn spawn_linux_terminal_script(script_path: &Path) -> Result<(), String> {
    use std::os::unix::process::CommandExt;

    let script_str = script_path.to_string_lossy().to_string();
    let terminals: &[(&str, &[&str])] = &[
        ("ptyxis", &["--", "bash"]),
        ("kgx", &["--", "bash"]),
        ("gnome-terminal", &["--", "bash"]),
        ("konsole", &["-e", "bash"]),
        ("xfce4-terminal", &["-x", "bash"]),
        ("mate-terminal", &["-x", "bash"]),
        ("alacritty", &["-e", "bash"]),
        ("kitty", &["bash"]),
        ("wezterm", &["start", "--", "bash"]),
        ("x-terminal-emulator", &["-e", "bash"]),
        ("xterm", &["-e", "bash"]),
    ];

    for (term, args) in terminals {
        if let Some(term_bin) = find_linux_executable(term) {
            let mut cmd = Command::new(term_bin);
            cmd.args(*args)
                .arg(&script_str)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0);
            if cmd.spawn().is_ok() {
                return Ok(());
            }
        }
    }

    let mut cmd = Command::new("/usr/bin/env");
    cmd.arg("bash")
        .arg(&script_str)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    cmd.spawn()
        .map_err(|e| format!("Impossibile avviare lo script di aggiornamento Linux: {}", e))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn resolve_powershell_bin() -> String {
    let sys_ps = PathBuf::from(
        std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string()),
    )
    .join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    if sys_ps.is_file() {
        return sys_ps.to_string_lossy().to_string();
    }
    "powershell.exe".to_string()
}

#[cfg(target_os = "macos")]
fn resolve_current_macos_app_bundle() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        for ancestor in exe_path.ancestors() {
            if ancestor
                .extension()
                .and_then(|s| s.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("app"))
                .unwrap_or(false)
            {
                return ancestor.to_path_buf();
            }
        }
    }
    PathBuf::from("/Applications/Syndicate AI.app")
}

async fn download_release_asset_to_file(
    client: &reqwest::Client,
    url: &str,
    dest_path: &Path,
) -> Result<u64, String> {
    use tokio::io::AsyncWriteExt;

    if let Some(parent) = dest_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Impossibile creare cartella aggiornamenti: {}", e))?;
    }

    let resp = client
        .get(url)
        .header("User-Agent", "SyndicateAI-Updater")
        .timeout(Duration::from_secs(300))
        .send()
        .await
        .map_err(|e| format!("Download aggiornamento fallito: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Download aggiornamento HTTP {}.", resp.status()));
    }

    let tmp_path = dest_path.with_extension("part");
    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| format!("Impossibile salvare il file di aggiornamento: {}", e))?;

    let mut total_bytes: u64 = 0;
    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Errore lettura stream download: {}", e))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Errore scrittura file aggiornamento: {}", e))?;
        total_bytes += chunk.len() as u64;
    }
    file.flush()
        .await
        .map_err(|e| format!("Errore flush file aggiornamento: {}", e))?;
    drop(file);

    // Verifica minima (evita file HTML vuoti o risposte troncate)
    if total_bytes < 1024 * 1024 {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err("File installer scaricato incompleto o non valido.".to_string());
    }

    tokio::fs::rename(&tmp_path, dest_path)
        .await
        .map_err(|e| format!("Impossibile finalizzare il file di aggiornamento: {}", e))?;
    Ok(total_bytes)
}

async fn trigger_standalone_installer_update(
    app: AppHandle,
    client: &reqwest::Client,
) -> Result<String, String> {
    let meta = fetch_latest_github_release(client)
        .await
        .ok_or_else(|| "Impossibile recuperare l'ultima release da GitHub.".to_string())?;
    let local_version = env!("CARGO_PKG_VERSION");
    if !is_newer_semver(&meta.version, local_version) {
        return Err("L'applicazione e' gia' all'ultima versione disponibile.".to_string());
    }

    let (asset_name, download_url) = match (meta.asset_name, meta.asset_download_url) {
        (Some(name), Some(url)) => (name, url),
        _ => {
            return Err("Nessun installer compatibile trovato nella Release GitHub.".to_string());
        }
    };

    let home_dir = resolve_home_dir().ok_or_else(|| {
        "Cartella home utente non rilevata per scaricare l'aggiornamento.".to_string()
    })?;
    let helper_dir = home_dir.join(".synd-ai");
    let safe_name = Path::new(&asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("syndicate-update");
    let installer_path = helper_dir.join("updates").join(safe_name);

    download_release_asset_to_file(client, &download_url, &installer_path).await?;

    let pid = std::process::id();

    #[cfg(target_os = "macos")]
    {
        let target_app = resolve_current_macos_app_bundle();
        let script_path = helper_dir.join("run-installer-update.sh");
        let log_path = helper_dir.join("update.log");
        let dmg_q = sh_quote(&installer_path.to_string_lossy());
        let app_q = sh_quote(&target_app.to_string_lossy());
        let log_q = sh_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"#!/usr/bin/env bash
trap '' HUP
exec >>{log_q} 2>&1 </dev/null

echo "=================================================="
echo "[Syndicate AI] Aggiornamento standalone DMG: $(date)"

osascript -e 'display notification "Installazione nuova versione in corso..." with title "Syndicate AI — Aggiornamento"' >/dev/null 2>&1 || true

for _ in $(seq 1 60); do
  if ! kill -0 {pid} 2>/dev/null; then
    break
  fi
  sleep 0.25
done
sleep 0.4

DMG_PATH={dmg_q}
TARGET_APP={app_q}
MOUNT_DIR="$(mktemp -d /tmp/synd-ai-dmg.XXXXXX)"

if hdiutil attach "$DMG_PATH" -nobrowse -quiet -mountpoint "$MOUNT_DIR"; then
  SRC_APP="$MOUNT_DIR/Syndicate AI.app"
  if [ -d "$SRC_APP" ]; then
    STAGE_APP="${{TARGET_APP}}.new.$$"
    BACKUP_APP="${{TARGET_APP}}.prev.$$"
    rm -rf "$STAGE_APP" "$BACKUP_APP"
    if ditto "$SRC_APP" "$STAGE_APP" 2>/dev/null; then
      if mv "$TARGET_APP" "$BACKUP_APP" 2>/dev/null && mv "$STAGE_APP" "$TARGET_APP" 2>/dev/null; then
        rm -rf "$BACKUP_APP" 2>/dev/null || true
        echo "[Syndicate AI] Sostituzione bundle completata senza privilegi extra."
      else
        [ -d "$BACKUP_APP" ] && [ ! -d "$TARGET_APP" ] && mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
        rm -rf "$STAGE_APP" 2>/dev/null || true
        osascript -e "do shell script \"rm -rf '$TARGET_APP' && ditto '$SRC_APP' '$TARGET_APP'\" with administrator privileges" || true
      fi
    else
      rm -rf "$STAGE_APP" 2>/dev/null || true
      osascript -e "do shell script \"rm -rf '$TARGET_APP' && ditto '$SRC_APP' '$TARGET_APP'\" with administrator privileges" || true
    fi
    xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
  fi
  hdiutil detach "$MOUNT_DIR" -quiet || hdiutil detach "$MOUNT_DIR" -force -quiet || true
fi

rmdir "$MOUNT_DIR" 2>/dev/null || true
rm -f "$DMG_PATH" 2>/dev/null || true
open "$TARGET_APP"
"#,
            log_q = log_q,
            pid = pid,
            dmg_q = dmg_q,
            app_q = app_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;
        let mut perms = std::fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        Command::new("/usr/bin/env")
            .arg("bash")
            .arg(&script_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Impossibile avviare script DMG updater: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_else(|| {
                PathBuf::from(
                    std::env::var("LOCALAPPDATA")
                        .unwrap_or_else(|_| home_dir.to_string_lossy().to_string()),
                )
                .join("Syndicate AI")
            });
        let script_path = helper_dir.join("run-installer-update.ps1");
        let log_path = helper_dir.join("update.log");
        let setup_q = ps_quote(&installer_path.to_string_lossy());
        let dir_q = ps_quote(&exe_dir.to_string_lossy());
        let log_q = ps_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"$ErrorActionPreference = 'Continue'
try {{ Start-Transcript -Path {log_q} -Append | Out-Null }} catch {{}}
Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Syndicate AI - Installazione aggiornamento" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

Wait-Process -Id {pid} -Timeout 15 -ErrorAction SilentlyContinue
Get-Process -Name 'synd-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 1200

$setupExe = {setup_q}
$installDir = {dir_q}
if ($setupExe -match '\.msi$') {{
  $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$setupExe`"", '/passive', 'REINSTALLMODE=amus') -Wait -PassThru
  if ($proc.ExitCode -ne 0) {{
    Write-Host "Installer MSI terminato con codice $($proc.ExitCode); avvio modalita' interattiva..." -ForegroundColor Yellow
    Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$setupExe`"") -Wait
  }}
}} else {{
  $proc = Start-Process -FilePath $setupExe -ArgumentList @('/S', "/D=$installDir") -Wait -PassThru
  if ($proc.ExitCode -ne 0) {{
    Write-Host "Installer terminato con codice $($proc.ExitCode); avvio modalita' interattiva..." -ForegroundColor Yellow
    Start-Process -FilePath $setupExe -Wait
  }}
}}

Remove-Item -Force -ErrorAction SilentlyContinue $setupExe

$candidates = @(
  (Join-Path $installDir 'synd-ai.exe'),
  (Join-Path $env:LOCALAPPDATA 'Syndicate AI\synd-ai.exe'),
  (Join-Path $env:ProgramFiles 'Syndicate AI\synd-ai.exe')
)
foreach ($exe in $candidates) {{
  if ($exe -and (Test-Path $exe)) {{
    Start-Process -FilePath $exe
    break
  }}
}}
try {{ Stop-Transcript | Out-Null }} catch {{}}
"#,
            log_q = log_q,
            pid = pid,
            setup_q = setup_q,
            dir_q = dir_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;

        let ps_bin = resolve_powershell_bin();
        Command::new(&ps_bin)
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Normal",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(0x00000010)
            .spawn()
            .map_err(|e| format!("Impossibile avviare installer updater: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        let current_exe_str = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "/usr/bin/synd-ai".to_string());
        let appimage_target = std::env::var("APPIMAGE").unwrap_or_default();
        let script_path = helper_dir.join("run-installer-update.sh");
        let log_path = helper_dir.join("update.log");
        let pkg_q = sh_quote(&installer_path.to_string_lossy());
        let appimage_q = sh_quote(&appimage_target);
        let exe_q = sh_quote(&current_exe_str);
        let log_q = sh_quote(&log_path.to_string_lossy());
        let ver_q = sh_quote(&meta.version);

        let script = format!(
            r#"#!/usr/bin/env bash
trap '' HUP
if [ ! -t 0 ]; then
  exec >>{log_q} 2>&1 </dev/null
fi

echo "=================================================="
echo "  Syndicate AI - Aggiornamento v"{ver_q}
echo "=================================================="
echo "Attendo chiusura di Syndicate AI (PID {pid})..."

for _ in $(seq 1 60); do
  if ! kill -0 {pid} 2>/dev/null; then
    break
  fi
  sleep 0.25
done
sleep 0.4

PKG_PATH={pkg_q}
APPIMAGE_TARGET={appimage_q}
CURRENT_EXE={exe_q}
LOG_PATH={log_q}
UPDATE_OK=0

run_priv() {{
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif [ -t 0 ]; then
    sudo "$@"
  elif command -v pkexec >/dev/null 2>&1; then
    pkexec "$@"
  else
    sudo -n "$@"
  fi
}}

case "$PKG_PATH" in
  *.AppImage)
    if [ -z "$APPIMAGE_TARGET" ]; then
      echo "Percorso APPIMAGE di destinazione mancante." | tee -a "$LOG_PATH"
    else
      echo "Sostituzione AppImage: $APPIMAGE_TARGET" | tee -a "$LOG_PATH"
      chmod +x "$PKG_PATH" && mv -f "$PKG_PATH" "$APPIMAGE_TARGET" && UPDATE_OK=1
    fi
    ;;
  *.rpm)
    echo "Installazione pacchetto RPM ($PKG_PATH)..." | tee -a "$LOG_PATH"
    if command -v dnf >/dev/null 2>&1; then
      run_priv dnf upgrade -y "$PKG_PATH" || run_priv dnf install -y "$PKG_PATH" || run_priv rpm -Uvh --replacepkgs "$PKG_PATH"
      [ $? -eq 0 ] && UPDATE_OK=1
    elif command -v zypper >/dev/null 2>&1; then
      run_priv zypper --non-interactive install --allow-unsigned-rpm "$PKG_PATH" && UPDATE_OK=1
    elif command -v yum >/dev/null 2>&1; then
      run_priv yum localinstall -y "$PKG_PATH" || run_priv rpm -Uvh --replacepkgs "$PKG_PATH"
      [ $? -eq 0 ] && UPDATE_OK=1
    else
      run_priv rpm -Uvh --replacepkgs "$PKG_PATH" && UPDATE_OK=1
    fi
    ;;
  *.deb)
    echo "Installazione pacchetto DEB ($PKG_PATH)..." | tee -a "$LOG_PATH"
    if command -v apt-get >/dev/null 2>&1; then
      run_priv apt-get install -y "$PKG_PATH" || run_priv dpkg -i "$PKG_PATH"
      [ $? -eq 0 ] && UPDATE_OK=1
    else
      run_priv dpkg -i "$PKG_PATH" && UPDATE_OK=1
    fi
    ;;
  *)
    echo "Formato pacchetto non riconosciuto: $PKG_PATH" | tee -a "$LOG_PATH"
    ;;
esac

if [ "$UPDATE_OK" -ne 1 ]; then
  echo "Aggiornamento non completato automaticamente. Log: $LOG_PATH" | tee -a "$LOG_PATH"
  if [ -t 0 ]; then
    read -r -p "Premi Invio per chiudere..." _
  fi
fi

if [ "$UPDATE_OK" -eq 1 ] && [ "${{PKG_PATH%.AppImage}}" = "$PKG_PATH" ]; then
  rm -f "$PKG_PATH" 2>/dev/null || true
fi

LAUNCH_BIN=""
if [ -n "$APPIMAGE_TARGET" ] && [ -x "$APPIMAGE_TARGET" ]; then
  LAUNCH_BIN="$APPIMAGE_TARGET"
elif [ -x "$CURRENT_EXE" ]; then
  LAUNCH_BIN="$CURRENT_EXE"
elif command -v synd-ai >/dev/null 2>&1; then
  LAUNCH_BIN="$(command -v synd-ai)"
fi

if [ -n "$LAUNCH_BIN" ]; then
  echo "Riavvio Syndicate AI ($LAUNCH_BIN)..."
  export WEBKIT_DISABLE_DMABUF_RENDERER="${{WEBKIT_DISABLE_DMABUF_RENDERER:-1}}"
  setsid "$LAUNCH_BIN" >/dev/null 2>&1 </dev/null &
  sleep 1
fi
"#,
            log_q = log_q,
            ver_q = ver_q,
            pid = pid,
            pkg_q = pkg_q,
            appimage_q = appimage_q,
            exe_q = exe_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;
        let mut perms = std::fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        spawn_linux_terminal_script(&script_path)?;
    }

    let app_handle = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        app_handle.exit(0);
    });

    Ok(format!(
        "Aggiornamento v{} scaricato; riavvio in corso...",
        meta.version
    ))
}

/// Lancia lo script scollegato di auto-aggiornamento (`git pull` + `--build` da repo Git,
/// oppure download/installazione diretta dell'installer GitHub Releases) e chiude l'app.
#[tauri::command]
async fn trigger_app_update(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let project_dir = match resolve_project_dir() {
        Some(dir) => dir,
        None => return trigger_standalone_installer_update(app, &state.http_client).await,
    };

    let home_dir = resolve_home_dir().ok_or_else(|| {
        "Cartella home utente non rilevata per scrivere lo script di aggiornamento.".to_string()
    })?;

    let helper_dir = home_dir.join(".synd-ai");
    std::fs::create_dir_all(&helper_dir)
        .map_err(|e| format!("Impossibile creare ~/.synd-ai: {}", e))?;

    let raw_branch = git_stdout(&project_dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_else(|_| "main".to_string());
    let branch = if raw_branch.is_empty() || raw_branch == "HEAD" {
        "main".to_string()
    } else {
        raw_branch
    };

    let pid = std::process::id();
    let node_dir = std::env::var("SYNDICATE_NODE_DIR").unwrap_or_default();

    #[cfg(not(target_os = "windows"))]
    {
        let script_path = helper_dir.join("run-update.sh");
        let log_path = helper_dir.join("update.log");
        let project_q = sh_quote(&project_dir.to_string_lossy());
        let branch_q = sh_quote(&branch);
        let node_q = sh_quote(&node_dir);
        let log_q = sh_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"#!/usr/bin/env bash
trap '' HUP
if [ "$(uname -s)" != "Linux" ] || [ ! -t 0 ]; then
  exec >>{log_q} 2>&1 </dev/null
fi

echo "=================================================="
echo "[Syndicate AI] Avvio auto-aggiornamento: $(date)"

NODE_DIR={node_q}
if [ -n "$NODE_DIR" ]; then
  export PATH="$NODE_DIR:$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
else
  export PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
fi

if [ "$(uname -s)" = "Darwin" ]; then
  osascript -e 'display notification "Scaricamento e ricompilazione in corso (~1 min)..." with title "Syndicate AI — Aggiornamento"' >/dev/null 2>&1 || true
elif command -v notify-send >/dev/null 2>&1; then
  notify-send "Syndicate AI" "Aggiornamento e ricompilazione in corso..." >/dev/null 2>&1 || true
fi

for _ in $(seq 1 60); do
  if ! kill -0 {pid} 2>/dev/null; then
    break
  fi
  sleep 0.25
done
sleep 0.4

PROJECT_DIR={project_q}
BRANCH={branch_q}
cd "$PROJECT_DIR" || exit 1

if [ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]; then
  echo "[Syndicate AI] Salvataggio modifiche locali (git stash)..."
  git stash push -m "syndicate-auto-update-backup" || true
fi

OLD_HEAD=$(git rev-parse HEAD 2>/dev/null || echo "")
if git pull --ff-only origin "$BRANCH"; then
  export NODE_OPTIONS="${{NODE_OPTIONS:-}} --max-old-space-size=4096"
  CHANGED=""
  if [ -n "$OLD_HEAD" ]; then
    CHANGED=$(git diff --name-only "$OLD_HEAD" HEAD 2>/dev/null || echo "")
  fi
  if printf '%s\n' "$CHANGED" | grep -Eq '^(package\.json|package-lock\.json)$' || [ ! -d node_modules/@monaco-editor/react ] || [ ! -d node_modules/monaco-editor ]; then
    echo "[Syndicate AI] Aggiornamento dipendenze frontend..."
    npm install || true
  fi
  if printf '%s\n' "$CHANGED" | grep -Eq '^(server/package\.json|server/package-lock\.json)$' || [ ! -d server/node_modules ]; then
    echo "[Syndicate AI] Aggiornamento dipendenze server..."
    npm --prefix server install || true
  fi
  echo "[Syndicate AI] Ricompilazione app desktop (--build)..."
  npm run install:desktop -- --build || echo "[Syndicate AI] Attenzione: install:desktop -- --build ha restituito un errore."
else
  echo "[Syndicate AI] git pull --ff-only fallito; riavvio versione precedente."
fi

echo "[Syndicate AI] Riavvio applicazione..."
if [ "$(uname -s)" = "Darwin" ]; then
  if [ -d "$HOME/Desktop/Syndicate AI.app" ]; then
    open "$HOME/Desktop/Syndicate AI.app"
  elif [ -d "$PROJECT_DIR/src-tauri/target/release/bundle/macos/Syndicate AI.app" ]; then
    open "$PROJECT_DIR/src-tauri/target/release/bundle/macos/Syndicate AI.app"
  elif [ -x "$PROJECT_DIR/src-tauri/target/release/synd-ai" ]; then
    nohup "$PROJECT_DIR/src-tauri/target/release/synd-ai" >/dev/null 2>&1 &
  fi
else
  if [ -x "$HOME/.synd-ai/synd-ai-launch.sh" ]; then
    nohup "$HOME/.synd-ai/synd-ai-launch.sh" >/dev/null 2>&1 &
  elif [ -x "$PROJECT_DIR/src-tauri/target/release/synd-ai" ]; then
    export WEBKIT_DISABLE_DMABUF_RENDERER="${{WEBKIT_DISABLE_DMABUF_RENDERER:-1}}"
    nohup "$PROJECT_DIR/src-tauri/target/release/synd-ai" >/dev/null 2>&1 &
  fi
fi
"#,
            log_q = log_q,
            node_q = node_q,
            pid = pid,
            project_q = project_q,
            branch_q = branch_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;
        let mut perms = std::fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        #[cfg(target_os = "linux")]
        {
            spawn_linux_terminal_script(&script_path)?;
        }
        #[cfg(not(target_os = "linux"))]
        {
            Command::new("/usr/bin/env")
                .arg("bash")
                .arg(&script_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Impossibile avviare lo script di aggiornamento: {}", e))?;
        }
    }

    #[cfg(target_os = "windows")]
    {
        let script_path = helper_dir.join("run-update.ps1");
        let log_path = helper_dir.join("update.log");
        let project_q = ps_quote(&project_dir.to_string_lossy());
        let branch_q = ps_quote(&branch);
        let node_q = ps_quote(&node_dir);
        let log_q = ps_quote(&log_path.to_string_lossy());

        let script = format!(
            r#"$ErrorActionPreference = 'Continue'
try {{ Start-Transcript -Path {log_q} -Append | Out-Null }} catch {{}}
Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Syndicate AI - Aggiornamento automatico" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

$nodeDir = {node_q}
$extraPaths = @()
if ($nodeDir -and (Test-Path $nodeDir)) {{ $extraPaths += $nodeDir }}
if (Test-Path 'C:\Program Files\nodejs') {{ $extraPaths += 'C:\Program Files\nodejs' }}
if (Test-Path "$env:LOCALAPPDATA\Programs\nodejs") {{ $extraPaths += "$env:LOCALAPPDATA\Programs\nodejs" }}
if (Test-Path "$env:USERPROFILE\.cargo\bin") {{ $extraPaths += "$env:USERPROFILE\.cargo\bin" }}
if (Test-Path 'C:\Program Files\Git\cmd') {{ $extraPaths += 'C:\Program Files\Git\cmd' }}
if ($extraPaths.Count -gt 0) {{
  $env:Path = ($extraPaths -join ';') + ';' + $env:Path
}}

Write-Host "Attendo chiusura di Syndicate AI (PID {pid})..." -ForegroundColor Yellow
Wait-Process -Id {pid} -Timeout 15 -ErrorAction SilentlyContinue
Get-Process -Name 'synd-ai' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 1500

$projectDir = {project_q}
$branch = {branch_q}
$env:SYNDICATE_PROJECT_DIR = $projectDir
if ($nodeDir) {{ $env:SYNDICATE_NODE_DIR = $nodeDir }}
$env:NODE_OPTIONS = '--max-old-space-size=4096'
Set-Location $projectDir

$npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
if (-not $npmCmd) {{ $npmCmd = 'npm.cmd' }}

$updateOk = $false
$dirty = (git status --porcelain --untracked-files=no 2>$null | Out-String).Trim()
if ($dirty) {{
  Write-Host "Salvataggio modifiche locali temporanee (git stash)..." -ForegroundColor Yellow
  git stash push -m "syndicate-auto-update-backup"
}}

$oldHead = (git rev-parse HEAD 2>$null | Out-String).Trim()
Write-Host "Scaricamento aggiornamenti da origin/$branch..." -ForegroundColor Cyan
git pull --ff-only origin $branch
if ($LASTEXITCODE -eq 0) {{
  $changed = ''
  if ($oldHead) {{
    $changed = (git diff --name-only $oldHead HEAD 2>$null | Out-String)
  }}
  $needsRootInstall = ($changed -match '(?m)^(package\.json|package-lock\.json)\r?$') -or -not (Test-Path 'node_modules\@monaco-editor\react') -or -not (Test-Path 'node_modules\monaco-editor')
  if ($needsRootInstall) {{
    Write-Host "Aggiornamento dipendenze frontend..." -ForegroundColor Cyan
    & $npmCmd install
    if ($LASTEXITCODE -ne 0) {{
      Write-Host "Errore durante npm install (exit code $LASTEXITCODE)." -ForegroundColor Red
    }}
  }}
  $needsServerInstall = ($changed -match '(?m)^(server/package\.json|server/package-lock\.json)\r?$') -or -not (Test-Path 'server\node_modules')
  if ($needsServerInstall) {{
    Write-Host "Aggiornamento dipendenze server..." -ForegroundColor Cyan
    & $npmCmd --prefix server install
  }}
  Write-Host "Ricompilazione applicazione desktop (puo' richiedere 1-3 minuti)..." -ForegroundColor Cyan
  & $npmCmd run install:desktop -- --build
  if ($LASTEXITCODE -eq 0) {{
    $updateOk = $true
  }} else {{
    Write-Host "Errore durante install:desktop -- --build (exit code $LASTEXITCODE)." -ForegroundColor Red
  }}
}} else {{
  Write-Host "git pull --ff-only non riuscito (exit code $LASTEXITCODE); riavvio la versione attuale." -ForegroundColor Red
}}

if (-not $updateOk) {{
  Write-Host "Log completo: {log_q}" -ForegroundColor Yellow
  Start-Sleep -Seconds 12
}}

$releaseExe = Join-Path $projectDir 'src-tauri\target\release\synd-ai.exe'
$vbsLauncher = Join-Path $env:USERPROFILE '.synd-ai\synd-ai-launch.vbs'
Write-Host "Riavvio Syndicate AI..." -ForegroundColor Green
try {{ Stop-Transcript | Out-Null }} catch {{}}
if (Test-Path $releaseExe) {{
  Start-Process -FilePath $releaseExe -WorkingDirectory $projectDir
}} elseif (Test-Path $vbsLauncher) {{
  Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbsLauncher`""
}}
"#,
            log_q = log_q,
            node_q = node_q,
            pid = pid,
            project_q = project_q,
            branch_q = branch_q,
        );

        std::fs::write(&script_path, script)
            .map_err(|e| format!("Impossibile scrivere {}: {}", script_path.display(), e))?;

        let ps_bin = resolve_powershell_bin();
        Command::new(&ps_bin)
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Normal",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(0x00000010) // CREATE_NEW_CONSOLE: mostra il terminale con output live
            .spawn()
            .map_err(|e| format!("Impossibile avviare PowerShell per l'aggiornamento: {}", e))?;
    }

    let app_for_exit = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        app_for_exit.exit(0);
    });

    Ok("Aggiornamento avviato.".to_string())
}

/// Apre il dialogo nativo "Salva con nome" per salvare il codice generato nella cartella scelta dall'utente.
#[tauri::command]
async fn save_code_file(
    app: AppHandle,
    content: String,
    default_filename: String,
) -> Result<Option<String>, String> {
    let safe_name = if default_filename.trim().is_empty() {
        "synd_ai_snippet.txt".to_string()
    } else {
        default_filename.trim().to_string()
    };

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&safe_name)
        .save_file(move |file_path| {
            let _ = tx.send(file_path);
        });

    let selected = rx.await.map_err(|_| "Finestra di salvataggio interrotta.".to_string())?;
    let Some(file_path) = selected else {
        return Ok(None);
    };

    let path_buf = file_path
        .into_path()
        .map_err(|e| format!("Percorso di salvataggio non valido: {}", e))?;

    std::fs::write(&path_buf, content.as_bytes())
        .map_err(|e| format!("Impossibile scrivere il file: {}", e))?;

    Ok(Some(path_buf.to_string_lossy().to_string()))
}

fn display_name_for_model(model_id: &str) -> String {
    match model_id {
        "deepseek-coder-v2:16b" => "DeepSeek-Coder-V2:Lite".to_string(),
        "qwen2.5-coder:14b" => "Qwen 2.5 Coder:14b".to_string(),
        "qwen2.5-coder:7b" => "Qwen 2.5 Coder:7b".to_string(),
        "qwen2.5-coder:3b" => "Qwen 2.5 Coder:3b".to_string(),
        "starcoder2:3b" => "StarCoder2:3b".to_string(),
        other => other.to_string(),
    }
}

/// Analizza le specifiche hardware locali e seleziona automaticamente il miglior motore AI per il Vibe Coding.
/// Sui Mac Apple Silicon da' priorita' alla RAM unificata rispetto alla stima VRAM.
fn recommend_engine(specs: &HardwareSpecs) -> EngineRecommendation {
    let os_lower = specs.os.to_lowercase();
    let gpu_lower = specs
        .gpu_name
        .as_deref()
        .unwrap_or("")
        .to_lowercase();
    let cpu_lower = specs.cpu_model.to_lowercase();

    let is_apple_silicon = (os_lower.contains("mac") || os_lower.contains("darwin"))
        && (gpu_lower.contains("apple") || cpu_lower.contains("apple"));

    let hardware_summary = if is_apple_silicon {
        format!(
            "Apple Silicon · {:.1} GB Unified RAM",
            specs.ram_gb
        )
    } else if let Some(ref gpu) = specs.gpu_name {
        if specs.gpu_vram_gb > 0.0 {
            format!(
                "{} · {:.1} GB VRAM · {:.1} GB RAM",
                gpu, specs.gpu_vram_gb, specs.ram_gb
            )
        } else {
            format!("{} · {:.1} GB RAM", gpu, specs.ram_gb)
        }
    } else {
        format!(
            "CPU Only ({} core) · {:.1} GB RAM",
            specs.cpu_cores, specs.ram_gb
        )
    };

    let (profile, is_pro_node) = if is_apple_silicon {
        if specs.ram_gb >= 64.0 {
            ("pro", true)
        } else if specs.ram_gb >= 32.0 {
            ("performance", false)
        } else if specs.ram_gb >= 16.0 {
            ("balanced", false)
        } else {
            ("light", false)
        }
    } else if specs.gpu_vram_gb >= 24.0 || specs.ram_gb >= 64.0 {
        ("pro", true)
    } else if specs.gpu_vram_gb >= 12.0 {
        ("performance", false)
    } else if specs.gpu_vram_gb >= 8.0 || (specs.ram_gb >= 16.0 && specs.gpu_vram_gb > 0.0) {
        ("balanced", false)
    } else {
        ("light", false)
    };

    match profile {
        "pro" => EngineRecommendation {
            model_id: "deepseek-coder-v2:16b".to_string(),
            display_name: "DeepSeek-Coder-V2:Lite".to_string(),
            rationale_it: "MoE (~2.4B attivi/token): massima intelligenza, ragionamento complesso e architettura multi-file."
                .to_string(),
            rationale_en: "MoE (~2.4B active/token): peak coding intelligence, deep reasoning, and complex multi-file tasks."
                .to_string(),
            estimated_size_gb: 16.0,
            estimated_size_label: "~16 GB".to_string(),
            tier_profile: "pro".to_string(),
            is_pro_node,
            is_apple_silicon,
            hardware_summary,
            estimated_tok_per_sec: estimate_decode_tok_per_sec(specs, 16.0, true, is_apple_silicon),
        },
        "performance" => EngineRecommendation {
            model_id: "qwen2.5-coder:14b".to_string(),
            display_name: "Qwen 2.5 Coder:14b".to_string(),
            rationale_it: "Alta precisione in Agent Mode, patch chirurgiche e ragionamento multi-file interamente in VRAM."
                .to_string(),
            rationale_en: "High coding precision for Agent Mode, surgical patches, and multi-file edits inside VRAM."
                .to_string(),
            estimated_size_gb: 9.0,
            estimated_size_label: "~9.0 GB".to_string(),
            tier_profile: "performance".to_string(),
            is_pro_node,
            is_apple_silicon,
            hardware_summary,
            estimated_tok_per_sec: estimate_decode_tok_per_sec(specs, 9.0, false, is_apple_silicon),
        },
        "balanced" => EngineRecommendation {
            model_id: "qwen2.5-coder:7b".to_string(),
            display_name: "Qwen 2.5 Coder:7b".to_string(),
            rationale_it: "Miglior bilanciamento velocità/qualità per il Vibe Coding quotidiano."
                .to_string(),
            rationale_en: "Best speed-to-quality balance for everyday Vibe Coding."
                .to_string(),
            estimated_size_gb: 4.7,
            estimated_size_label: "~4.7 GB".to_string(),
            tier_profile: "balanced".to_string(),
            is_pro_node,
            is_apple_silicon,
            hardware_summary,
            estimated_tok_per_sec: estimate_decode_tok_per_sec(specs, 4.7, false, is_apple_silicon),
        },
        _ => EngineRecommendation {
            model_id: "qwen2.5-coder:3b".to_string(),
            display_name: "Qwen 2.5 Coder:3b".to_string(),
            rationale_it: "Leggero, instruct e reattivo: compatibile con Agent Mode su CPU o RAM ridotta."
                .to_string(),
            rationale_en: "Lightweight instruct model: fast and Agent-compatible on CPU or compact RAM."
                .to_string(),
            estimated_size_gb: 1.9,
            estimated_size_label: "~1.9 GB".to_string(),
            tier_profile: "light".to_string(),
            is_pro_node,
            is_apple_silicon,
            hardware_summary,
            estimated_tok_per_sec: estimate_decode_tok_per_sec(specs, 1.9, false, is_apple_silicon),
        },
    }
}

/// Ritorna il motore AI consigliato automaticamente in base all'hardware locale.
#[tauri::command]
fn get_engine_recommendation() -> EngineRecommendation {
    let specs = collect_hardware_specs();
    recommend_engine(&specs)
}

/// Richiede l'annullamento del download modello in corso.
#[tauri::command]
fn cancel_model_install(state: State<'_, AppState>) {
    state.cancel_model_install.store(true, Ordering::SeqCst);
}

/// Scarica e attiva un modello Ollama in streaming emettendo eventi `engine-install-progress` con velocita' MB/s.
#[tauri::command]
async fn install_recommended_model(
    app: AppHandle,
    state: State<'_, AppState>,
    model_name: Option<String>,
    ollama_url: Option<String>,
) -> Result<EngineInstallResult, String> {
    state.cancel_model_install.store(false, Ordering::SeqCst);

    let target_model = model_name
        .map(|s| normalize_pull_model_name(&s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let specs = collect_hardware_specs();
            recommend_engine(&specs).model_id
        });
    let display_name = display_name_for_model(&target_model);

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let url = format!("{}/api/pull", endpoint);
    let body = serde_json::json!({
        "name": target_model,
        "stream": true
    });

    let _ = app.emit(
        "engine-install-progress",
        EngineInstallProgress {
            model_id: target_model.clone(),
            status: "pulling manifest".to_string(),
            completed_bytes: 0,
            total_bytes: 0,
            percent: 0.0,
            speed_mbps: 0.0,
            done: false,
        },
    );

    let response = state
        .http_client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|_| {
            "Ollama non e' raggiungibile. Scaricalo da https://ollama.com/download e avvialo."
                .to_string()
        })?;

    if !response.status().is_success() {
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        return Err(format!("Errore download Ollama (HTTP {}): {}", status, err_body));
    }

    let mut stream = response.bytes_stream();
    let mut line_buffer = String::new();
    let mut last_status = String::from("starting");
    let mut last_completed: u64 = 0;
    let mut last_total: u64 = 0;
    let mut last_sample_time = Instant::now();
    let mut last_sample_bytes: u64 = 0;
    let mut smoothed_mbps: f64 = 0.0;
    let mut last_emit_time = Instant::now();

    while let Some(chunk_res) = stream.next().await {
        if state.cancel_model_install.load(Ordering::SeqCst) {
            return Err("Download del modello annullato dall'utente.".to_string());
        }

        let chunk = chunk_res
            .map_err(|e| format!("Connessione interrotta durante il download Ollama: {}", e))?;
        let chunk_str = String::from_utf8_lossy(&chunk);
        line_buffer.push_str(&chunk_str);

        while let Some(newline_idx) = line_buffer.find('\n') {
            let line = line_buffer[..newline_idx].trim().to_string();
            line_buffer.drain(..=newline_idx);
            if line.is_empty() {
                continue;
            }

            if let Ok(parsed) = serde_json::from_str::<OllamaPullChunk>(&line) {
                if let Some(err) = parsed.error {
                    return Err(format!("Errore Ollama: {}", err));
                }

                let status_text = parsed
                    .status
                    .unwrap_or_else(|| last_status.clone());
                let completed = parsed.completed.unwrap_or(last_completed);
                let total = parsed.total.unwrap_or(last_total);

                // Se cambia layer, resetta il riferimento dei byte per il calcolo velocita'
                if completed < last_sample_bytes {
                    last_sample_bytes = completed;
                    last_sample_time = Instant::now();
                }

                let elapsed = last_sample_time.elapsed().as_secs_f64();
                if elapsed >= 0.25 && completed >= last_sample_bytes {
                    let delta_bytes = (completed - last_sample_bytes) as f64;
                    let instant_mbps = (delta_bytes / (1024.0 * 1024.0)) / elapsed;
                    smoothed_mbps = if smoothed_mbps == 0.0 {
                        instant_mbps
                    } else {
                        smoothed_mbps * 0.6 + instant_mbps * 0.4
                    };
                    last_sample_bytes = completed;
                    last_sample_time = Instant::now();
                }

                let percent = if total > 0 {
                    ((completed as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
                } else if status_text.eq_ignore_ascii_case("success") {
                    100.0
                } else {
                    0.0
                };

                let status_changed = status_text != last_status;
                let is_done = status_text.eq_ignore_ascii_case("success");
                last_status = status_text.clone();
                last_completed = completed;
                last_total = total;

                if status_changed || is_done || last_emit_time.elapsed() >= Duration::from_millis(120)
                {
                    last_emit_time = Instant::now();
                    let _ = app.emit(
                        "engine-install-progress",
                        EngineInstallProgress {
                            model_id: target_model.clone(),
                            status: status_text,
                            completed_bytes: completed,
                            total_bytes: total,
                            percent: (percent * 10.0).round() / 10.0,
                            speed_mbps: (smoothed_mbps * 100.0).round() / 100.0,
                            done: is_done,
                        },
                    );
                }
            }
        }
    }

    if state.cancel_model_install.load(Ordering::SeqCst) {
        return Err("Download del modello annullato dall'utente.".to_string());
    }

    let _ = app.emit(
        "engine-install-progress",
        EngineInstallProgress {
            model_id: target_model.clone(),
            status: "success".to_string(),
            completed_bytes: last_total.max(last_completed),
            total_bytes: last_total.max(last_completed),
            percent: 100.0,
            speed_mbps: (smoothed_mbps * 100.0).round() / 100.0,
            done: true,
        },
    );

    Ok(EngineInstallResult {
        model_id: target_model,
        display_name: display_name.clone(),
        success: true,
        message: format!("{} installato e attivato.", display_name),
    })
}

fn main() {
    #[cfg(target_os = "linux")]
    {
        // Evita la finestra bianca di WebKitGTK 4.1 su Fedora/Wayland (DMA-BUF compositing)
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }

    let app_state = AppState {
        http_client: reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(20))
            .tcp_keepalive(Duration::from_secs(15))
            .build()
            .expect("Impossibile inizializzare il client HTTP reqwest"),
        is_sharing: Arc::new(AtomicBool::new(false)),
        cancel_generation: Arc::new(AtomicBool::new(false)),
        cancel_model_install: Arc::new(AtomicBool::new(false)),
        worker_cancellations: Arc::new(Mutex::new(HashMap::new())),
        node_id: Arc::new(Mutex::new(None)),
        auth_token: Arc::new(Mutex::new(None)),
        server_url: Arc::new(Mutex::new(DEFAULT_SERVER_URL.to_string())),
        sharing_task_id: Arc::new(AtomicU64::new(0)),
        agent: agent::AgentState::new(),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .on_window_event(|_window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                llama_runtime::stop_managed_llama_server();
                voice_runtime::stop_managed_voice_server();
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_ollama_status,
            ensure_ollama_running,
            install_ollama,
            list_models,
            generate_code,
            cancel_generation,
            execute_worker_task,
            cancel_worker_job,
            save_code_file,
            get_hardware_specs,
            get_engine_recommendation,
            install_recommended_model,
            cancel_model_install,
            start_sharing_mode,
            stop_sharing_mode,
            sync_auth_token,
            check_app_update,
            trigger_app_update,
            open_external_url,
            agent::pick_project_folder,
            agent::open_project_folder,
            agent::get_project_tree,
            agent::read_file,
            agent::write_file,
            agent::delete_file,
            agent::create_directory,
            agent::init_git_if_needed,
            agent::create_checkpoint,
            agent::get_diff_since_checkpoint,
            agent::rollback_to_checkpoint,
            agent::accept_changes,
            agent::run_terminal_command,
            agent::get_command_output,
            agent::build_project_context,
            agent::run_parallel_cpu_validation,
            agent::search_in_files,
            read_dropped_attachment,
            external_links::fetch_external_links,
            external_links::search_external_context,
            rag::index_project_rag,
            rag::query_project_rag,
            rag::get_rag_status,
            rag::clear_project_rag,
            context_index::ctx_search,
            context_index::ctx_stats,
            context_index::ctx_clear,
            context_index::ctx_index_text,
            trainer::check_trainer_environment,
            trainer::install_trainer_dependencies,
            trainer::get_project_dataset_stats,
            trainer::append_dataset_examples,
            trainer::export_project_dataset,
            trainer::run_local_lora_training,
            trainer::execute_worker_training_job,
            trainer::cancel_training_job,
            trainer::save_remote_lora_adapter,
            trainer::list_saved_adapters,
            trainer::merge_lora_adapter_to_ollama,
            lan_mesh::announce_lan_beacon,
            lan_mesh::get_lan_peers,
            llama_runtime::pick_gguf_model,
            llama_runtime::launch_gguf_model,
            llama_runtime::stop_llama_server,
            voice_runtime::get_voice_dictation_status,
            voice_runtime::ensure_voice_dictation_ready,
            voice_runtime::stop_voice_dictation_server,
            voice_runtime::cancel_voice_dictation_install
        ])
        .run(tauri::generate_context!())
        .expect("Errore fatale durante l'avvio di Syndicate AI");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_specs(
        os: &str,
        cpu_model: &str,
        ram_gb: f64,
        gpu_name: Option<&str>,
        gpu_vram_gb: f64,
    ) -> HardwareSpecs {
        HardwareSpecs {
            cpu_model: cpu_model.to_string(),
            cpu_cores: 8,
            ram_gb,
            gpu_name: gpu_name.map(|s| s.to_string()),
            gpu_vram_gb,
            gpu_count: 1,
            measured_cpu_gflops: 120.0,
            measured_ram_bw_gbs: 48.0,
            estimated_gpu_tflops: 1.0,
            estimated_total_tflops: 1.12,
            os: os.to_string(),
            node_label: "SYND-Node".to_string(),
        }
    }

    #[test]
    fn recommends_deepseek_v2_lite_for_pro_vram_gpu() {
        let specs = mock_specs(
            "Linux 6.8",
            "AMD Ryzen 9 7950X",
            32.0,
            Some("NVIDIA GeForce RTX 4090"),
            24.0,
        );
        let rec = recommend_engine(&specs);
        assert_eq!(rec.model_id, "deepseek-coder-v2:16b");
        assert_eq!(rec.display_name, "DeepSeek-Coder-V2:Lite");
        assert!(rec.is_pro_node);
        assert!(!rec.is_apple_silicon);
    }

    #[test]
    fn prioritizes_unified_ram_on_apple_silicon_64gb() {
        let specs = mock_specs(
            "Darwin 15.1",
            "Apple M2 Max",
            64.0,
            Some("Apple M2 Max"),
            48.0,
        );
        let rec = recommend_engine(&specs);
        assert_eq!(rec.model_id, "deepseek-coder-v2:16b");
        assert!(rec.is_pro_node);
        assert!(rec.is_apple_silicon);
    }

    #[test]
    fn prioritizes_unified_ram_on_apple_silicon_16gb() {
        let specs = mock_specs(
            "macOS 15.0",
            "Apple M2",
            16.0,
            Some("Apple M2"),
            1.5,
        );
        let rec = recommend_engine(&specs);
        assert_eq!(rec.model_id, "qwen2.5-coder:7b");
        assert_eq!(rec.display_name, "Qwen 2.5 Coder:7b");
        assert!(!rec.is_pro_node);
        assert!(rec.is_apple_silicon);
    }

    #[test]
    fn prioritizes_unified_ram_on_apple_silicon_32gb() {
        let specs = mock_specs(
            "Darwin 15.1",
            "Apple M3 Pro",
            32.0,
            Some("Apple M3 Pro"),
            24.0,
        );
        let rec = recommend_engine(&specs);
        assert_eq!(rec.model_id, "qwen2.5-coder:14b");
        assert_eq!(rec.display_name, "Qwen 2.5 Coder:14b");
        assert_eq!(rec.tier_profile, "performance");
        assert!(!rec.is_pro_node);
        assert!(rec.is_apple_silicon);
    }

    #[test]
    fn recommends_qwen_14b_for_12gb_vram_gpu() {
        let specs = mock_specs(
            "Windows 11",
            "Intel Core i7-13700K",
            32.0,
            Some("NVIDIA GeForce RTX 4070"),
            12.0,
        );
        let rec = recommend_engine(&specs);
        assert_eq!(rec.model_id, "qwen2.5-coder:14b");
        assert_eq!(rec.tier_profile, "performance");
        assert!(!rec.is_pro_node);
    }

    #[test]
    fn recommends_qwen_7b_for_8gb_dedicated_gpu() {
        let specs = mock_specs(
            "Windows 11",
            "Intel Core i7-13700K",
            16.0,
            Some("NVIDIA GeForce RTX 4060"),
            8.0,
        );
        let rec = recommend_engine(&specs);
        assert_eq!(rec.model_id, "qwen2.5-coder:7b");
        assert!(!rec.is_pro_node);
    }

    #[test]
    fn recommends_qwen_3b_for_cpu_only_or_low_ram() {
        let cpu_only_16 = mock_specs("Linux 6.6", "Intel Core i5", 16.0, None, 0.0);
        let rec_cpu = recommend_engine(&cpu_only_16);
        assert_eq!(rec_cpu.model_id, "qwen2.5-coder:3b");
        assert_eq!(rec_cpu.display_name, "Qwen 2.5 Coder:3b");

        let low_ram_mac = mock_specs("Darwin 14.5", "Apple M1", 8.0, Some("Apple M1"), 6.0);
        let rec_mac = recommend_engine(&low_ram_mac);
        assert_eq!(rec_mac.model_id, "qwen2.5-coder:3b");
        assert!(rec_mac.is_apple_silicon);
    }

    #[test]
    fn estimates_bandwidth_bound_tok_per_sec_for_moe_and_dense() {
        let gpu_pro = mock_specs(
            "Linux 6.8",
            "AMD Ryzen 9 7950X",
            32.0,
            Some("NVIDIA GeForce RTX 4090"),
            24.0,
        );
        let moe_tps = estimate_decode_tok_per_sec(&gpu_pro, 16.0, true, false);
        let dense_tps = estimate_decode_tok_per_sec(&gpu_pro, 16.0, false, false);
        assert!(moe_tps > dense_tps * 3.0);

        let cpu_only = mock_specs("Linux 6.8", "Intel Core i5", 16.0, None, 0.0);
        let cpu_tps = estimate_decode_tok_per_sec(&cpu_only, 4.7, false, false);
        assert!(cpu_tps > 4.0 && cpu_tps < moe_tps);
    }

    #[test]
    fn selects_matching_release_installer_asset_for_platform() {
        let release_json = serde_json::json!({
            "assets": [
                {
                    "name": "Syndicate.AI_0.1.22_aarch64.dmg",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_aarch64.dmg"
                },
                {
                    "name": "Syndicate.AI_0.1.22_x64.dmg",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_x64.dmg"
                },
                {
                    "name": "Syndicate.AI_0.1.22_x64-setup.exe",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_x64-setup.exe"
                },
                {
                    "name": "Syndicate.AI_0.1.22_x64_en-US.msi",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_x64_en-US.msi"
                },
                {
                    "name": "Syndicate.AI-0.1.22-1.x86_64.rpm",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI-0.1.22-1.x86_64.rpm"
                },
                {
                    "name": "Syndicate.AI_0.1.22_amd64.deb",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_amd64.deb"
                },
                {
                    "name": "Syndicate.AI_0.1.22_amd64.AppImage",
                    "browser_download_url": "https://github.com/willmartAQE/SyndicateAI/releases/download/v0.1.22/Syndicate.AI_0.1.22_amd64.AppImage"
                }
            ]
        });

        let mac_arm = select_release_installer_asset_for(
            &release_json,
            "macos",
            "aarch64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Nsis,
        )
        .expect("macOS arm64 DMG should match");
        assert_eq!(mac_arm.0, "Syndicate.AI_0.1.22_aarch64.dmg");

        let mac_x64 = select_release_installer_asset_for(
            &release_json,
            "macos",
            "x86_64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Nsis,
        )
        .expect("macOS x64 DMG should match");
        assert_eq!(mac_x64.0, "Syndicate.AI_0.1.22_x64.dmg");

        let win_nsis = select_release_installer_asset_for(
            &release_json,
            "windows",
            "x86_64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Nsis,
        )
        .expect("Windows x64 NSIS exe should match");
        assert_eq!(win_nsis.0, "Syndicate.AI_0.1.22_x64-setup.exe");

        let win_msi = select_release_installer_asset_for(
            &release_json,
            "windows",
            "aarch64",
            LinuxPackageKind::Unknown,
            WindowsInstallKind::Msi,
        )
        .expect("Windows MSI fallback should match on x64/arm64");
        assert_eq!(win_msi.0, "Syndicate.AI_0.1.22_x64_en-US.msi");

        let linux_rpm = select_release_installer_asset_for(
            &release_json,
            "linux",
            "x86_64",
            LinuxPackageKind::Rpm,
            WindowsInstallKind::Nsis,
        )
        .expect("Fedora/RPM Linux should match .rpm");
        assert_eq!(linux_rpm.0, "Syndicate.AI-0.1.22-1.x86_64.rpm");

        let linux_deb = select_release_installer_asset_for(
            &release_json,
            "linux",
            "x86_64",
            LinuxPackageKind::Deb,
            WindowsInstallKind::Nsis,
        )
        .expect("Debian/Ubuntu Linux should match .deb");
        assert_eq!(linux_deb.0, "Syndicate.AI_0.1.22_amd64.deb");

        let linux_appimage = select_release_installer_asset_for(
            &release_json,
            "linux",
            "x86_64",
            LinuxPackageKind::AppImage,
            WindowsInstallKind::Nsis,
        )
        .expect("Linux AppImage should match when APPIMAGE env is present");
        assert_eq!(linux_appimage.0, "Syndicate.AI_0.1.22_amd64.AppImage");
    }

    #[test]
    fn computes_dynamic_num_gpu_and_keep_alive() {
        assert_eq!(recommended_ollama_keep_alive(16.0), serde_json::json!(0));
        assert_eq!(recommended_ollama_keep_alive(6.9), serde_json::json!(0));

        // 8 GB GPU (~7.5 GB free) con StarCoder2:3b -> tutti i layer in VRAM (32)
        assert_eq!(
            compute_optimal_num_gpu(7.5, "starcoder2:3b", Some("NVIDIA RTX 5060 Ti")),
            Some(32)
        );
        // 8 GB GPU (~7.2 GB free) con Gemma4:12b -> offload parziale sicuro con 1 GB margine
        assert_eq!(
            compute_optimal_num_gpu(7.2, "gemma4:12b", Some("NVIDIA RTX 5060 Ti")),
            Some(29)
        );
        // Q3_K_M usa ~0.76x layer footprint rispetto a Q4 -> piu' layer in VRAM
        let q4_layers =
            compute_optimal_num_gpu(4.0, "qwen2.5-coder:7b", Some("RTX")).unwrap_or(0);
        let q3_layers =
            compute_optimal_num_gpu(4.0, "qwen2.5-coder:7b-instruct-q3_K_M", Some("RTX"))
                .unwrap_or(0);
        assert!(q3_layers > q4_layers);

        // CPU-only -> None
        assert_eq!(compute_optimal_num_gpu(0.0, "starcoder2:3b", None), None);
    }

    #[test]
    fn ollama_body_disables_thinking_and_recovers_fenced_blocks() {
        let body = build_ollama_generate_body(
            "qwen3.5:4b",
            "Scrivi funzione Rust",
            "System prompt",
            0.2,
            1536,
            2048,
            None,
        );
        assert_eq!(body.get("think"), Some(&serde_json::json!(false)));
        assert_eq!(body.get("keep_alive"), Some(&serde_json::json!("10m")));
        assert!(body.get("images").is_none());
        assert_eq!(body["options"]["repeat_penalty"], serde_json::json!(1.1));
        assert_eq!(body["options"]["repeat_last_n"], serde_json::json!(128));

        let prose_body = build_ollama_generate_body_with_opts(
            "qwen2.5:7b",
            "Scrivi capitolo 1",
            "System prompt",
            0.62,
            2048,
            4096,
            None,
            false,
            true,
            serde_json::json!("10m"),
            Some(1.16),
            Some(256),
        );
        assert_eq!(prose_body["options"]["repeat_penalty"], serde_json::json!(1.16));
        assert_eq!(prose_body["options"]["repeat_last_n"], serde_json::json!(256));

        let worker_body = build_ollama_worker_generate_body(
            "qwen3.5:4b",
            "Scrivi funzione Rust",
            "System prompt",
            0.2,
            1536,
            2048,
            None,
        );
        assert_eq!(worker_body.get("keep_alive"), Some(&serde_json::json!(0)));

        let img_list = vec!["AQID".to_string()];
        let body_with_img = build_ollama_generate_body(
            "qwen3.5:4b",
            "Descrivi immagine",
            "System prompt",
            0.2,
            1024,
            2048,
            Some(&img_list),
        );
        assert_eq!(
            body_with_img.get("images"),
            Some(&serde_json::json!(["AQID"]))
        );

        let recovered = recover_code_from_thinking(
            "",
            "Thinking Process:\n```rust\nfn sum_csv() {}\n```\nDone.",
        );
        assert_eq!(recovered, "```rust\nfn sum_csv() {}\n```");
        assert_eq!(recover_code_from_thinking("", "Solo testo interno"), "");
        assert!(!has_visible_content("```\n\n```\n```rust\n   \n```"));
        assert!(has_visible_content("```rust\nfn main() {}\n```"));
        assert_eq!(encode_base64(b"Man"), "TWFu");
        assert_eq!(encode_base64(b"Ma"), "TWE=");
        assert_eq!(encode_base64(b"M"), "TQ==");
    }

    #[test]
    fn parses_single_identical_and_mixed_multi_gpu_nvidia_smi_csv() {
        let single = "NVIDIA GeForce RTX 5060 Ti, 8151\n";
        assert_eq!(
            parse_nvidia_smi_csv(single),
            Some(("NVIDIA GeForce RTX 5060 Ti".to_string(), 7.96, 1))
        );

        let quad = "\
NVIDIA GeForce RTX 4090, 24576
NVIDIA GeForce RTX 4090, 24576
NVIDIA GeForce RTX 4090, 24576
NVIDIA GeForce RTX 4090, 24576
";
        assert_eq!(
            parse_nvidia_smi_csv(quad),
            Some(("4× NVIDIA GeForce RTX 4090".to_string(), 96.0, 4))
        );

        let mixed = "\
NVIDIA GeForce RTX 4090, 24576
NVIDIA GeForce RTX 3090, 24576
bad line without vram, NaN
";
        assert_eq!(
            parse_nvidia_smi_csv(mixed),
            Some(("NVIDIA GeForce RTX 4090 + 1 GPU".to_string(), 48.0, 2))
        );

        assert_eq!(parse_nvidia_smi_csv(""), None);
    }

    #[test]
    fn keeps_multi_gpu_tflops_linear_and_parses_openai_sse() {
        let tflops_single = estimate_gpu_tflops(Some("NVIDIA GeForce RTX 4090"), 24.0);
        let tflops_quad = estimate_gpu_tflops(Some("4× NVIDIA GeForce RTX 4090"), 96.0);
        assert!((tflops_quad - tflops_single * 4.0).abs() < 0.05);

        assert_eq!(
            extract_openai_sse_delta(
                r#"data: {"choices":[{"delta":{"content":"Ciao "},"finish_reason":null}]}"#
            )
            .unwrap(),
            Some(("Ciao ".to_string(), false))
        );
        assert_eq!(
            extract_openai_sse_delta("data: [DONE]").unwrap(),
            Some((String::new(), true))
        );
        assert_eq!(extract_openai_sse_delta(": keepalive").unwrap(), None);
    }

    #[test]
    fn suppresses_transient_heartbeat_network_errors_until_consecutive_threshold() {
        assert!(!should_emit_heartbeat_network_error(1));
        assert!(!should_emit_heartbeat_network_error(2));
        assert!(should_emit_heartbeat_network_error(3));
        assert!(!should_emit_heartbeat_network_error(4));
        assert!(!should_emit_heartbeat_network_error(8));
        assert!(should_emit_heartbeat_network_error(9));

        // Verifica margine KV cache crescente su contesti lunghi
        let layers_4k = compute_optimal_num_gpu_for_ctx(6.0, "qwen2.5-coder:7b", Some("RTX 5060"), 4096).unwrap();
        let layers_16k = compute_optimal_num_gpu_for_ctx(6.0, "qwen2.5-coder:7b", Some("RTX 5060"), 16384).unwrap();
        assert!(layers_16k < layers_4k);
    }

    #[test]
    fn streaming_loop_brake_catches_long_prose_and_thinking_without_false_positives() {
        // 1. Paragrafo lungo (>= 500 byte, es. 01_intro.md) ripetuto 3 volte di fila -> tagliato a 1 copia
        let para = "Il viaggiatore si ferma sul sentiero di montagna e osserva la valle coperta dalla nebbia mattutina, chiedendosi se il vento di tramontana riuscirà a diradare le nubi prima del tramonto, mentre il suono lontano delle campane scandisce l'attesa.\n\n";
        assert!(para.len() > 240);
        let loop_prose = format!("Introduzione iniziale.\n\n{para}{para}{para}");
        let cut = detect_repetitive_loop(&loop_prose).expect("should detect 3x multi-sentence prose loop");
        assert_eq!(&loop_prose[..cut], format!("Introduzione iniziale.\n\n{para}"));

        // 2. Separatori markdown ripetuti 3x NON devono attivare falsi positivi
        let sep = "========================================================================\n".repeat(4);
        assert_eq!(detect_repetitive_loop(&sep), None);

        // 3. Tabella / codice ripetuto esattamente 3x sotto 160 byte non scatta alla 3a copia
        let row = "| Voce Standard A | 120.00 EUR | Stato OK | Note verifica completa |\n";
        assert!(row.len() >= 64 && row.len() < 160);
        assert_eq!(detect_repetitive_loop(&row.repeat(3)), None);
        // Ma alla 4a copia identica scatta il Loop Brake
        let cut4 = detect_repetitive_loop(&row.repeat(4)).expect("should catch 4x identical line loop");
        assert_eq!(&row.repeat(4)[..cut4], row);

        // 4. Loop nella fase di ragionamento <think>
        let think_step = "Wait, let me re-verify whether step 2 handles empty input properly.\n";
        let thinking = format!("Analisi iniziale.\n{}", think_step.repeat(3));
        let think_cut = detect_thinking_loop(&thinking).expect("should detect thinking loop at 3 copies");
        assert_eq!(&thinking[..think_cut], format!("Analisi iniziale.\n{think_step}"));
    }

    #[test]
    fn structured_format_and_hf_uri_normalization_work_for_ollama_and_openai() {
        let schema = serde_json::json!({
            "type": "object",
            "properties": { "explanation": { "type": "string" } },
            "required": ["explanation"]
        });

        let mut ollama_body = serde_json::json!({ "model": "qwen2.5-coder:7b", "prompt": "Plan" });
        apply_structured_format(&mut ollama_body, "ollama", Some(&schema));
        assert_eq!(ollama_body["format"], schema);
        let relaxed_ollama = build_relaxed_structured_body(&ollama_body, "ollama");
        assert_eq!(relaxed_ollama["format"], serde_json::json!("json"));

        let mut openai_body = serde_json::json!({ "model": "qwen2.5", "messages": [] });
        apply_structured_format(&mut openai_body, "openai", Some(&schema));
        assert_eq!(openai_body["response_format"]["type"], "json_schema");
        assert_eq!(openai_body["response_format"]["json_schema"]["strict"], true);
        let relaxed_openai = build_relaxed_structured_body(&openai_body, "openai");
        assert!(relaxed_openai.get("response_format").is_none());

        assert_eq!(
            normalize_pull_model_name("https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M"),
            "hf.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M"
        );
        assert_eq!(
            normalize_pull_model_name("huggingface://TheBloke/phi-2-GGUF"),
            "hf.co/TheBloke/phi-2-GGUF"
        );
        assert_eq!(normalize_pull_model_name("qwen2.5-coder:7b"), "qwen2.5-coder:7b");
    }
}
