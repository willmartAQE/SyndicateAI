//! # syndicate-core
//!
//! Sidecar di Syndicate AI. Espone la logica di business del core via JSON-RPC 2.0
//! su stdio, **senza alcuna dipendenza da Tauri**. È avviato come processo figlio
//! dall'extension host (o dall'app Tauri legacy), e comunica tramite il framing
//! definito in [`protocol`].

pub mod context_index;
pub mod engine;
pub mod external_links;
pub mod git;
pub mod handlers;
pub mod lan_mesh;
pub mod llama_runtime;
pub mod net;
pub mod notify;
pub mod paths;
pub mod project;
pub mod protocol;
pub mod rag;
pub mod sandbox;
pub mod search;
pub mod sharing;
pub mod trainer;
pub mod update;
pub mod validation;
pub mod voice_runtime;
pub mod worker;

use std::io::{self, BufReader, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use protocol::{read_message, write_message, RpcNotification, RpcRequest, RpcResponse};
use serde_json::{json, Value};

/// Intervallo di default delle notifiche `heartbeat`.
pub const DEFAULT_HEARTBEAT: Duration = Duration::from_secs(5);

pub(crate) fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Stato condiviso minimo del server (registro nodo, contatore heartbeat, ultimo checkpoint git).
#[derive(Default)]
pub struct ServerState {
    pub node_id: Mutex<Option<String>>,
    pub heartbeat_seq: AtomicU64,
    /// SHA dell'ultimo checkpoint git per il progetto attivo (parallelo ad `AgentState` di Tauri).
    pub checkpoint_sha: Mutex<Option<String>>,
    /// Sink di notifica push (impostato in `run_stdio`; assente nei test).
    pub notify: OnceLock<notify::NotifyFn>,
    /// Client HTTP condiviso per i comandi di rete (download modelli, ecc.).
    pub http_client: reqwest::Client,
    /// Flag di annullamento del download modelli.
    pub cancel_model_install: Arc<AtomicBool>,
    /// Registro dei job di training annullabili (parallelo ad `AppState` di Tauri).
    pub worker_cancellations: crate::trainer::TrainerCancellations,
    /// Stato mutabile della Sharing Mode (node id, token, server, flag di condivisione).
    pub sharing: crate::sharing::SharingState,
}

static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

/// Runtime tokio condiviso per i comandi async (download/launch processi).
pub fn runtime() -> &'static tokio::runtime::Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Runtime::new().expect("impossibile creare il runtime tokio")
    })
}

