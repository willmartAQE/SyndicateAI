//! Motore AI / Ollama: rilevamento hardware, raccomandazione motore, stato e
//! modelli Ollama o OpenAI-compat, install del motore consigliato e dell'app Ollama.
//!
//! Estratto da `src-tauri/src/main.rs`: qui non c'è alcuna dipendenza da Tauri.
//! Le notifiche di avanzamento sono emesse tramite il sink [`NotifyFn`] iniettato,
//! il client HTTP e la cache vengono ricevuti come parametri e lo spawn dei
//! processi passa attraverso la factory `spawn` iniettata.

use crate::net::{normalize_base_url, DEFAULT_OLLAMA_URL};
use crate::notify::NotifyFn;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};
use sysinfo::System;
use tokio::process::Command as TokioCommand;

static CACHED_CPU_GFLOPS: OnceLock<f64> = OnceLock::new();
static CACHED_RAM_BW_GBS: OnceLock<f64> = OnceLock::new();
static OLLAMA_INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaInstallProgress {
    pub stage: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

fn emit_ollama_install_progress(
    notify: &NotifyFn,
    stage: &str,
    completed_bytes: u64,
    total_bytes: u64,
) {
    let percent = if total_bytes > 0 {
        ((completed_bytes.min(total_bytes) as f64 / total_bytes as f64) * 100.0).round() as u8
    } else {
        0
    };
    let payload = OllamaInstallProgress {
        stage: stage.to_string(),
        completed_bytes,
        total_bytes,
        percent,
    };
    if let Ok(value) = serde_json::to_value(payload) {
        notify("ollama-install-progress", value);
    }
}

async fn download_ollama_installer(
    notify: &NotifyFn,
    cache_dir: &Path,
    url: &str,
    file_name: &str,
) -> Result<PathBuf, String> {
    use tokio::io::AsyncWriteExt;

    tokio::fs::create_dir_all(cache_dir)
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

    emit_ollama_install_progress(notify, "download", 0, total_bytes);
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
            emit_ollama_install_progress(notify, "download", completed_bytes, total_bytes);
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
    emit_ollama_install_progress(notify, "download", completed_bytes, total_bytes);
    Ok(file_path)
}

async fn install_ollama_platform<F>(
    notify: &NotifyFn,
    cache_dir: &Path,
    spawn: &F,
) -> Result<(), String>
where
    F: Fn(&str) -> Command,
{
    if ollama_binary_candidates().iter().any(|binary| {
        spawn(binary.as_str())
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
    }) {
        emit_ollama_install_progress(notify, "start", 0, 0);
        if spawn_local_ollama_serve(spawn) {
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
            notify,
            cache_dir,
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

        emit_ollama_install_progress(notify, "extract", 0, 0);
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
        emit_ollama_install_progress(notify, "start", 0, 0);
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
            notify,
            cache_dir,
            "https://ollama.com/download/OllamaSetup.exe",
            "OllamaSetup.exe",
        )
        .await?;
        emit_ollama_install_progress(notify, "installer", 0, 0);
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
            download_ollama_installer(notify, cache_dir, "https://ollama.com/install.sh", "ollama-install.sh")
                .await?;
        emit_ollama_install_progress(notify, "installer", 0, 0);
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

/// Installa l'app Ollama per la piattaforma corrente (rileva un'installazione
/// esistente e avvia `ollama serve`).
pub async fn install_ollama<F>(
    notify: &NotifyFn,
    cache_dir: &Path,
    spawn: &F,
) -> Result<(), String>
where
    F: Fn(&str) -> Command,
{
    if OLLAMA_INSTALL_IN_PROGRESS.swap(true, Ordering::SeqCst) {
        return Err("Installazione Ollama già in corso.".to_string());
    }
    let result = install_ollama_platform(notify, cache_dir, spawn).await;
    OLLAMA_INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
    result
}

/// Stato VRAM/CPU di un modello attualmente caricato in Ollama (/api/ps).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaLoadedModelInfo {
    pub name: String,
    pub size_bytes: u64,
    pub vram_bytes: u64,
    pub vram_percent: u8,
    pub context_length: Option<u32>,
}

fn default_ollama_backend() -> String {
    "ollama".to_string()
}

/// Stato di raggiungibilita' del servizio locale Ollama / OpenAI-compatible (vLLM / SGLang).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaStatus {
    pub running: bool,
    pub version: Option<String>,
    pub endpoint: String,
    pub error: Option<String>,
    pub loaded_models: Vec<OllamaLoadedModelInfo>,
    pub cpu_offload_active: bool,
    #[serde(default = "default_ollama_backend")]
    pub backend: String,
}

/// Metadati di un modello installato in Ollama.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaModel {
    pub name: String,
    pub size: u64,
    pub modified_at: Option<String>,
    pub family: Option<String>,
    pub parameter_size: Option<String>,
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

/// Specifiche hardware anonime rilevate sulla macchina locale per il sistema di Tiering.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareSpecs {
    pub cpu_model: String,
    pub cpu_cores: usize,
    pub ram_gb: f64,
    pub gpu_name: Option<String>,
    pub gpu_vram_gb: f64,
    #[serde(default = "default_one_usize")]
    pub gpu_count: usize,
    pub measured_cpu_gflops: f64,
    #[serde(default)]
    pub measured_ram_bw_gbs: f64,
    pub estimated_gpu_tflops: f64,
    pub estimated_total_tflops: f64,
    pub os: String,
    pub node_label: String,
}

