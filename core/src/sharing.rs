//! Sharing Mode: registrazione del nodo sul server di coordinamento e loop di heartbeat.
//!
//! Estratto da `src-tauri/src/main.rs` (Fase 1 del re-platforming). La logica è pura
//! rispetto all'host: lo spawn dei binari è **iniettato** (`F: Fn(&str) -> Command`),
//! le notifiche push (`synd-heartbeat`/`synd-error`/`synd-auth-expired`) passano per
//! [`crate::notify::NotifyFn`] e lo stato mutabile condiviso (node id, token, server,
//! flag di condivisione) è un [`SharingState`] a base di `Arc`, così il loop in
//! background può clonarne i riferimenti esattamente come faceva l'`AppState` di Tauri.

use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::net::{normalize_base_url, DEFAULT_SERVER_URL};
use crate::notify::NotifyFn;

/// Intervallo tra due heartbeat consecutivi.
pub const HEARTBEAT_INTERVAL_SECS: u64 = 5;

/// Stato mutabile condiviso della Sharing Mode. Nel sidecar è un campo di
/// [`crate::ServerState`]; in Tauri è costruito clonando gli `Arc` di `AppState`.
#[derive(Clone)]
pub struct SharingState {
    pub node_id: Arc<Mutex<Option<String>>>,
    pub auth_token: Arc<Mutex<Option<String>>>,
    pub server_url: Arc<Mutex<String>>,
    pub is_sharing: Arc<AtomicBool>,
    pub task_id: Arc<AtomicU64>,
}

impl Default for SharingState {
    fn default() -> Self {
        Self {
            node_id: Arc::new(Mutex::new(None)),
            auth_token: Arc::new(Mutex::new(None)),
            server_url: Arc::new(Mutex::new(DEFAULT_SERVER_URL.to_string())),
            is_sharing: Arc::new(AtomicBool::new(false)),
            task_id: Arc::new(AtomicU64::new(0)),
        }
    }
}

/// Parametri di ingresso di `start_sharing_mode`.
#[derive(Debug, Clone, Default)]
pub struct StartSharingInput {
    pub server_url: Option<String>,
    pub node_name: Option<String>,
    pub existing_node_id: Option<String>,
    pub auth_token: Option<String>,
    pub public_key: Option<String>,
    pub auth_timestamp: Option<u64>,
    pub signature: Option<String>,
}

/// Stato restituito dai comandi di avvio/arresto della Sharing Mode (sorgente unica).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharingStatus {
    pub is_sharing: bool,
    pub node_id: Option<String>,
    pub tier: Option<String>,
    pub credits: f64,
    pub server_url: String,
    pub message: String,
    pub auth_token: Option<String>,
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

/// Costruisce il payload di notifica `synd-heartbeat` a partire dalla risposta del server.
fn heartbeat_payload(response: ServerHeartbeatResponse, is_sharing: bool) -> HeartbeatEventPayload {
    HeartbeatEventPayload {
        node_id: response.node_id,
        tier: response.tier,
        credits: response.credits,
        credits_time_for_compute: response.credits_time_for_compute,
        credits_earned_from_compute: response.credits_earned_from_compute,
        credits_spent_on_compute: response.credits_spent_on_compute,
        earned_this_tick: response.earned_this_tick,
        is_sharing,
        online_nodes: response.online_nodes,
        sharing_nodes: response.sharing_nodes,
        live_cpu_cores: response.live_cpu_cores,
        live_ram_gb: response.live_ram_gb,
        live_vram_gb: response.live_vram_gb,
        live_measured_cpu_gflops: response.live_measured_cpu_gflops,
        live_estimated_tflops: response.live_estimated_tflops,
        sharing_cpu_cores: response.sharing_cpu_cores,
        sharing_ram_gb: response.sharing_ram_gb,
        sharing_vram_gb: response.sharing_vram_gb,
        sharing_measured_cpu_gflops: response.sharing_measured_cpu_gflops,
        sharing_estimated_tflops: response.sharing_estimated_tflops,
        last_heartbeat: response.last_heartbeat,
    }
}

/// Emette il payload heartbeat come notifica `synd-heartbeat`.
fn emit_heartbeat(notify: &NotifyFn, payload: &HeartbeatEventPayload) {
    let value = serde_json::to_value(payload).unwrap_or(Value::Null);
    notify("synd-heartbeat", value);
}

