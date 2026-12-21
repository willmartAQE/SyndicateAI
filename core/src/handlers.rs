//! Dispatcher JSON-RPC: mappa `method` → handler.
//!
//! Nota (Fase 1, in corso): la sandbox dei comandi è già stata estratta in
//! [`crate::sandbox`] ed è esposta via `validate_command` / `run_terminal_command`.
//! Gli altri comandi Tauri migrano qui progressivamente.

use crate::context_index::DEFAULT_COMPRESSION_THRESHOLD_BYTES;
use crate::protocol::{RpcError, ERR_METHOD_NOT_FOUND, ERR_POLICY};
use crate::{
    context_index, engine, external_links, git, lan_mesh, llama_runtime, project, rag, sandbox,
    search, sharing, trainer, update, validation, voice_runtime, worker,
};
use crate::{now_ms, ServerState};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn err(code: i64, message: impl Into<String>) -> RpcError {
    RpcError { code, message: message.into() }
}

/// Recupera il sink di notifica push dallo stato, o un no-op se assente (test).
fn notify_sink(state: &ServerState) -> crate::notify::NotifyFn {
    state.notify.get().cloned().unwrap_or_else(crate::notify::noop)
}

/// Estrae un parametro stringa obbligatorio da `params`.
fn require_str(params: &Value, key: &str) -> Result<String, RpcError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| err(-32602, format!("missing required string param: {key}")))
}

