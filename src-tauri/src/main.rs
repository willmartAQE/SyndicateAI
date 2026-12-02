#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::hint::black_box;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use sysinfo::System;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

const DEFAULT_OLLAMA_URL: &str = "http://localhost:11434";
const DEFAULT_SERVER_URL: &str = "http://localhost:3001";
const HEARTBEAT_INTERVAL_SECS: u64 = 5;
static CACHED_CPU_GFLOPS: OnceLock<f64> = OnceLock::new();

/// Stato condiviso dell'applicazione gestito da Tauri.
struct AppState {
    http_client: reqwest::Client,
    is_sharing: Arc<AtomicBool>,
    cancel_generation: Arc<AtomicBool>,
    worker_cancellations: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    node_id: Arc<Mutex<Option<String>>>,
    auth_token: Arc<Mutex<Option<String>>>,
    server_url: Arc<Mutex<String>>,
    /// Contatore incrementale usato per terminare in modo sicuro i vecchi task di heartbeat.
    sharing_task_id: Arc<AtomicU64>,
}

/// Stato di raggiungibilita' del servizio locale Ollama.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OllamaStatus {
    running: bool,
    version: Option<String>,
    endpoint: String,
    error: Option<String>,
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
    measured_cpu_gflops: f64,
    estimated_gpu_tflops: f64,
    estimated_total_tflops: f64,
    os: String,
    node_label: String,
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

/// Rileva GPU e VRAM dedicata in modo best-effort sulle principali piattaforme.
fn detect_gpu(total_ram_gb: f64) -> (Option<String>, f64) {
    // 1. Tentativo tramite nvidia-smi (Linux / Windows con GPU NVIDIA)
    if let Ok(output) = Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if let Some(first_line) = stdout.lines().next() {
                let parts: Vec<&str> = first_line.split(',').collect();
                if !parts.is_empty() {
                    let gpu_name = parts[0].trim().to_string();
                    let vram_mb = parts
                        .get(1)
                        .and_then(|s| s.trim().parse::<f64>().ok())
                        .unwrap_or(0.0);
                    let vram_gb = (vram_mb / 1024.0 * 100.0).round() / 100.0;
                    if !gpu_name.is_empty() {
                        return (Some(gpu_name), vram_gb);
                    }
                }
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
                                return (model, vram_gb);
                            }
                        }
                    }
                }
            }
        }
    }

    (None, 0.0)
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
    let (gpu_name, gpu_vram_gb) = detect_gpu(ram_gb);
    let measured_cpu_gflops = run_cpu_gflops_benchmark(cpu_cores);
    let estimated_gpu_tflops = estimate_gpu_tflops(gpu_name.as_deref(), gpu_vram_gb);
    let estimated_total_tflops =
        (((measured_cpu_gflops / 1000.0) + estimated_gpu_tflops) * 100.0).round() / 100.0;

    HardwareSpecs {
        cpu_model,
        cpu_cores,
        ram_gb,
        gpu_name,
        gpu_vram_gb,
        measured_cpu_gflops,
        estimated_gpu_tflops,
        estimated_total_tflops,
        os,
        node_label,
    }
}

/// Verifica se il demone locale di Ollama risponde e ritorna la versione installata.
#[tauri::command]
async fn check_ollama_status(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
) -> Result<OllamaStatus, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let version_url = format!("{}/api/version", endpoint);

    match state
        .http_client
        .get(&version_url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            let parsed = resp.json::<OllamaVersionResponse>().await.ok();
            Ok(OllamaStatus {
                running: true,
                version: parsed.map(|v| v.version),
                endpoint,
                error: None,
            })
        }
        Ok(resp) => {
            // Fallback su /api/tags per compatibilita' con versioni precedenti di Ollama
            let tags_url = format!("{}/api/tags", endpoint);
            if let Ok(tags_resp) = state
                .http_client
                .get(&tags_url)
                .timeout(Duration::from_secs(3))
                .send()
                .await
            {
                if tags_resp.status().is_success() {
                    return Ok(OllamaStatus {
                        running: true,
                        version: None,
                        endpoint,
                        error: None,
                    });
                }
            }

            Ok(OllamaStatus {
                running: false,
                version: None,
                endpoint,
                error: Some(format!("Ollama ha risposto con stato HTTP {}", resp.status())),
            })
        }
        Err(_) => Ok(OllamaStatus {
            running: false,
            version: None,
            endpoint,
            error: Some(
                "Ollama non rilevato in locale. Assicurati che sia installato e avviato."
                    .to_string(),
            ),
        }),
    }
}