/// Sopprime i primi errori di rete transitori, notificandone uno ogni 6 fallimenti.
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
            .json(&json!({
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

/// Costruisce il body JSON di `POST /register` includendo la capacità fast e con offload RAM (HATR Pillar B).
pub fn build_register_body(
    specs: &crate::engine::HardwareSpecs,
    preferred_name: &str,
    input: &StartSharingInput,
) -> Value {
    let max_params_fast = crate::engine::max_safe_params_fast(specs.gpu_vram_gb, specs.ram_gb);
    let max_params_usable = crate::engine::max_safe_params_usable(specs.gpu_vram_gb, specs.ram_gb);
    let mut register_body = json!({
        "nodeId": input.existing_node_id,
        "name": preferred_name,
        "cpuModel": specs.cpu_model,
        "cpuCores": specs.cpu_cores,
        "ramGb": specs.ram_gb,
        "gpuName": specs.gpu_name,
        "gpuVramGb": specs.gpu_vram_gb,
        "gpuCount": specs.gpu_count,
        "measuredCpuGflops": specs.measured_cpu_gflops,
        "maxParamsFast": max_params_fast,
        "maxParamsUsable": max_params_usable,
        "memoryOffloadCapable": max_params_usable > max_params_fast,
    });
    if let (Some(ref pk), Some(ts), Some(ref sig)) =
        (&input.public_key, input.auth_timestamp, &input.signature)
    {
        if let Some(obj) = register_body.as_object_mut() {
            obj.insert("publicKey".to_string(), json!(pk));
            obj.insert("authTimestamp".to_string(), json!(ts));
            obj.insert("signature".to_string(), json!(sig));
        }
    }
    register_body
}

/// Registra il nodo sul server di coordinamento e avvia il loop di heartbeat ogni 5 secondi.
pub async fn start_sharing_mode<F>(
    client: &reqwest::Client,
    notify: &NotifyFn,
    spawn: &F,
    sharing: &SharingState,
    input: StartSharingInput,
) -> Result<SharingStatus, String>
where
    F: Fn(&str) -> Command,
{
    let resolved_server = normalize_base_url(input.server_url.clone(), DEFAULT_SERVER_URL);
    let specs = crate::engine::collect_hardware_specs(spawn);
    let preferred_name = input
        .node_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| specs.node_label.clone());

    let register_url = format!("{}/register", resolved_server);
    let register_body = build_register_body(&specs, &preferred_name, &input);

    let register_resp = client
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
        return Err(format!("Registrazione nodo fallita (HTTP {}): {}", status, text));
    }

    let registered = register_resp
        .json::<ServerRegisterResponse>()
        .await
        .map_err(|e| format!("Risposta di registrazione non valida: {}", e))?;

    let resolved_token = registered
        .auth_token
        .clone()
        .or(input.auth_token)
        .filter(|s| !s.trim().is_empty());

    // Salva lo stato corrente di condivisione e genera un nuovo task ID univoco.
    *sharing.node_id.lock().map_err(|e| e.to_string())? = Some(registered.node_id.clone());
    *sharing.auth_token.lock().map_err(|e| e.to_string())? = resolved_token.clone();
    *sharing.server_url.lock().map_err(|e| e.to_string())? = resolved_server.clone();

    sharing.is_sharing.store(true, Ordering::SeqCst);
    let current_task_id = sharing.task_id.fetch_add(1, Ordering::SeqCst) + 1;

    // Invia subito il primo heartbeat di attivazione per avviare il timer crediti sul server.
    let heartbeat_url = format!("{}/heartbeat", resolved_server);
    let mut initial_credits = registered.credits;
    let mut first_req = client
        .post(&heartbeat_url)
        .timeout(Duration::from_secs(5))
        .json(&json!({
            "nodeId": registered.node_id,
            "sharing": true
        }));
    if let Some(ref tok) = resolved_token {
        first_req = first_req.header("X-Synd-Token", tok);
    }
    if let Ok(first_hb) = first_req.send().await {
        if let Ok(parsed_hb) = first_hb.json::<ServerHeartbeatResponse>().await {
            initial_credits = parsed_hb.credits;
            let is_sharing = parsed_hb.is_sharing;
            emit_heartbeat(notify, &heartbeat_payload(parsed_hb, is_sharing));
        }
    }

    // Clona i riferimenti per il task asincrono in background.
    let client = client.clone();
    let is_sharing_flag = Arc::clone(&sharing.is_sharing);
    let task_counter = Arc::clone(&sharing.task_id);
    let node_id_clone = registered.node_id.clone();
    let auth_token_ref = Arc::clone(&sharing.auth_token);
    let server_clone = resolved_server.clone();
    let notify = notify.clone();

    crate::runtime().spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(HEARTBEAT_INTERVAL_SECS));
        // Consuma il primo tick immediato: il ping iniziale è già stato inviato.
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
            match send_heartbeat_request(&client, &hb_url, &node_id_clone, current_tok.as_deref())
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    consecutive_401 = 0;
                    consecutive_network_errors = 0;
                    if let Ok(parsed) = resp.json::<ServerHeartbeatResponse>().await {
                        let is_sharing = parsed.is_sharing;
                        emit_heartbeat(&notify, &heartbeat_payload(parsed, is_sharing));
                    }
                }
                Ok(resp) if resp.status() == reqwest::StatusCode::UNAUTHORIZED => {
                    consecutive_network_errors = 0;
                    consecutive_401 = consecutive_401.saturating_add(1);
                    notify("synd-auth-expired", Value::String("401".to_string()));
                    if consecutive_401 >= 2 {
                        notify(
                            "synd-error",
                            Value::String(format!(
                                "Heartbeat rifiutato dal server (HTTP {}).",
                                resp.status()
                            )),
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
                    notify(
                        "synd-error",
                        Value::String(format!(
                            "Heartbeat rifiutato dal server (HTTP {}).",
                            resp.status()
                        )),
                    );
                }
                Err(_) => {
                    consecutive_network_errors = consecutive_network_errors.saturating_add(1);
                    if should_emit_heartbeat_network_error(consecutive_network_errors) {
                        notify(
                            "synd-error",
                            Value::String(
                                "Server di coordinamento momentaneamente non raggiungibile."
                                    .to_string(),
                            ),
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
pub async fn stop_sharing_mode(
    client: &reqwest::Client,
    notify: &NotifyFn,
    sharing: &SharingState,
) -> Result<SharingStatus, String> {
    sharing.is_sharing.store(false, Ordering::SeqCst);
    sharing.task_id.fetch_add(1, Ordering::SeqCst);

    let current_node_id = sharing.node_id.lock().map_err(|e| e.to_string())?.clone();
    let current_auth_token = sharing.auth_token.lock().map_err(|e| e.to_string())?.clone();
    let current_server_url = sharing.server_url.lock().map_err(|e| e.to_string())?.clone();

    let mut credits = 0.0;
    let mut tier = None;

    if let Some(ref nid) = current_node_id {
        let hb_url = format!("{}/heartbeat", current_server_url);
        let mut stop_req = client
            .post(&hb_url)
            .timeout(Duration::from_secs(3))
            .json(&json!({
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
                emit_heartbeat(notify, &heartbeat_payload(parsed, false));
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

/// Aggiorna l'authToken live; se revocato (`None`), ferma subito il loop heartbeat.
pub fn sync_auth_token(sharing: &SharingState, auth_token: Option<String>) -> Result<(), String> {
    let cleaned = auth_token.filter(|s| !s.trim().is_empty());
    let revoked = cleaned.is_none();
    {
        let mut tok = sharing.auth_token.lock().map_err(|e| e.to_string())?;
        *tok = cleaned;
    }
    if revoked {
        sharing.is_sharing.store(false, Ordering::SeqCst);
        sharing.task_id.fetch_add(1, Ordering::SeqCst);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suppresses_transient_heartbeat_network_errors_until_consecutive_threshold() {
        assert!(!should_emit_heartbeat_network_error(1));
        assert!(!should_emit_heartbeat_network_error(2));
        assert!(should_emit_heartbeat_network_error(3));
        assert!(!should_emit_heartbeat_network_error(4));
        assert!(!should_emit_heartbeat_network_error(8));
        assert!(should_emit_heartbeat_network_error(9));
    }

    #[test]
    fn sync_auth_token_revocation_stops_heartbeat() {
        let sharing = SharingState::default();
        sharing.is_sharing.store(true, Ordering::SeqCst);
        let token_before = sharing.task_id.load(Ordering::SeqCst);

        // Token non vuoto: aggiorna senza fermare la condivisione.
        sync_auth_token(&sharing, Some("abc".to_string())).unwrap();
        assert_eq!(sharing.auth_token.lock().unwrap().as_deref(), Some("abc"));
        assert!(sharing.is_sharing.load(Ordering::SeqCst));

        // Revoca (None): ferma la condivisione e incrementa il task id.
        sync_auth_token(&sharing, None).unwrap();
        assert!(sharing.auth_token.lock().unwrap().is_none());
        assert!(!sharing.is_sharing.load(Ordering::SeqCst));
        assert!(sharing.task_id.load(Ordering::SeqCst) > token_before);
    }

    #[test]
    fn build_register_body_declares_fast_and_usable_offload_capacity() {
        let tier_b_specs = crate::engine::HardwareSpecs {
            cpu_model: "AMD Ryzen 5 5600".to_string(),
            cpu_cores: 6,
            ram_gb: 16.0,
            gpu_name: Some("NVIDIA GeForce RTX 3060 Laptop".to_string()),
            gpu_vram_gb: 6.0,
            gpu_count: 1,
            measured_cpu_gflops: 180.0,
            measured_ram_bw_gbs: 36.0,
            estimated_gpu_tflops: 7.5,
            estimated_total_tflops: 7.68,
            os: "Linux".to_string(),
            node_label: "SYND-TierB".to_string(),
        };
        let input = StartSharingInput {
            existing_node_id: Some("node-123".to_string()),
            ..Default::default()
        };
        let body = build_register_body(&tier_b_specs, "SYND-TierB", &input);
        assert_eq!(body["maxParamsFast"], json!(8.5));
        assert_eq!(body["maxParamsUsable"], json!(16.0));
        assert_eq!(body["memoryOffloadCapable"], json!(true));

        let low_ram_specs = crate::engine::HardwareSpecs {
            ram_gb: 4.0,
            gpu_name: None,
            gpu_vram_gb: 0.0,
            ..tier_b_specs
        };
        let low_body = build_register_body(&low_ram_specs, "SYND-Low", &StartSharingInput::default());
        assert_eq!(low_body["maxParamsFast"], json!(4.2));
        assert_eq!(low_body["maxParamsUsable"], json!(4.2));
        assert_eq!(low_body["memoryOffloadCapable"], json!(false));
    }
}
