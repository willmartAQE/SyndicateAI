//! Worker / inferenza distribuita su Ollama.
//!
//! Estratto da `src-tauri/src/main.rs`: qui non c'è alcuna dipendenza da Tauri.
//! Lo streaming dei token di un job remoto è emesso tramite il sink [`NotifyFn`]
//! iniettato sull'evento `worker-job-chunk`; il client HTTP e il registro delle
//! cancellazioni sono ricevuti come parametri dal chiamante.

use crate::engine::{
    apply_optional_bearer, apply_partial_offload_num_gpu, apply_structured_format,
    build_ollama_generate_body_with_opts, build_openai_chat_body, build_relaxed_structured_body,
    detect_engine_backend, detect_repetitive_loop, detect_thinking_loop, extract_openai_sse_delta,
    friendly_ollama_http_error, has_visible_content, recommended_ollama_keep_alive,
    recover_code_from_thinking, spawn_ollama_unload, system_ram_gb, OllamaGenerateChunk,
    WorkerJobChunkPayload, WorkerJobResult,
};
use crate::net::{normalize_base_url, DEFAULT_OLLAMA_URL};
use crate::notify::NotifyFn;
use crate::trainer::TrainerCancellations;
use futures_util::StreamExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

/// Annulla immediatamente un job worker remoto identificato da `job_id`.
pub fn cancel_worker_job(cancel_map: &TrainerCancellations, job_id: &str) -> Result<(), String> {
    let guard = cancel_map.lock().map_err(|e| e.to_string())?;
    if let Some(flag) = guard.get(job_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

/// Esegue un task di inferenza su Ollama per conto di un nodo remoto della rete SYND,
/// emettendo i chunk sull'evento isolato `worker-job-chunk`.
#[allow(clippy::too_many_arguments)]
pub async fn execute_worker_task(
    notify: &NotifyFn,
    http: &reqwest::Client,
    cancel_map: &TrainerCancellations,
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
        let mut guard = cancel_map.lock().map_err(|e| e.to_string())?;
        guard.insert(job_id.clone(), Arc::clone(&cancel_flag));
    }

    struct CancelCleanup {
        map: TrainerCancellations,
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
        map: Arc::clone(cancel_map),
        job_id: job_id.clone(),
    };

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let backend = detect_engine_backend(http, &endpoint, engine_api_key.as_deref()).await;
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
    if backend != "openai" {
        apply_partial_offload_num_gpu(
            &mut body,
            &target_model,
            resolved_worker_ctx,
            &crate::sandbox::default_spawn,
        );
    }
    apply_structured_format(&mut body, backend, json_schema.as_ref());

    let initial_response = apply_optional_bearer(
        http.post(&url).json(&body),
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
            let retry_resp = http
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
            let retry_resp = http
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
            http.post(&url).json(&relaxed_body),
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
                                    http.clone(),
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
                                http.clone(),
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

                    if let Ok(value) = serde_json::to_value(WorkerJobChunkPayload {
                        job_id: job_id.clone(),
                        token,
                        done,
                        model: target_model.clone(),
                    }) {
                        notify("worker-job-chunk", value);
                    }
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
                    if let Ok(value) = serde_json::to_value(WorkerJobChunkPayload {
                        job_id: job_id.clone(),
                        token,
                        done,
                        model: target_model.clone(),
                    }) {
                        notify("worker-job-chunk", value);
                    }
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
                    if let Ok(value) = serde_json::to_value(WorkerJobChunkPayload {
                        job_id: job_id.clone(),
                        token,
                        done: parsed.done.unwrap_or(true),
                        model: target_model.clone(),
                    }) {
                        notify("worker-job-chunk", value);
                    }
                }
            }
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        if backend == "ollama" {
            spawn_ollama_unload(
                http.clone(),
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
            if let Ok(value) = serde_json::to_value(WorkerJobChunkPayload {
                job_id: job_id.clone(),
                token: full_response.clone(),
                done: true,
                model: target_model.clone(),
            }) {
                notify("worker-job-chunk", value);
            }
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    fn empty_map() -> TrainerCancellations {
        Arc::new(Mutex::new(HashMap::new()))
    }

    #[test]
    fn cancel_worker_job_sets_registered_flag() {
        let map = empty_map();
        let flag = Arc::new(AtomicBool::new(false));
        map.lock().unwrap().insert("job-1".to_string(), Arc::clone(&flag));

        cancel_worker_job(&map, "job-1").unwrap();
        assert!(flag.load(Ordering::SeqCst));
    }

    #[test]
    fn cancel_worker_job_ignores_unknown_id() {
        let map = empty_map();
        // Nessun job registrato: non deve andare in panico né creare voci.
        cancel_worker_job(&map, "missing").unwrap();
        assert!(map.lock().unwrap().is_empty());
    }

    #[test]
    fn worker_job_chunk_payload_serializes_camel_case() {
        let payload = WorkerJobChunkPayload {
            job_id: "job-7".to_string(),
            token: "hi".to_string(),
            done: false,
            model: "qwen2.5-coder:7b".to_string(),
        };
        let value = serde_json::to_value(&payload).unwrap();
        assert_eq!(value["jobId"], serde_json::json!("job-7"));
        assert_eq!(value["token"], serde_json::json!("hi"));
        assert_eq!(value["done"], serde_json::json!(false));
        assert_eq!(value["model"], serde_json::json!("qwen2.5-coder:7b"));
    }

    #[test]
    fn worker_job_result_serializes_camel_case() {
        let result = WorkerJobResult {
            job_id: "job-9".to_string(),
            full_response: "done".to_string(),
            tokens_generated: 5,
            duration_ms: 120,
            model: "codellama:7b".to_string(),
        };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["jobId"], serde_json::json!("job-9"));
        assert_eq!(value["fullResponse"], serde_json::json!("done"));
        assert_eq!(value["tokensGenerated"], serde_json::json!(5));
        assert_eq!(value["durationMs"], serde_json::json!(120));
    }
}