/// Avvia il server JSON-RPC su stdio reali. Ritorna quando l'input viene chiuso.
pub fn run_stdio() -> io::Result<()> {
    let state = Arc::new(ServerState::default());
    let writer = Arc::new(Mutex::new(io::BufWriter::new(io::stdout())));

    // Installa il sink di notifica push (server → client) sul writer condiviso.
    let sink_writer = writer.clone();
    let _ = state.notify.set(Arc::new(move |name: &str, params: Value| {
        let notification = RpcNotification::new(name, params);
        if let Ok(payload) = serde_json::to_string(&notification) {
            if let Ok(mut guard) = sink_writer.lock() {
                let _ = write_message(&mut *guard, &payload);
            }
        }
    }));

    // Intervallo heartbeat sovrascrivibile via env (utile ai test e al tuning).
    let heartbeat = std::env::var("SYNDICATE_HEARTBEAT_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(Duration::from_millis)
        .unwrap_or(DEFAULT_HEARTBEAT);
    serve(io::stdin(), writer, state, Some(heartbeat))
}

/// Entry point testabile: `serve` non tocca stdin/stdout reali.
///
/// `heartbeat`: intervallo delle notifiche push; `None` per disattivarle (usato nei test).
pub fn serve<R, W>(
    reader: R,
    writer: Arc<Mutex<W>>,
    state: Arc<ServerState>,
    heartbeat: Option<Duration>,
) -> io::Result<()>
where
    R: Read,
    W: Write + Send + 'static,
{
    if let Some(interval) = heartbeat {
        spawn_heartbeat(writer.clone(), state.clone(), interval);
    }

    let mut reader = BufReader::new(reader);
    while let Some(raw) = read_message(&mut reader)? {
        let Some(response) = handle_raw(&raw, &state) else {
            continue; // notifica (senza id): nessuna risposta
        };
        let payload = match serde_json::to_string(&response) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let mut guard = writer.lock().expect("writer lock poisoned");
        write_message(&mut *guard, &payload)?;
    }
    Ok(())
}

/// Interpreta un messaggio grezzo e produce la risposta (o `None` se è una notifica).
pub fn handle_raw(raw: &str, state: &ServerState) -> Option<RpcResponse> {
    let request: RpcRequest = match serde_json::from_str(raw) {
        Ok(r) => r,
        Err(_) => {
            return Some(RpcResponse::err(
                Value::Null,
                protocol::RpcError {
                    code: protocol::ERR_PARSE,
                    message: "parse error: invalid JSON".to_string(),
                },
            ));
        }
    };

    let outcome = handlers::dispatch(&request.method, &request.params, state);
    match request.id {
        Some(id) => Some(match outcome {
            Ok(result) => RpcResponse::ok(id, result),
            Err(error) => RpcResponse::err(id, error),
        }),
        None => None,
    }
}

/// Thread di background che emette `heartbeat` a intervalli regolari.
fn spawn_heartbeat<W>(writer: Arc<Mutex<W>>, state: Arc<ServerState>, interval: Duration)
where
    W: Write + Send + 'static,
{
    thread::spawn(move || loop {
        thread::sleep(interval);
        let seq = state.heartbeat_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let node_id = state.node_id.lock().expect("state lock poisoned").clone();
        let notification = RpcNotification::new(
            "heartbeat",
            json!({ "seq": seq, "ts": now_ms(), "nodeId": node_id }),
        );
        let payload = match serde_json::to_string(&notification) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let mut guard = match writer.lock() {
            Ok(g) => g,
            Err(_) => break,
        };
        if write_message(&mut *guard, &payload).is_err() {
            break; // pipe chiuso: il client è morto
        }
    });
}

#[cfg(test)]
mod tests {
    use super::protocol::read_message;
    use super::protocol::write_message;
    use super::*;
    use serde_json::{json, Value};
    use std::io::Cursor;

    fn frame(messages: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        for m in messages {
            write_message(&mut out, m).unwrap();
        }
        out
    }

    fn drain(bytes: Vec<u8>) -> Vec<Value> {
        let mut reader = Cursor::new(bytes);
        let mut out = Vec::new();
        while let Some(msg) = read_message(&mut reader).unwrap() {
            out.push(serde_json::from_str::<Value>(&msg).unwrap());
        }
        out
    }

    #[test]
    fn serve_answers_requests_in_order_and_skips_notifications() {
        let input = frame(&[
            r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":2,"method":"echo","params":{"value":42}}"#,
            r#"{"jsonrpc":"2.0","id":3,"method":"does_not_exist"}"#,
        ]);
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        serve(Cursor::new(input), out.clone(), Arc::new(ServerState::default()), None).unwrap();

        let responses = drain(out.lock().unwrap().clone());
        assert_eq!(responses.len(), 3);
        assert_eq!(responses[0]["id"], json!(1));
        assert_eq!(responses[0]["result"]["pong"], json!(true));
        assert_eq!(responses[1]["result"]["value"], json!(42));
        assert_eq!(responses[2]["error"]["code"], json!(protocol::ERR_METHOD_NOT_FOUND));
    }

    #[test]
    fn parse_error_returns_jsonrpc_error_with_null_id() {
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        serve(Cursor::new(frame(&["{not json"])), out.clone(), Arc::new(ServerState::default()), None)
            .unwrap();
        let responses = drain(out.lock().unwrap().clone());
        assert_eq!(responses.len(), 1);
        assert_eq!(responses[0]["id"], Value::Null);
        assert_eq!(responses[0]["error"]["code"], json!(protocol::ERR_PARSE));
    }

    #[test]
    fn client_notification_gets_no_response() {
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let input = frame(&[r#"{"jsonrpc":"2.0","method":"ping"}"#]);
        serve(Cursor::new(input), out.clone(), Arc::new(ServerState::default()), None).unwrap();
        assert!(drain(out.lock().unwrap().clone()).is_empty());
    }
}