/// Elenca i modelli locali disponibili su Ollama.
#[tauri::command]
async fn list_models(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
) -> Result<Vec<OllamaModel>, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let url = format!("{}/api/tags", endpoint);

    let resp = state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|_| {
            "Impossibile contattare Ollama su http://localhost:11434. Avvia Ollama e riprova."
                .to_string()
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

/// Rileva se la coda del testo ripete 3 volte di fila lo stesso blocco (>= 64 byte) per bloccare loop infiniti.
fn detect_repetitive_loop(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let max_pat = (len / 3).min(240);
    for pat_len in 64..=max_pat {
        let s3 = &bytes[len - pat_len..len];
        let s2 = &bytes[len - 2 * pat_len..len - pat_len];
        let s1 = &bytes[len - 3 * pat_len..len - 2 * pat_len];
        if s3 == s2 && s2 == s1 {
            // Restituisce il taglio sicuro al confine UTF-8 piu' vicino
            let mut cut = len - pat_len;
            while cut > 0 && !text.is_char_boundary(cut) {
                cut -= 1;
            }
            return Some(cut);
        }
    }
    None
}

/// Interrompe immediatamente la generazione Ollama in corso.
#[tauri::command]
fn cancel_generation(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_generation.store(true, Ordering::SeqCst);
    Ok(())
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
    emit_stream: Option<bool>,
) -> Result<String, String> {
    state.cancel_generation.store(false, Ordering::SeqCst);

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let url = format!("{}/api/generate", endpoint);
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
                "You are Synd AI, an ultra-concise expert coding assistant. Output clean, bug-free code inside fenced markdown blocks first, followed by at most 2 concise sentences in {}.",
                explanation_lang
            )
        });

    let resolved_temp = temperature.unwrap_or(0.2);
    let resolved_max_tokens = max_tokens.unwrap_or(1024);
    let should_emit = emit_stream.unwrap_or(true);

    // Mantiene il modello caldo in RAM (keep_alive) e limita contesto/ripetizioni per latenza minima
    let body = serde_json::json!({
        "model": target_model,
        "prompt": prompt,
        "system": system_prompt,
        "stream": true,
        "keep_alive": "10m",
        "options": {
            "temperature": resolved_temp,
            "top_p": 0.9,
            "repeat_penalty": 1.12,
            "num_ctx": 4096,
            "num_predict": resolved_max_tokens
        }
    });

    let response = state
        .http_client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|_| {
            let msg = "Ollama non e' raggiungibile. Scaricalo da https://ollama.com/download e avvialo prima di generare codice.".to_string();
            let _ = app.emit("ollama-error", msg.clone());
            msg
        })?;

    if !response.status().is_success() {
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        let friendly = if status.as_u16() == 404 || err_body.contains("not found") {
            format!(
                "Modello '{}' non trovato in locale. Esegui `ollama pull {}` oppure seleziona un modello disponibile. (In futuro questo task verra' distribuito alla rete SYND).",
                target_model, target_model
            )
        } else {
            format!("Errore Ollama (HTTP {}): {}", status, err_body)
        };
        let _ = app.emit("ollama-error", friendly.clone());
        return Err(friendly);
    }

    let mut stream = response.bytes_stream();
    let mut line_buffer = String::new();
    let mut full_response = String::new();

    while let Some(chunk_res) = stream.next().await {
        if state.cancel_generation.load(Ordering::SeqCst) {
            break;
        }

        let chunk = chunk_res.map_err(|e| {
            let msg = format!("Connessione interrotta durante lo streaming Ollama: {}", e);
            let _ = app.emit("ollama-error", msg.clone());
            msg
        })?;

        let chunk_str = String::from_utf8_lossy(&chunk);
        line_buffer.push_str(&chunk_str);

        // Elabora tutte le righe NDJSON complete presenti nel buffer
        while let Some(newline_idx) = line_buffer.find('\n') {
            if state.cancel_generation.load(Ordering::SeqCst) {
                break;
            }

            let line = line_buffer[..newline_idx].trim().to_string();
            line_buffer.drain(..=newline_idx);

            if line.is_empty() {
                continue;
            }

            if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(&line) {
                if let Some(err) = parsed.error {
                    let _ = app.emit("ollama-error", err.clone());
                    return Err(err);
                }

                let token = parsed.response.unwrap_or_default();
                let done = parsed.done.unwrap_or(false);

                if !token.is_empty() {
                    full_response.push_str(&token);

                    if let Some(cut_idx) = detect_repetitive_loop(&full_response) {
                        full_response.truncate(cut_idx);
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

                if done && should_emit {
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

    // Emette l'eventuale residuo finale nel buffer se non terminava con '\n'
    let trailing = line_buffer.trim();
    if !trailing.is_empty() && !state.cancel_generation.load(Ordering::SeqCst) {
        if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(trailing) {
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
    let url = format!("{}/api/generate", endpoint);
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
                "You are Synd AI, an ultra-concise expert coding assistant. Output clean, bug-free code inside fenced markdown blocks first, followed by at most 2 concise sentences in {}.",
                explanation_lang
            )
        });

    let resolved_temp = temperature.unwrap_or(0.2);
    let resolved_max_tokens = max_tokens.unwrap_or(1024);
    let started = Instant::now();

    let body = serde_json::json!({
        "model": target_model,
        "prompt": prompt,
        "system": system_prompt,
        "stream": true,
        "keep_alive": "10m",
        "options": {
            "temperature": resolved_temp,
            "top_p": 0.9,
            "repeat_penalty": 1.12,
            "num_ctx": 4096,
            "num_predict": resolved_max_tokens
        }
    });

    let response = state
        .http_client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Ollama locale del worker non raggiungibile.".to_string())?;

    if !response.status().is_success() {
        let status = response.status();
        let err_body = response.text().await.unwrap_or_default();
        return Err(format!("Errore Ollama worker (HTTP {}): {}", status, err_body));
    }

    let mut stream = response.bytes_stream();
    let mut line_buffer = String::new();
    let mut full_response = String::new();
    let mut token_chunks: u64 = 0;
    let mut eval_count: Option<u64> = None;

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Job annullato dal nodo richiedente.".to_string());
        }

        let chunk = chunk_res
            .map_err(|e| format!("Stream Ollama worker interrotto: {}", e))?;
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

            if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(&line) {
                if let Some(err) = parsed.error {
                    return Err(err);
                }
                if parsed.eval_count.is_some() {
                    eval_count = parsed.eval_count;
                }

                let token = parsed.response.unwrap_or_default();
                let done = parsed.done.unwrap_or(false);

                if !token.is_empty() {
                    token_chunks += 1;
                    full_response.push_str(&token);

                    if let Some(cut_idx) = detect_repetitive_loop(&full_response) {
                        full_response.truncate(cut_idx);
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
        if let Ok(parsed) = serde_json::from_str::<OllamaGenerateChunk>(trailing) {
            if parsed.eval_count.is_some() {
                eval_count = parsed.eval_count;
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
        return Err("Job annullato dal nodo richiedente.".to_string());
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
    let token_clone = resolved_token.clone();
    let server_clone = resolved_server.clone();
    let app_handle = app.clone();

    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(HEARTBEAT_INTERVAL_SECS));
        // Consuma il primo tick immediato dato che abbiamo gia' inviato il ping iniziale
        interval.tick().await;

        loop {
            interval.tick().await;

            if !is_sharing_flag.load(Ordering::SeqCst)
                || task_counter.load(Ordering::SeqCst) != current_task_id
            {
                break;
            }

            let hb_url = format!("{}/heartbeat", server_clone);
            let mut hb_req = client
                .post(&hb_url)
                .timeout(Duration::from_secs(4))
                .json(&serde_json::json!({
                    "nodeId": node_id_clone,
                    "sharing": true
                }));
            if let Some(ref tok) = token_clone {
                hb_req = hb_req.header("X-Synd-Token", tok);
            }
            match hb_req.send().await {
                Ok(resp) if resp.status().is_success() => {
                    if let Ok(parsed) = resp.json::<ServerHeartbeatResponse>().await {
                        let _ = app_handle.emit(
                            "synd-heartbeat",
                            HeartbeatEventPayload {
                                node_id: parsed.node_id,
                                tier: parsed.tier,
                                credits: parsed.credits,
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
                Ok(resp) => {
                    let _ = app_handle.emit(
                        "synd-error",
                        format!("Heartbeat rifiutato dal server (HTTP {}).", resp.status()),
                    );
                }
                Err(_) => {
                    let _ = app_handle.emit(
                        "synd-error",
                        "Server di coordinamento momentaneamente non raggiungibile.".to_string(),
                    );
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

fn main() {
    let app_state = AppState {
        http_client: reqwest::Client::builder()
            .build()
            .expect("Impossibile inizializzare il client HTTP reqwest"),
        is_sharing: Arc::new(AtomicBool::new(false)),
        cancel_generation: Arc::new(AtomicBool::new(false)),
        worker_cancellations: Arc::new(Mutex::new(HashMap::new())),
        node_id: Arc::new(Mutex::new(None)),
        auth_token: Arc::new(Mutex::new(None)),
        server_url: Arc::new(Mutex::new(DEFAULT_SERVER_URL.to_string())),
        sharing_task_id: Arc::new(AtomicU64::new(0)),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            check_ollama_status,
            list_models,
            generate_code,
            cancel_generation,
            execute_worker_task,
            cancel_worker_job,
            save_code_file,
            get_hardware_specs,
            start_sharing_mode,
            stop_sharing_mode
        ])
        .run(tauri::generate_context!())
        .expect("Errore fatale durante l'avvio di Synd AI");
}