pub fn dispatch(method: &str, params: &Value, state: &ServerState) -> Result<Value, RpcError> {
    match method {
        // --- Diagnostica ---
        "ping" => Ok(json!({ "pong": true, "ts": now_ms() })),
        "get_core_version" => Ok(json!({ "version": env!("CARGO_PKG_VERSION") })),
        "echo" => Ok(json!({
            "value": params.get("value").cloned().unwrap_or(Value::Null),
            "receivedAt": now_ms(),
        })),

        // --- Engine / Ollama (rilevamento hardware, stato, installazione modelli) ---
        "check_ollama_status" => {
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(str::to_string);
            let engine_api_key = params.get("engineApiKey").and_then(Value::as_str).map(str::to_string);
            let http = state.http_client.clone();
            let res = crate::runtime()
                .block_on(async move { engine::check_ollama_status(&http, ollama_url, engine_api_key).await })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "ensure_ollama_running" => {
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(str::to_string);
            let engine_api_key = params.get("engineApiKey").and_then(Value::as_str).map(str::to_string);
            let http = state.http_client.clone();
            let res = crate::runtime()
                .block_on(async move {
                    engine::ensure_ollama_running(&http, ollama_url, engine_api_key, &sandbox::default_spawn).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "list_models" => {
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(str::to_string);
            let engine_api_key = params.get("engineApiKey").and_then(Value::as_str).map(str::to_string);
            let http = state.http_client.clone();
            let res = crate::runtime()
                .block_on(async move { engine::list_models(&http, ollama_url, engine_api_key).await })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "get_hardware_specs" => {
            let specs = engine::get_hardware_specs(&sandbox::default_spawn)
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(specs).map_err(|e| err(-32603, e.to_string()))
        }
        "get_engine_recommendation" => {
            serde_json::to_value(engine::get_engine_recommendation(&sandbox::default_spawn))
                .map_err(|e| err(-32603, e.to_string()))
        }
        "install_ollama" => {
            let notify = notify_sink(state);
            let cache_dir = llama_runtime::home_synd_dir().join("cache");
            crate::runtime()
                .block_on(async move {
                    engine::install_ollama(&notify, &cache_dir, &sandbox::default_spawn).await
                })
                .map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }
        "cancel_model_install" => {
            engine::cancel_model_install(&state.cancel_model_install);
            Ok(json!(null))
        }
        "install_recommended_model" => {
            let model_name = params.get("modelName").and_then(Value::as_str).map(str::to_string);
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(str::to_string);
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let cancel = state.cancel_model_install.clone();
            let res = crate::runtime()
                .block_on(async move {
                    engine::install_recommended_model(
                        &notify,
                        &http,
                        &cancel,
                        model_name,
                        ollama_url,
                        &sandbox::default_spawn,
                    )
                    .await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Nodo / heartbeat ---
        "node_register" => {
            let node_id = params
                .get("nodeId")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("node-{}", now_ms()));
            *state.node_id.lock().unwrap() = Some(node_id.clone());
            Ok(json!({ "registered": true, "nodeId": node_id }))
        }

        // --- Filesystem (minimale) ---
        "fs_read_file" => {
            let path = require_str(params, "path")?;
            let content = fs::read_to_string(&path)
                .map_err(|e| err(-32603, format!("read {path}: {e}")))?;
            Ok(json!({ "content": content }))
        }
        "fs_write_file" => {
            let path = require_str(params, "path")?;
            let content = require_str(params, "content")?;
            if let Some(parent) = Path::new(&path).parent() {
                if !parent.as_os_str().is_empty() {
                    fs::create_dir_all(parent)
                        .map_err(|e| err(-32603, format!("mkdir {}: {e}", parent.display())))?;
                }
            }
            fs::write(&path, &content)
                .map_err(|e| err(-32603, format!("write {path}: {e}")))?;
            Ok(json!({ "bytesWritten": content.as_bytes().len() }))
        }
        "fs_list_dir" => {
            let path = require_str(params, "path")?;
            let entries = fs::read_dir(&path)
                .map_err(|e| err(-32603, format!("list {path}: {e}")))?
                .filter_map(|entry| entry.ok())
                .map(|entry| {
                    let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                    json!({ "name": entry.file_name().to_string_lossy(), "isDir": is_dir })
                })
                .collect::<Vec<_>>();
            Ok(json!({ "entries": entries }))
        }

        // --- Progetto (filesystem confinato al project root) ---
        "read_file" => {
            let project_root = require_str(params, "projectRoot")?;
            let path = require_str(params, "path")?;
            let file = project::read_file(Path::new(&project_root), &path)
                .map_err(|e| err(ERR_POLICY, e))?;
            serde_json::to_value(file).map_err(|e| err(-32603, e.to_string()))
        }
        "write_file" => {
            let project_root = require_str(params, "projectRoot")?;
            let path = require_str(params, "path")?;
            let content = require_str(params, "content")?;
            let res = project::write_file(Path::new(&project_root), &path, &content)
                .map_err(|e| err(ERR_POLICY, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "delete_file" => {
            let project_root = require_str(params, "projectRoot")?;
            let path = require_str(params, "path")?;
            let rel = project::delete_file(Path::new(&project_root), &path)
                .map_err(|e| err(ERR_POLICY, e))?;
            Ok(Value::String(rel))
        }
        "create_directory" => {
            let project_root = require_str(params, "projectRoot")?;
            let path = require_str(params, "path")?;
            let rel = project::create_directory(Path::new(&project_root), &path)
                .map_err(|e| err(ERR_POLICY, e))?;
            Ok(Value::String(rel))
        }
        "get_project_tree" => {
            let project_root = require_str(params, "projectRoot")?;
            let mut overview =
                project::build_project_overview(Path::new(&project_root), &sandbox::default_spawn)
                    .map_err(|e| err(-32603, e))?;
            // L'ultimo checkpoint noto nello stato vince su HEAD.
            if let Ok(guard) = state.checkpoint_sha.lock() {
                if let Some(sha) = guard.clone() {
                    overview.checkpoint_sha = Some(sha);
                }
            }
            serde_json::to_value(overview).map_err(|e| err(-32603, e.to_string()))
        }
        "build_project_context" => {
            let project_root = require_str(params, "projectRoot")?;
            let ctx =
                project::build_project_context(Path::new(&project_root), &sandbox::default_spawn)
                    .map_err(|e| err(-32603, e))?;
            serde_json::to_value(ctx).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Validazione (CPU parallela + runtime smoke) ---
        "run_parallel_cpu_validation" => {
            let project_root = require_str(params, "projectRoot")?;
            let paths = params
                .get("paths")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let res = validation::validate_project_files_parallel(
                Path::new(&project_root),
                &paths,
                &sandbox::default_spawn,
            );
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        // Fix 3.49 (classe 5) — gate "red-before-fix": il test di regressione deve essere ROSSO sul
        // codice pre-fix. `files` = moduli sorgente pre-esistenti toccati, col contenuto pre-fix.
        "verify_regression_test_red_before_fix" => {
            let project_root = require_str(params, "projectRoot")?;
            let files: Vec<validation::RegressionOverlayFile> = params
                .get("files")
                .cloned()
                .map(|v| serde_json::from_value(v).unwrap_or_default())
                .unwrap_or_default();
            let res = validation::verify_regression_test_red_before_fix(
                Path::new(&project_root),
                &files,
                &sandbox::default_spawn,
            );
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "run_project_runtime_smoke_test" => {
            let project_root = require_str(params, "projectRoot")?;
            let paths = params
                .get("paths")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let res = validation::run_project_runtime_smoke(
                Path::new(&project_root),
                &paths,
                &sandbox::default_spawn,
            );
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Context Index / ricerca file ---
        "ctx_search" => {
            let root = params.get("projectRoot").and_then(Value::as_str);
            let root_path = root.map(Path::new);
            let query = require_str(params, "query")?;
            let scope = params.get("scope").and_then(Value::as_str).unwrap_or("project");
            let session_id = params.get("sessionId").and_then(Value::as_str);
            let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(6) as usize;
            let hits =
                context_index::search_context_index(root_path, &query, scope, session_id, limit)
                    .map_err(|e| err(-32603, e))?;
            serde_json::to_value(hits).map_err(|e| err(-32603, e.to_string()))
        }
        "ctx_stats" => {
            let root = params.get("projectRoot").and_then(Value::as_str);
            let root_path = root.map(Path::new);
            let stats = context_index::get_context_stats(root_path).map_err(|e| err(-32603, e))?;
            serde_json::to_value(stats).map_err(|e| err(-32603, e.to_string()))
        }
        "ctx_clear" => {
            let root = params.get("projectRoot").and_then(Value::as_str);
            let root_path = root.map(Path::new);
            context_index::clear_context_index(root_path).map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }
        "ctx_index_text" => {
            let root = params.get("projectRoot").and_then(Value::as_str);
            let root_path = root.map(Path::new);
            let content = require_str(params, "content")?;
            let source = require_str(params, "source")?;
            let session_id = params.get("sessionId").and_then(Value::as_str).unwrap_or("default");
            let category = params.get("category").and_then(Value::as_str).unwrap_or("tool");
            let threshold_bytes = params
                .get("thresholdBytes")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(DEFAULT_COMPRESSION_THRESHOLD_BYTES);
            let res = context_index::compress_and_index_output(
                root_path,
                &content,
                &source,
                session_id,
                category,
                threshold_bytes,
            );
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "search_in_files" => {
            let project_root = require_str(params, "projectRoot")?;
            let queries = params
                .get("queries")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let max_results = params.get("maxResults").and_then(Value::as_u64).unwrap_or(15) as usize;
            let matches = search::search_project_files_blocking(
                Path::new(&project_root),
                &queries,
                max_results.clamp(1, 40),
            );
            serde_json::to_value(matches).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Terminale (sandbox dei comandi) ---
        "validate_command" => {
            let command = require_str(params, "command")?;
            let (program, args) = sandbox::parse_and_validate_command(&command)
                .map_err(|e| err(ERR_POLICY, e))?;
            Ok(json!({ "program": program, "args": args }))
        }
        "run_terminal_command" => {
            let command = require_str(params, "command")?;
            let project_root = require_str(params, "projectRoot")?;
            let working_dir = params.get("workingDir").and_then(Value::as_str);
            let output = sandbox::run_command(
                &command,
                Path::new(&project_root),
                working_dir,
                sandbox::default_spawn,
            )
            .map_err(|e| err(ERR_POLICY, e))?;
            serde_json::to_value(output).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Git (checkpoint / diff / rollback / accept), confinati al project root ---
        "init_git_if_needed" => {
            let project_root = require_str(params, "projectRoot")?;
            let root = Path::new(&project_root);
            let initialized = git::init_git_repo(root, &sandbox::default_spawn)
                .map_err(|e| err(-32603, e))?;
            if let Ok(head) = git::run_git_cmd(root, &["rev-parse", "HEAD"], &sandbox::default_spawn)
            {
                if let Ok(mut guard) = state.checkpoint_sha.lock() {
                    if guard.is_none() {
                        *guard = Some(head);
                    }
                }
            }
            Ok(json!(initialized))
        }
        "create_checkpoint" => {
            let project_root = require_str(params, "projectRoot")?;
            let res = git::create_checkpoint(Path::new(&project_root), &sandbox::default_spawn)
                .map_err(|e| err(-32603, e))?;
            if let Ok(mut guard) = state.checkpoint_sha.lock() {
                *guard = Some(res.commit_sha.clone());
            }
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "get_diff_since_checkpoint" => {
            let project_root = require_str(params, "projectRoot")?;
            let base_ref = params
                .get("baseRef")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| state.checkpoint_sha.lock().ok().and_then(|g| g.clone()));
            let diffs = git::get_diff_since_checkpoint(
                Path::new(&project_root),
                base_ref.as_deref(),
                &sandbox::default_spawn,
            )
            .map_err(|e| err(-32603, e))?;
            serde_json::to_value(diffs).map_err(|e| err(-32603, e.to_string()))
        }
        "rollback_to_checkpoint" => {
            let project_root = require_str(params, "projectRoot")?;
            let target = params
                .get("targetSha")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| state.checkpoint_sha.lock().ok().and_then(|g| g.clone()))
                .unwrap_or_else(|| "HEAD".to_string());
            let head = git::rollback_to_checkpoint(
                Path::new(&project_root),
                &target,
                &sandbox::default_spawn,
            )
            .map_err(|e| err(-32603, e))?;
            Ok(Value::String(head))
        }
        "accept_changes" => {
            let project_root = require_str(params, "projectRoot")?;
            let message = params.get("message").and_then(Value::as_str);
            let res = git::accept_changes(
                Path::new(&project_root),
                message,
                &sandbox::default_spawn,
            )
            .map_err(|e| err(-32603, e))?;
            if let Ok(mut guard) = state.checkpoint_sha.lock() {
                *guard = Some(res.commit_sha.clone());
            }
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Sharing / mesh (beacon LAN e registry peer) ---
        "announce_lan_beacon" => {
            let input: lan_mesh::AnnounceLanInput =
                serde_json::from_value(params.clone())
                    .map_err(|e| err(-32602, format!("invalid announce_lan_beacon params: {e}")))?;
            let peers =
                lan_mesh::announce_lan_beacon(input).map_err(|e| err(-32603, e))?;
            serde_json::to_value(peers).map_err(|e| err(-32603, e.to_string()))
        }
        "get_lan_peers" => {
            let peers = lan_mesh::get_lan_peers().map_err(|e| err(-32603, e))?;
            serde_json::to_value(peers).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Sharing Mode (registrazione sul server + loop di heartbeat) ---
        "start_sharing_mode" => {
            let input = sharing::StartSharingInput {
                server_url: params.get("serverUrl").and_then(Value::as_str).map(str::to_string),
                node_name: params.get("nodeName").and_then(Value::as_str).map(str::to_string),
                existing_node_id: params
                    .get("existingNodeId")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                auth_token: params.get("authToken").and_then(Value::as_str).map(str::to_string),
                public_key: params.get("publicKey").and_then(Value::as_str).map(str::to_string),
                auth_timestamp: params.get("authTimestamp").and_then(Value::as_u64),
                signature: params.get("signature").and_then(Value::as_str).map(str::to_string),
            };
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let sharing_state = state.sharing.clone();
            let res = crate::runtime()
                .block_on(async move {
                    sharing::start_sharing_mode(
                        &http,
                        &notify,
                        &sandbox::default_spawn,
                        &sharing_state,
                        input,
                    )
                    .await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "stop_sharing_mode" => {
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let sharing_state = state.sharing.clone();
            let res = crate::runtime()
                .block_on(async move {
                    sharing::stop_sharing_mode(&http, &notify, &sharing_state).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "sync_auth_token" => {
            let auth_token = params.get("authToken").and_then(Value::as_str).map(str::to_string);
            sharing::sync_auth_token(&state.sharing, auth_token).map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }

        // --- LAN/GGUF (runtime llama.cpp) ---
        "launch_gguf_model" => {
            let model = require_str(params, "modelPathOrUri")?;
            let port = params.get("port").and_then(Value::as_u64).map(|v| v as u16);
            let ctx_size = params.get("ctxSize").and_then(Value::as_u64).map(|v| v as u32);
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let cancel = state.cancel_model_install.clone();
            let res = crate::runtime()
                .block_on(async move {
                    llama_runtime::launch_gguf_model(&notify, &http, &cancel, model, port, ctx_size).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "stop_llama_server" => {
            llama_runtime::stop_managed_llama_server();
            Ok(json!(null))
        }

        // --- Voice (runtime dettatura offline) ---
        "get_voice_dictation_status" => serde_json::to_value(
            voice_runtime::get_voice_dictation_status().map_err(|e| err(-32603, e))?,
        )
        .map_err(|e| err(-32603, e.to_string())),
        "stop_voice_dictation_server" => {
            voice_runtime::stop_voice_dictation_server().map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }
        "cancel_voice_dictation_install" => {
            voice_runtime::cancel_voice_dictation_install().map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }
        "ensure_voice_dictation_ready" => {
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let res = crate::runtime()
                .block_on(async move { voice_runtime::ensure_voice_dictation_ready(&notify, &http).await })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }

        // --- RAG semantico (indice + ricerca ibrida) ---
        "index_project_rag" => {
            let root = require_str(params, "projectRoot")?;
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(|s| s.to_string());
            let force = params.get("force").and_then(Value::as_bool);
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let root_path = std::path::PathBuf::from(root);
            let res = crate::runtime()
                .block_on(async move {
                    rag::index_project_rag(&notify, &http, &root_path, ollama_url, force).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "query_project_rag" => {
            let root = require_str(params, "projectRoot")?;
            let query = require_str(params, "query")?;
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(|s| s.to_string());
            let top_k = params.get("limit").and_then(Value::as_u64).map(|v| v as usize);
            let exclude_paths = params.get("excludePaths").and_then(Value::as_array).map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            });
            let http = state.http_client.clone();
            let root_path = std::path::PathBuf::from(root);
            let res = crate::runtime()
                .block_on(async move {
                    rag::query_project_rag(&http, &root_path, query, ollama_url, top_k, exclude_paths)
                        .await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "get_rag_status" => {
            let root = require_str(params, "projectRoot")?;
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(|s| s.to_string());
            let http = state.http_client.clone();
            let root_path = std::path::PathBuf::from(root);
            let res = crate::runtime()
                .block_on(async move { rag::get_rag_status(&http, &root_path, ollama_url).await })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "clear_project_rag" => {
            let root = require_str(params, "projectRoot")?;
            let root_path = std::path::PathBuf::from(root);
            crate::runtime()
                .block_on(async move { rag::clear_project_rag(&root_path).await })
                .map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }

        // --- Trainer (probe ambiente, dataset, training LoRA, adapter) ---
        "check_trainer_environment" => {
            let res = crate::runtime()
                .block_on(async move {
                    trainer::check_trainer_environment(&sandbox::default_spawn).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "install_trainer_dependencies" => {
            let notify = notify_sink(state);
            let res = crate::runtime()
                .block_on(async move {
                    trainer::install_trainer_dependencies(&notify, &sandbox::default_spawn).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "get_project_dataset_stats" => {
            let root = require_str(params, "projectRoot")?;
            let res =
                trainer::get_project_dataset_stats(Path::new(&root)).map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "append_dataset_examples" => {
            let root = require_str(params, "projectRoot")?;
            let examples: Vec<trainer::DatasetExampleInput> =
                serde_json::from_value(params.get("examples").cloned().unwrap_or(Value::Null))
                    .map_err(|e| {
                        err(-32602, format!("invalid append_dataset_examples examples: {e}"))
                    })?;
            let res = trainer::append_dataset_examples(Path::new(&root), examples)
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "export_project_dataset" => {
            let root = require_str(params, "projectRoot")?;
            let res =
                trainer::export_project_dataset(Path::new(&root)).map_err(|e| err(-32603, e))?;
            Ok(Value::String(res))
        }
        "run_local_lora_training" => {
            let root = require_str(params, "projectRoot")?;
            let config: trainer::TrainingJobConfig = serde_json::from_value(
                params.get("config").cloned().unwrap_or(Value::Null),
            )
            .map_err(|e| err(-32602, format!("invalid run_local_lora_training config: {e}")))?;
            let notify = notify_sink(state);
            let cancellations = state.worker_cancellations.clone();
            let root_path = std::path::PathBuf::from(root);
            let res = crate::runtime()
                .block_on(async move {
                    trainer::run_local_lora_training(
                        &cancellations,
                        &notify,
                        &root_path,
                        config,
                        &sandbox::default_spawn,
                    )
                    .await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "execute_worker_training_job" => {
            let job_id = require_str(params, "jobId")?;
            let base_model_hf = require_str(params, "baseModelHf")?;
            let method = require_str(params, "method")?;
            let epochs = params.get("epochs").and_then(Value::as_u64).unwrap_or(0) as u32;
            let lora_rank = params.get("loraRank").and_then(Value::as_u64).unwrap_or(0) as u32;
            let learning_rate = params
                .get("learningRate")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let max_seq_len = params.get("maxSeqLen").and_then(Value::as_u64).unwrap_or(0) as u32;
            let dataset_jsonl = require_str(params, "datasetJsonl")?;
            let hf_token = params.get("hfToken").and_then(Value::as_str).map(str::to_string);
            let dry_run = params.get("dryRun").and_then(Value::as_bool);
            let expected_dataset_sha256 = params
                .get("expectedDatasetSha256")
                .and_then(Value::as_str)
                .map(str::to_string);
            let notify = notify_sink(state);
            let cancellations = state.worker_cancellations.clone();
            let res = crate::runtime()
                .block_on(async move {
                    trainer::execute_worker_training_job(
                        &cancellations,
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
                        &sandbox::default_spawn,
                    )
                    .await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "cancel_training_job" => {
            let job_id = require_str(params, "jobId")?;
            trainer::cancel_training_job(&state.worker_cancellations, job_id)
                .map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }
        "execute_worker_task" => {
            let job_id = require_str(params, "jobId")?;
            let prompt = require_str(params, "prompt")?;
            let model = params
                .get("model")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_default();
            let ollama_url = params.get("ollamaUrl").and_then(Value::as_str).map(str::to_string);
            let language = params.get("language").and_then(Value::as_str).map(str::to_string);
            let system_override =
                params.get("systemOverride").and_then(Value::as_str).map(str::to_string);
            let temperature = params.get("temperature").and_then(Value::as_f64);
            let max_tokens = params.get("maxTokens").and_then(Value::as_u64).map(|v| v as u32);
            let num_ctx = params.get("numCtx").and_then(Value::as_u64).map(|v| v as u32);
            let repeat_penalty = params.get("repeatPenalty").and_then(Value::as_f64);
            let repeat_last_n = params.get("repeatLastN").and_then(Value::as_u64).map(|v| v as u32);
            let json_schema = params.get("jsonSchema").cloned();
            let images = params.get("images").and_then(Value::as_array).map(|a| {
                a.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>()
            });
            let engine_api_key =
                params.get("engineApiKey").and_then(Value::as_str).map(str::to_string);
            let notify = notify_sink(state);
            let http = state.http_client.clone();
            let cancellations = state.worker_cancellations.clone();
            let res = crate::runtime()
                .block_on(async move {
                    worker::execute_worker_task(
                        &notify,
                        &http,
                        &cancellations,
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
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "cancel_worker_job" => {
            let job_id = require_str(params, "jobId")?;
            worker::cancel_worker_job(&state.worker_cancellations, &job_id)
                .map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }
        "save_remote_lora_adapter" => {
            let adapter_name = require_str(params, "adapterName")?;
            let chunks_b64 = params
                .get("chunksB64")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let base_model_hf = params.get("baseModelHf").and_then(Value::as_str).map(str::to_string);
            let method = params.get("method").and_then(Value::as_str).map(str::to_string);
            let expected_archive_sha256 = params
                .get("expectedArchiveSha256")
                .and_then(Value::as_str)
                .map(str::to_string);
            let dataset_sha256 = params
                .get("datasetSha256")
                .and_then(Value::as_str)
                .map(str::to_string);
            let res = trainer::save_remote_lora_adapter(
                adapter_name,
                chunks_b64,
                base_model_hf,
                method,
                expected_archive_sha256,
                dataset_sha256,
                &sandbox::default_spawn,
            )
            .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "list_saved_adapters" => {
            let res = trainer::list_saved_adapters().map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "merge_lora_adapter_to_ollama" => {
            let adapter_name = require_str(params, "adapterName")?;
            let base_model_hf = require_str(params, "baseModelHf")?;
            let ollama_model_name = require_str(params, "ollamaModelName")?;
            let hf_token = params.get("hfToken").and_then(Value::as_str).map(str::to_string);
            let notify = notify_sink(state);
            let cancellations = state.worker_cancellations.clone();
            let res = crate::runtime()
                .block_on(async move {
                    trainer::merge_lora_adapter_to_ollama(
                        &cancellations,
                        &notify,
                        adapter_name,
                        base_model_hf,
                        ollama_model_name,
                        hf_token,
                        &sandbox::default_spawn,
                    )
                    .await
                })
                .map_err(|e| err(-32603, e))?;
            Ok(Value::String(res))
        }

        // --- Esterni (lettura link + ricerca web) ---
        "fetch_external_links" => {
            let root = params
                .get("projectRoot")
                .and_then(Value::as_str)
                .map(std::path::PathBuf::from);
            let urls = params
                .get("urls")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let res = crate::runtime()
                .block_on(async move {
                    external_links::fetch_external_links(root.as_deref(), urls).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "search_external_context" => {
            let root = params
                .get("projectRoot")
                .and_then(Value::as_str)
                .map(std::path::PathBuf::from);
            let queries = params
                .get("queries")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let include_github = params.get("includeGithub").and_then(Value::as_bool);
            let res = crate::runtime()
                .block_on(async move {
                    external_links::search_external_context(root.as_deref(), queries, include_github)
                        .await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }

        // --- Aggiornamenti app (git pull + rebuild, oppure installer GitHub Releases) ---
        "check_app_update" => {
            let local_version = params
                .get("localVersion")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
            let http = state.http_client.clone();
            let res = crate::runtime()
                .block_on(async move {
                    update::check_app_update(&http, &sandbox::default_spawn, &local_version).await
                })
                .map_err(|e| err(-32603, e))?;
            serde_json::to_value(res).map_err(|e| err(-32603, e.to_string()))
        }
        "trigger_app_update" => {
            let local_version = params
                .get("localVersion")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
            let http = state.http_client.clone();
            // Nel sidecar la chiusura dell'app non è di competenza del core: emettiamo
            // una notifica che l'estensione può usare per terminare host/sidecar.
            let notify = notify_sink(state);
            let request_exit = move || {
                notify("app-exit-requested", json!({ "reason": "auto-update" }));
            };
            let res = crate::runtime()
                .block_on(async move {
                    update::trigger_app_update(
                        &http,
                        &sandbox::default_spawn,
                        &local_version,
                        request_exit,
                    )
                    .await
                })
                .map_err(|e| err(-32603, e))?;
            Ok(Value::String(res))
        }
        "open_external_url" => {
            let url = require_str(params, "url")?;
            update::open_external_url(url, &sandbox::default_spawn)
                .map_err(|e| err(-32603, e))?;
            Ok(json!(null))
        }

        other => Err(err(ERR_METHOD_NOT_FOUND, format!("method not found: {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ServerState;

    #[test]
    fn ping_returns_pong() {
        let state = ServerState::default();
        let v = dispatch("ping", &Value::Null, &state).unwrap();
        assert_eq!(v["pong"], json!(true));
    }

    #[test]
    fn get_core_version_returns_pkg_version() {
        let state = ServerState::default();
        let v = dispatch("get_core_version", &Value::Null, &state).unwrap();
        assert_eq!(v["version"], json!(env!("CARGO_PKG_VERSION")));
    }

    #[test]
    fn unknown_method_is_rejected() {
        let state = ServerState::default();
        let e = dispatch("does_not_exist", &Value::Null, &state).unwrap_err();
        assert_eq!(e.code, ERR_METHOD_NOT_FOUND);
    }

    #[test]
    fn node_register_persists_id_in_state() {
        let state = ServerState::default();
        let v = dispatch("node_register", &json!({ "nodeId": "abc-123" }), &state).unwrap();
        assert_eq!(v["nodeId"], json!("abc-123"));
        assert_eq!(state.node_id.lock().unwrap().as_deref(), Some("abc-123"));
    }

    #[test]
    fn missing_required_param_errors() {
        let state = ServerState::default();
        let e = dispatch("fs_read_file", &json!({}), &state).unwrap_err();
        assert_eq!(e.code, -32602);
    }

    #[test]
    fn validate_command_accepts_whitelisted() {
        let state = ServerState::default();
        let v = dispatch("validate_command", &json!({ "command": "node --version" }), &state).unwrap();
        assert_eq!(v["program"], json!("node"));
        assert_eq!(v["args"], json!(["--version"]));
    }

    #[test]
    fn validate_command_rejects_blocked_with_policy_code() {
        let state = ServerState::default();
        let e = dispatch("validate_command", &json!({ "command": "rm -rf /" }), &state).unwrap_err();
        assert_eq!(e.code, ERR_POLICY);
    }

    #[test]
    fn run_terminal_command_requires_project_root() {
        let state = ServerState::default();
        let e = dispatch("run_terminal_command", &json!({ "command": "node --version" }), &state)
            .unwrap_err();
        assert_eq!(e.code, -32602);
    }

    #[test]
    fn read_file_requires_project_root() {
        let state = ServerState::default();
        let e = dispatch("read_file", &json!({ "path": "a.txt" }), &state).unwrap_err();
        assert_eq!(e.code, -32602);
    }

    #[test]
    fn read_file_blocks_sensitive_with_policy_code() {
        let state = ServerState::default();
        let e = dispatch("read_file", &json!({ "projectRoot": ".", "path": ".env" }), &state)
            .unwrap_err();
        assert_eq!(e.code, ERR_POLICY);
    }

    #[test]
    fn project_file_roundtrip_via_dispatch() {
        let state = ServerState::default();
        let root = std::env::temp_dir().join(format!("synd-handlers-{}", now_ms()));
        std::fs::create_dir_all(&root).unwrap();
        let root_s = root.to_string_lossy().to_string();

        let w = dispatch(
            "write_file",
            &json!({ "projectRoot": root_s, "path": "a.txt", "content": "hello" }),
            &state,
        )
        .unwrap();
        assert_eq!(w["relativePath"], json!("a.txt"));
        assert_eq!(w["bytesWritten"], json!(5));

        let r = dispatch("read_file", &json!({ "projectRoot": root_s, "path": "a.txt" }), &state)
            .unwrap();
        assert_eq!(r["content"], json!("hello"));
        assert_eq!(r["lineCount"], json!(1));
        assert_eq!(r["compressed"], json!(false));

        let d = dispatch("delete_file", &json!({ "projectRoot": root_s, "path": "a.txt" }), &state)
            .unwrap();
        assert_eq!(d, json!("a.txt"));

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn git_checkpoint_diff_accept_rollback_via_dispatch() {
        let state = ServerState::default();
        let root = std::env::temp_dir().join(format!("synd-handlers-git-{}", now_ms()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), "v1").unwrap();
        let root_s = root.to_string_lossy().to_string();

        // init_git_if_needed: crea il repo e registra HEAD come primo checkpoint.
        let initialized =
            dispatch("init_git_if_needed", &json!({ "projectRoot": root_s }), &state).unwrap();
        assert_eq!(initialized, json!(true));
        assert!(state.checkpoint_sha.lock().unwrap().is_some());

        // Rendi il tree sporco: il checkpoint crea un commit e avanza lo sha nello stato.
        std::fs::write(root.join("a.txt"), "v1b").unwrap();
        let cp = dispatch("create_checkpoint", &json!({ "projectRoot": root_s }), &state).unwrap();
        assert_eq!(cp["createdNewCommit"], json!(true));
        let sha = cp["commitSha"].as_str().unwrap().to_string();
        assert_eq!(state.checkpoint_sha.lock().unwrap().as_deref(), Some(sha.as_str()));

        // Modifica tracciata → il diff usa il checkpoint dello stato come base.
        std::fs::write(root.join("a.txt"), "v2").unwrap();
        let diffs =
            dispatch("get_diff_since_checkpoint", &json!({ "projectRoot": root_s }), &state).unwrap();
        let entry = diffs
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["path"] == json!("a.txt"))
            .expect("diff mancante");
        assert_eq!(entry["status"], json!("modified"));
        assert_eq!(entry["newContent"].as_str().unwrap().trim(), "v2");

        // accept_changes: committa e avanza il checkpoint.
        let acc = dispatch(
            "accept_changes",
            &json!({ "projectRoot": root_s, "message": "feat: test" }),
            &state,
        )
        .unwrap();
        assert_eq!(acc["committedFiles"], json!(1));
        assert_eq!(
            state.checkpoint_sha.lock().unwrap().as_deref(),
            acc["commitSha"].as_str()
        );

        // rollback: scarta la modifica non committata tornando al checkpoint accettato.
        std::fs::write(root.join("a.txt"), "v3").unwrap();
        let head =
            dispatch("rollback_to_checkpoint", &json!({ "projectRoot": root_s }), &state).unwrap();
        assert_eq!(head.as_str().unwrap(), acc["commitSha"].as_str().unwrap());
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap().trim(), "v2");

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn project_tree_and_context_via_dispatch() {
        let state = ServerState::default();
        let root = std::env::temp_dir().join(format!("synd-handlers-tree-{}", now_ms()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/index.js"), "const a = 1;").unwrap();
        std::fs::write(root.join("package.json"), "{\"name\":\"demo\"}").unwrap();
        let root_s = root.to_string_lossy().to_string();

        // get_project_tree: overview senza git, esclude il rumore.
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("node_modules/pkg/x.js"), "ignored").unwrap();
        let tree = dispatch("get_project_tree", &json!({ "projectRoot": root_s }), &state).unwrap();
        assert_eq!(tree["isGitRepo"], json!(false));
        assert_eq!(tree["totalFiles"], json!(2));

        // build_project_context: struttura + main file nel prompt.
        let ctx =
            dispatch("build_project_context", &json!({ "projectRoot": root_s }), &state).unwrap();
        assert_eq!(ctx["fileCount"], json!(2));
        let prompt = ctx["promptContext"].as_str().unwrap();
        assert!(prompt.contains("Project structure:"));
        assert!(prompt.contains("--- FILE: package.json ---"));

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn run_parallel_cpu_validation_via_dispatch_on_valid_json() {
        let state = ServerState::default();
        let root = std::env::temp_dir().join(format!("synd-handlers-cpu-{}", now_ms()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("valid.json"), r#"{"ok": true, "count": 3}"#).unwrap();
        let root_s = root.to_string_lossy().to_string();

        let v = dispatch(
            "run_parallel_cpu_validation",
            &json!({ "projectRoot": root_s, "paths": ["valid.json"] }),
            &state,
        )
        .unwrap();
        assert_eq!(v["success"], json!(true));
        assert_eq!(v["checkedFiles"], json!(1));

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn ctx_index_text_then_search_via_dispatch() {
        let state = ServerState::default();
        let root = std::env::temp_dir().join(format!("synd-handlers-ctx-{}", now_ms()));
        std::fs::create_dir_all(&root).unwrap();
        let root_s = root.to_string_lossy().to_string();

        // File note.txt il cui contenuto (oltre soglia) viene indicizzato.
        let note = format!("zebracorn marker line\n{}", "log filler line\n".repeat(120));
        std::fs::write(root.join("note.txt"), &note).unwrap();

        let idx = dispatch(
            "ctx_index_text",
            &json!({
                "projectRoot": root_s,
                "content": note,
                "source": "note.txt",
                "sessionId": "s1",
                "category": "file",
                "thresholdBytes": 1024
            }),
            &state,
        )
        .unwrap();
        assert_eq!(idx["compressed"], json!(true));
        assert_eq!(idx["indexed"], json!(true));

        let hits = dispatch(
            "ctx_search",
            &json!({ "projectRoot": root_s, "query": "zebracorn" }),
            &state,
        )
        .unwrap();
        assert!(hits.as_array().map(|a| !a.is_empty()).unwrap_or(false));

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn lan_mesh_beacon_roundtrip_via_dispatch() {
        let state = ServerState::default();
        let v = dispatch(
            "announce_lan_beacon",
            &json!({
                "nodeId": "self-node",
                "alias": "Test",
                "tier": "S",
                "ramGb": 16.0,
                "gpuVramGb": 0.0,
                "estimatedTflops": 1.0,
                "isSharing": true,
                "workerReady": true,
                "engineBackend": "ollama",
                "models": []
            }),
            &state,
        )
        .unwrap();
        assert!(v.as_array().is_some());

        let peers = dispatch("get_lan_peers", &json!({}), &state).unwrap();
        assert!(peers.as_array().is_some());
    }

    #[test]
    fn stop_llama_server_via_dispatch_is_ok() {
        let state = ServerState::default();
        let v = dispatch("stop_llama_server", &json!({}), &state).unwrap();
        assert_eq!(v, json!(null));
    }

    #[test]
    fn voice_status_via_dispatch_is_ok() {
        let state = ServerState::default();
        let v = dispatch("get_voice_dictation_status", &json!({}), &state).unwrap();
        assert!(v["wsUrl"].as_str().unwrap().starts_with("ws://127.0.0.1:"));
    }

    #[test]
    fn clear_project_rag_via_dispatch_requires_root() {
        let state = ServerState::default();
        assert!(dispatch("clear_project_rag", &json!({}), &state).is_err());
        let tmp = std::env::temp_dir().join("syndai-rag-clear-test");
        let _ = std::fs::create_dir_all(&tmp);
        let v = dispatch("clear_project_rag", &json!({ "projectRoot": tmp.to_string_lossy() }), &state).unwrap();
        assert_eq!(v, json!(null));
    }

    #[test]
    fn cancel_training_job_via_dispatch_ok() {
        let state = ServerState::default();
        let v = dispatch("cancel_training_job", &json!({ "jobId": "nope" }), &state).unwrap();
        assert_eq!(v, Value::Null);
    }

    #[test]
    fn get_engine_recommendation_via_dispatch_ok() {
        let state = ServerState::default();
        let v = dispatch("get_engine_recommendation", &Value::Null, &state).unwrap();
        assert!(v["modelId"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
        assert!(v["tierProfile"].is_string());
    }
}