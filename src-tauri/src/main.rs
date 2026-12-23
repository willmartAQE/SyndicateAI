#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod context_index;
mod external_links;
mod lan_mesh;
mod llama_runtime;
mod rag;
mod trainer;
mod update;
mod voice_runtime;

use futures_util::StreamExt;
use serde::Serialize;
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

pub use syndicate_core::net::{normalize_base_url, DEFAULT_OLLAMA_URL, DEFAULT_SERVER_URL};
pub use syndicate_core::sharing::SharingStatus;
use syndicate_core::engine::{
    apply_optional_bearer, apply_partial_offload_num_gpu, apply_structured_format,
    build_ollama_generate_body_with_opts, build_openai_chat_body, build_relaxed_structured_body,
    detect_engine_backend, detect_repetitive_loop, detect_thinking_loop, extract_openai_sse_delta,
    friendly_ollama_http_error, has_visible_content, recover_code_from_thinking,
    spawn_ollama_unload, EngineInstallResult, EngineRecommendation, HardwareSpecs,
    OllamaGenerateChunk, OllamaModel, OllamaStatus,
};

/// Adatta le notifiche del core (`NotifyFn`) agli eventi Tauri del frontend.
fn notify_from_app(app: AppHandle) -> syndicate_core::notify::NotifyFn {
    Arc::new(move |name: &str, payload: serde_json::Value| {
        let _ = app.emit(name, payload);
    })
}

/// Costruisce lo stato Sharing del core clonando gli `Arc` di `AppState`.
fn sharing_state(state: &AppState) -> syndicate_core::sharing::SharingState {
    syndicate_core::sharing::SharingState {
        node_id: Arc::clone(&state.node_id),
        auth_token: Arc::clone(&state.auth_token),
        server_url: Arc::clone(&state.server_url),
        is_sharing: Arc::clone(&state.is_sharing),
        task_id: Arc::clone(&state.sharing_task_id),
    }
}

#[tauri::command]
async fn install_ollama(app: AppHandle) -> Result<(), String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Impossibile individuare la cache per Ollama: {}", e))?;
    let notify = notify_from_app(app);
    syndicate_core::engine::install_ollama(&notify, &cache_dir, &silent_command).await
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

/// Payload emesso verso il frontend per ogni token ricevuto in streaming da Ollama.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OllamaStreamPayload {
    token: String,
    done: bool,
    model: String,
}

/// Payload emesso a completamento dello stream.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OllamaDonePayload {
    full_response: String,
    model: String,
}