/// Raccomandazione automatica del motore AI ottimale per l'hardware rilevato.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineRecommendation {
    pub model_id: String,
    pub display_name: String,
    pub rationale_it: String,
    pub rationale_en: String,
    pub estimated_size_gb: f64,
    pub estimated_size_label: String,
    pub tier_profile: String,
    pub is_pro_node: bool,
    pub is_apple_silicon: bool,
    pub hardware_summary: String,
    #[serde(default)]
    pub estimated_tok_per_sec: f64,
}

/// Avanzamento streaming durante il download del modello via Ollama `/api/pull`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInstallProgress {
    pub model_id: String,
    pub status: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub speed_mbps: f64,
    pub done: bool,
}

/// Risultato finale dell'installazione del motore AI consigliato.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInstallResult {
    pub model_id: String,
    pub display_name: String,
    pub success: bool,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct OllamaPullChunk {
    status: Option<String>,
    completed: Option<u64>,
    total: Option<u64>,
    error: Option<String>,
}

fn default_one_usize() -> usize {
    1
}

/// Converte una stringa tipo "16 GB" o "8192 MB" in gigabyte.
pub fn parse_vram_string_to_gb(raw: &str) -> f64 {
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

pub fn system_ram_gb() -> f64 {
    let mut sys = System::new();
    sys.refresh_memory();
    ((sys.total_memory() as f64) / 1024.0_f64.powi(3) * 100.0).round() / 100.0
}

pub fn recommended_ollama_keep_alive(_ram_gb: f64) -> serde_json::Value {
    // Scarica subito il modello dalla RAM/VRAM appena termina ogni risposta,
    // ricaricando quello più adatto all'occorrenza.
    serde_json::json!(0)
}

pub fn spawn_ollama_unload(client: reqwest::Client, endpoint: String, model: String) {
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

pub fn normalize_pull_model_name(raw: &str) -> String {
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

/// Risultato del parsing multi-GPU da CSV `nvidia-smi`: `(nomeFormattato, vramTotaleGb, numeroGpu)`.
pub fn parse_nvidia_smi_csv(stdout: &str) -> Option<(String, f64, usize)> {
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

pub fn apply_optional_bearer(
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

pub async fn detect_engine_backend(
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

/// Rileva GPU e VRAM dedicata in modo best-effort sulle principali piattaforme, sommando multi-GPU.
pub fn detect_gpu<F>(total_ram_gb: f64, spawn: &F) -> (Option<String>, f64, usize)
where
    F: Fn(&str) -> Command,
{
    // 1. Tentativo tramite nvidia-smi su tutte le GPU NVIDIA visibili (Linux / Windows)
    if let Ok(output) = spawn("nvidia-smi")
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

pub fn estimate_gpu_bandwidth_gbs(gpu_name: Option<&str>) -> f64 {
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
pub fn estimate_decode_tok_per_sec(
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
pub fn estimate_gpu_tflops(gpu_name: Option<&str>, gpu_vram_gb: f64) -> f64 {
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
pub fn collect_hardware_specs<F>(spawn: &F) -> HardwareSpecs
where
    F: Fn(&str) -> Command,
{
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
    let (gpu_name, gpu_vram_gb, gpu_count) = detect_gpu(ram_gb, spawn);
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

/// Espone al frontend le specifiche hardware rilevate sul dispositivo.
pub fn get_hardware_specs<F>(spawn: &F) -> Result<HardwareSpecs, String>
where
    F: Fn(&str) -> Command,
{
    Ok(collect_hardware_specs(spawn))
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
pub async fn check_ollama_status(
    client: &reqwest::Client,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<OllamaStatus, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let version_url = format!("{}/api/version", endpoint);

    if let Ok(resp) = client
        .get(&version_url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        if resp.status().is_success() {
            let parsed = resp.json::<OllamaVersionResponse>().await.ok();
            let (loaded_models, cpu_offload_active) = fetch_ollama_ps_info(client, &endpoint).await;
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
    if let Ok(tags_resp) = client
        .get(&tags_url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        if tags_resp.status().is_success() {
            let (loaded_models, cpu_offload_active) = fetch_ollama_ps_info(client, &endpoint).await;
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
        client.get(&v1_url).timeout(Duration::from_secs(3)),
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

fn spawn_local_ollama_serve<F>(spawn: &F) -> bool
where
    F: Fn(&str) -> Command,
{
    for bin in ollama_binary_candidates() {
        if let Ok(_child) = spawn(bin.as_str())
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
pub async fn ensure_ollama_running<F>(
    client: &reqwest::Client,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
    spawn: &F,
) -> Result<OllamaStatus, String>
where
    F: Fn(&str) -> Command,
{
    let initial = check_ollama_status(client, ollama_url.clone(), engine_api_key.clone()).await?;
    if initial.running || !is_local_engine_endpoint(&initial.endpoint) {
        return Ok(initial);
    }

    if !spawn_local_ollama_serve(spawn) {
        return Ok(initial);
    }

    for _ in 0..16 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if let Ok(status) =
            check_ollama_status(client, ollama_url.clone(), engine_api_key.clone()).await
        {
            if status.running {
                return Ok(status);
            }
        }
    }

    check_ollama_status(client, ollama_url, engine_api_key).await
}

/// Elenca i modelli disponibili su Ollama (/api/tags) oppure su backend OpenAI (/v1/models).
pub async fn list_models(
    client: &reqwest::Client,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<Vec<OllamaModel>, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let backend = detect_engine_backend(client, &endpoint, engine_api_key.as_deref()).await;

    if backend == "openai" {
        let v1_url = format!("{}/v1/models", endpoint);
        let resp = apply_optional_bearer(
            client.get(&v1_url).timeout(Duration::from_secs(5)),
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
    let resp = client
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

pub fn display_name_for_model(model_id: &str) -> String {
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
pub fn recommend_engine(specs: &HardwareSpecs) -> EngineRecommendation {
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
pub fn get_engine_recommendation<F>(spawn: &F) -> EngineRecommendation
where
    F: Fn(&str) -> Command,
{
    let specs = collect_hardware_specs(spawn);
    recommend_engine(&specs)
}

/// Richiede l'annullamento del download modello in corso.
pub fn cancel_model_install(cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>) {
    cancel_flag.store(true, Ordering::SeqCst);
}

fn emit_engine_install_progress(notify: &NotifyFn, payload: EngineInstallProgress) {
    if let Ok(value) = serde_json::to_value(payload) {
        notify("engine-install-progress", value);
    }
}

/// Scarica e attiva un modello Ollama in streaming emettendo eventi `engine-install-progress` con velocita' MB/s.
pub async fn install_recommended_model<F>(
    notify: &NotifyFn,
    client: &reqwest::Client,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
    model_name: Option<String>,
    ollama_url: Option<String>,
    spawn: &F,
) -> Result<EngineInstallResult, String>
where
    F: Fn(&str) -> Command,
{
    cancel_flag.store(false, Ordering::SeqCst);

    let target_model = model_name
        .map(|s| normalize_pull_model_name(&s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let specs = collect_hardware_specs(spawn);
            recommend_engine(&specs).model_id
        });
    let display_name = display_name_for_model(&target_model);

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let url = format!("{}/api/pull", endpoint);
    let body = serde_json::json!({
        "name": target_model,
        "stream": true
    });

    emit_engine_install_progress(
        notify,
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

    let response = client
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
        if cancel_flag.load(Ordering::SeqCst) {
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
                    emit_engine_install_progress(
                        notify,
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

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Download del modello annullato dall'utente.".to_string());
    }

    emit_engine_install_progress(
        notify,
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

// --- Costruzione dei body di richiesta e parsing dello streaming (condivisi con worker.rs) ---

/// Chunk JSON dello stream `/api/generate` di Ollama.
#[derive(Debug, Deserialize)]
pub struct OllamaGenerateChunk {
    pub response: Option<String>,
    pub thinking: Option<String>,
    pub done: Option<bool>,
    pub error: Option<String>,
    pub eval_count: Option<u64>,
}

/// Payload emesso verso il client durante l'esecuzione di un job worker remoto.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerJobChunkPayload {
    pub job_id: String,
    pub token: String,
    pub done: bool,
    pub model: String,
}

/// Risultato completo restituito al termine di un job eseguito come worker remoto.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerJobResult {
    pub job_id: String,
    pub full_response: String,
    pub tokens_generated: u64,
    pub duration_ms: u64,
    pub model: String,
}

/// Stima numero di layer e footprint per layer (GB) di un modello in base a nome/quantizzazione.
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
        if lower.contains("135m") || lower.contains("360m") {
            (16_u32, 0.025_f64)
        } else if lower.contains(":1b") || lower.contains("1.5b") || lower.contains(":2b") || lower.contains("nano") {
            (24_u32, 0.06_f64)
        } else if lower.contains(":3b") || lower.contains(":4b") || lower.contains("3b") || lower.contains("mini") {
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
pub fn compute_optimal_num_gpu(
    free_vram_gb: f64,
    model_name: &str,
    gpu_name: Option<&str>,
) -> Option<u32> {
    compute_optimal_num_gpu_for_ctx(free_vram_gb, model_name, gpu_name, 4096)
}

/// Variante di [`compute_optimal_num_gpu`] con `num_ctx` esplicito per calibrare il margine di sicurezza.
pub fn compute_optimal_num_gpu_for_ctx(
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

/// Tetto di parametri (miliardi) eseguibile interamente in VRAM a velocità piena (HATR Pillar B).
pub fn max_safe_params_fast(gpu_vram_gb: f64, ram_gb: f64) -> f64 {
    let mut max_safe: f64 = if gpu_vram_gb >= 64.0 {
        74.0
    } else if gpu_vram_gb >= 40.0 {
        36.0
    } else if gpu_vram_gb >= 20.0 {
        34.0
    } else if gpu_vram_gb >= 12.0 {
        16.0
    } else if gpu_vram_gb >= 6.5 {
        8.5
    } else if gpu_vram_gb >= 3.5 {
        4.5
    } else {
        4.2
    };

    if ram_gb >= 32.0 && (gpu_vram_gb >= 6.0 || gpu_vram_gb <= 0.0) {
        max_safe = max_safe.max(16.0);
    } else if ram_gb >= 16.0 && (gpu_vram_gb >= 4.0 || gpu_vram_gb <= 0.0) {
        max_safe = max_safe.max(8.5);
    }
    max_safe
}

/// Tetto di parametri (miliardi) eseguibile con offload parziale VRAM+RAM (HATR Pillar B, §3.2).
/// Allineato 1:1 a `maxSafeParamsUsable` in `src/utils/nodeCapability.ts`.
pub fn max_safe_params_usable(gpu_vram_gb: f64, ram_gb: f64) -> f64 {
    const RAM_OS_RESERVE_GB: f64 = 6.0;
    const RAM_OFFLOAD_FACTOR: f64 = 0.55;
    const MAX_OFFLOAD_PARAM_MULTIPLIER: f64 = 2.2;

    let fast = max_safe_params_fast(gpu_vram_gb, ram_gb);
    if ram_gb <= RAM_OS_RESERVE_GB {
        return fast;
    }

    let offload_ram_gb = (ram_gb - RAM_OS_RESERVE_GB).max(0.0) * RAM_OFFLOAD_FACTOR;
    let effective_mem_gb = gpu_vram_gb.max(0.0) + offload_ram_gb;

    let mut usable: f64 = if effective_mem_gb >= 48.0 {
        74.0
    } else if effective_mem_gb >= 22.0 {
        34.0
    } else if effective_mem_gb >= 15.0 {
        22.0
    } else if effective_mem_gb >= 10.5 {
        16.0
    } else if effective_mem_gb >= 6.5 {
        8.5
    } else if effective_mem_gb >= 5.0 {
        7.5
    } else {
        4.5
    };

    if gpu_vram_gb <= 0.0 {
        usable = usable.min(if ram_gb >= 32.0 { 16.0 } else { 8.5 });
    }
    let anti_spill_cap = ((fast * MAX_OFFLOAD_PARAM_MULTIPLIER) * 10.0).round() / 10.0;
    usable = usable.min(anti_spill_cap);
    fast.max(usable)
}

/// Calcola `num_gpu` deterministico su **VRAM totale** (non `memory.free` fluttuante) SOLO quando
/// il modello spilla fuori dalla VRAM su GPU dedicata e i layer residui entrano nella RAM di sistema.
/// Restituisce `None` quando il modello entra tutto in VRAM o su Apple Silicon (memoria unificata).
pub fn compute_partial_offload_num_gpu(
    total_vram_gb: f64,
    total_ram_gb: f64,
    model_name: &str,
    gpu_name: Option<&str>,
    num_ctx: u32,
) -> Option<u32> {
    let name = gpu_name?;
    if !total_vram_gb.is_finite() || total_vram_gb <= 0.0 {
        return None;
    }
    if name.to_ascii_lowercase().contains("apple") {
        return None;
    }
    let (total_layers, layer_gb) = estimate_model_layer_footprint(model_name);
    if total_layers == 0 || layer_gb <= 0.0 {
        return None;
    }
    let vram_layers =
        compute_optimal_num_gpu_for_ctx(total_vram_gb, model_name, Some(name), num_ctx)?;
    if vram_layers == 0 || vram_layers >= total_layers {
        return None;
    }
    let spilled_gb = ((total_layers - vram_layers) as f64) * layer_gb;
    let usable_ram_gb = (total_ram_gb - 4.0).max(0.0);
    if spilled_gb > usable_ram_gb {
        return None;
    }
    Some(vram_layers)
}

/// Inietta `options.num_gpu` nel body Ollama solo se il modello richiede offload parziale VRAM+RAM.
pub fn apply_partial_offload_num_gpu<F>(
    body: &mut serde_json::Value,
    model_name: &str,
    num_ctx: u32,
    spawn: &F,
) where
    F: Fn(&str) -> Command,
{
    let ram_gb = system_ram_gb();
    let (gpu_name, total_vram_gb, _) = detect_gpu(ram_gb, spawn);
    let Some(layers) = compute_partial_offload_num_gpu(
        total_vram_gb,
        ram_gb,
        model_name,
        gpu_name.as_deref(),
        num_ctx,
    ) else {
        return;
    };
    if let Some(opts) = body.get_mut("options").and_then(serde_json::Value::as_object_mut) {
        opts.entry("num_gpu".to_string())
            .or_insert_with(|| serde_json::json!(layers));
    }
}

/// Rileva la VRAM effettivamente libera in tempo reale (nvidia-smi `memory.free` su GPU NVIDIA,
/// altrimenti memoria unificata disponibile / VRAM rilevata).
fn detect_live_free_vram_gb(ram_gb: f64) -> (Option<String>, f64) {
    if let Ok(output) = crate::sandbox::default_spawn("nvidia-smi")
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

    let (gpu_name, total_vram_gb, _) = detect_gpu(ram_gb, &crate::sandbox::default_spawn);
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

/// Costruisce il body di `/api/generate` di Ollama con sampling e offload GPU opzionale.
pub fn build_ollama_generate_body_with_opts(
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

pub fn apply_structured_format(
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

pub fn build_relaxed_structured_body(body: &serde_json::Value, backend: &str) -> serde_json::Value {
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

/// Variante "non-worker" del body Ollama (thinking disabilitato, keep_alive "10m").
pub fn build_ollama_generate_body(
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

/// Variante "worker" del body Ollama (thinking disabilitato, keep_alive raccomandato dalla RAM locale).
pub fn build_ollama_worker_generate_body(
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
pub fn has_visible_content(text: &str) -> bool {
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
pub fn recover_code_from_thinking(full_response: &str, thinking_buffer: &str) -> String {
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

/// Estrae delta testuale / segnale `[DONE]` / errore da una riga SSE OpenAI `/v1/chat/completions`.
pub fn extract_openai_sse_delta(raw_line: &str) -> Result<Option<(String, bool)>, String> {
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

pub fn build_openai_chat_body(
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

/// Rileva se la coda del testo ripete consecutivamente lo stesso blocco fino a `max_pat` byte,
/// filtrando i separatori banali e restituendo un indice di taglio sicuro al confine UTF-8.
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
pub fn detect_repetitive_loop(text: &str) -> Option<usize> {
    find_repeated_tail_loop(text, 64, 4096, 4, 160, 256)
}

/// Loop Brake dedicato al canale <think> dei modelli reasoning:
/// soglia piu' reattiva (3 copie su blocchi >= 32 byte, minimo 96 byte totali, fino a 2048 byte).
pub fn detect_thinking_loop(thinking: &str) -> Option<usize> {
    find_repeated_tail_loop(thinking, 32, 2048, 3, 32, 96)
}

pub fn friendly_ollama_http_error(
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
    fn keeps_multi_gpu_tflops_linear() {
        let tflops_single = estimate_gpu_tflops(Some("NVIDIA GeForce RTX 4090"), 24.0);
        let tflops_quad = estimate_gpu_tflops(Some("4× NVIDIA GeForce RTX 4090"), 96.0);
        assert!((tflops_quad - tflops_single * 4.0).abs() < 0.05);
    }

    #[test]
    fn recommended_ollama_keep_alive_returns_zero() {
        assert_eq!(recommended_ollama_keep_alive(16.0), serde_json::json!(0));
        assert_eq!(recommended_ollama_keep_alive(6.9), serde_json::json!(0));
    }

    #[test]
    fn normalize_pull_model_name_rewrites_huggingface_uris() {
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

    #[test]
    fn max_safe_params_fast_and_usable_match_pillar_b_hierarchy() {
        // Tier B target spec §3.2: 6GB VRAM + 16GB RAM -> fast 8.5B, usable 16B (>= 14B Q4)
        assert_eq!(max_safe_params_fast(6.0, 16.0), 8.5);
        assert_eq!(max_safe_params_usable(6.0, 16.0), 16.0);

        // Tier C: 4GB VRAM + 8GB RAM -> fast 4.5B, usable 7.5B
        assert_eq!(max_safe_params_fast(4.0, 8.0), 4.5);
        assert_eq!(max_safe_params_usable(4.0, 8.0), 7.5);

        // Cap anti-spill patologico: 3GB VRAM + 64GB RAM non sblocca 34B
        let capped = max_safe_params_usable(3.0, 64.0);
        assert!(capped >= max_safe_params_fast(3.0, 64.0) && capped <= 9.5);
    }

    #[test]
    fn compute_partial_offload_num_gpu_sets_layers_only_when_model_spills_vram() {
        // Modello che entra tutto in VRAM -> None (lascia lo scheduler full-GPU nativo di Ollama)
        assert_eq!(
            compute_partial_offload_num_gpu(
                8.0,
                16.0,
                "starcoder2:3b",
                Some("NVIDIA GeForce RTX 4060"),
                4096,
            ),
            None
        );

        // Tier B (6GB VRAM + 16GB RAM) con 14B Q4 (42 layer * 0.21 GB) -> offload parziale deterministico
        let layers = compute_partial_offload_num_gpu(
            6.0,
            16.0,
            "qwen2.5-coder:14b",
            Some("NVIDIA GeForce RTX 3060"),
            4096,
        );
        assert_eq!(layers, Some(23));

        // RAM insufficiente per accogliere i layer spillati di un 70B -> None
        assert_eq!(
            compute_partial_offload_num_gpu(
                6.0,
                8.0,
                "llama3.1:70b",
                Some("NVIDIA GeForce RTX 3060"),
                4096,
            ),
            None
        );

        // Apple Silicon (memoria unificata Metal) -> None
        assert_eq!(
            compute_partial_offload_num_gpu(
                12.0,
                16.0,
                "qwen2.5-coder:14b",
                Some("Apple M2"),
                4096,
            ),
            None
        );
    }
}