/// Verifica se l'engine locale (Ollama o server OpenAI-compatible vLLM/SGLang) risponde.
#[tauri::command]
async fn check_ollama_status(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<OllamaStatus, String> {
    syndicate_core::engine::check_ollama_status(&state.http_client, ollama_url, engine_api_key).await
}

/// Avvia automaticamente `ollama serve` in background se l'endpoint e' locale e non risponde,
/// attendendo fino a ~8 secondi che il demone diventi operativo (workerReady=true).
#[tauri::command]
async fn ensure_ollama_running(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<OllamaStatus, String> {
    syndicate_core::engine::ensure_ollama_running(
        &state.http_client,
        ollama_url,
        engine_api_key,
        &silent_command,
    )
    .await
}

/// Elenca i modelli disponibili su Ollama (/api/tags) oppure su backend OpenAI (/v1/models).
#[tauri::command]
async fn list_models(
    state: State<'_, AppState>,
    ollama_url: Option<String>,
    engine_api_key: Option<String>,
) -> Result<Vec<OllamaModel>, String> {
    syndicate_core::engine::list_models(&state.http_client, ollama_url, engine_api_key).await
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
    if backend != "openai" {
        apply_partial_offload_num_gpu(
            &mut body,
            &target_model,
            resolved_num_ctx,
            &silent_command,
        );
    }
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
    syndicate_core::worker::cancel_worker_job(&state.worker_cancellations, &job_id)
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
) -> Result<syndicate_core::engine::WorkerJobResult, String> {
    let notify = notify_from_app(app);
    syndicate_core::worker::execute_worker_task(
        &notify,
        &state.http_client,
        &state.worker_cancellations,
        job_id,
        prompt,
        model,
        ollama_url,
        language,
        system_override,
        temperature,
        max_tokens,
        num_ctx,
        repeat_penalty,
        repeat_last_n,
        json_schema,
        images,
        engine_api_key,
    )
    .await
}

/// Espone al frontend le specifiche hardware rilevate sul dispositivo.
#[tauri::command]
fn get_hardware_specs() -> Result<HardwareSpecs, String> {
    syndicate_core::engine::get_hardware_specs(&silent_command)
}

/// Registra il nodo sul server di coordinamento e avvia il loop di heartbeat.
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
    let notify = notify_from_app(app);
    let sharing = sharing_state(&state);
    syndicate_core::sharing::start_sharing_mode(
        &state.http_client,
        &notify,
        &silent_command,
        &sharing,
        syndicate_core::sharing::StartSharingInput {
            server_url,
            node_name,
            existing_node_id,
            auth_token,
            public_key,
            auth_timestamp,
            signature,
        },
    )
    .await
}

/// Disattiva la Sharing Mode, ferma il task di heartbeat e notifica il server.
#[tauri::command]
async fn stop_sharing_mode(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SharingStatus, String> {
    let notify = notify_from_app(app);
    let sharing = sharing_state(&state);
    syndicate_core::sharing::stop_sharing_mode(&state.http_client, &notify, &sharing).await
}

/// Aggiorna l'authToken live in AppState; se revocato (`None`), ferma subito il loop heartbeat.
#[tauri::command]
fn sync_auth_token(state: State<'_, AppState>, auth_token: Option<String>) -> Result<(), String> {
    let sharing = sharing_state(&state);
    syndicate_core::sharing::sync_auth_token(&sharing, auth_token)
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
                let parse_semver = |p: &Path| -> (u64, u64, u64) {
                    let ver = p
                        .parent()
                        .and_then(|v| v.file_name())
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .trim_start_matches(['v', 'V']);
                    let mut parts = ver.split('.').filter_map(|s| s.parse::<u64>().ok());
                    (
                        parts.next().unwrap_or(0),
                        parts.next().unwrap_or(0),
                        parts.next().unwrap_or(0),
                    )
                };
                let mut versions: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok().map(|entry| entry.path().join("bin")))
                    .filter(|p| p.is_dir())
                    .collect();
                versions.sort_by_key(|p| parse_semver(p));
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

/// Ritorna il motore AI consigliato automaticamente in base all'hardware locale.
#[tauri::command]
fn get_engine_recommendation() -> EngineRecommendation {
    syndicate_core::engine::get_engine_recommendation(&silent_command)
}

/// Richiede l'annullamento del download modello in corso.
#[tauri::command]
fn cancel_model_install(state: State<'_, AppState>) {
    syndicate_core::engine::cancel_model_install(&state.cancel_model_install);
}

/// Scarica e attiva un modello Ollama in streaming emettendo eventi `engine-install-progress` con velocita' MB/s.
#[tauri::command]
async fn install_recommended_model(
    app: AppHandle,
    state: State<'_, AppState>,
    model_name: Option<String>,
    ollama_url: Option<String>,
) -> Result<EngineInstallResult, String> {
    let notify = notify_from_app(app);
    syndicate_core::engine::install_recommended_model(
        &notify,
        &state.http_client,
        &state.cancel_model_install,
        model_name,
        ollama_url,
        &silent_command,
    )
    .await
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
            update::check_app_update,
            update::trigger_app_update,
            update::open_external_url,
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
            agent::verify_regression_test_red_before_fix,
            agent::run_project_runtime_smoke_test,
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
    use syndicate_core::engine::{
        build_ollama_generate_body, build_ollama_worker_generate_body, compute_optimal_num_gpu,
        compute_optimal_num_gpu_for_ctx, parse_nvidia_smi_csv,
    };

    #[test]
    fn computes_dynamic_num_gpu_and_keep_alive() {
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
    fn parses_openai_sse_delta() {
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
    fn computes_growing_kv_cache_margin_for_longer_contexts() {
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
    }
}
