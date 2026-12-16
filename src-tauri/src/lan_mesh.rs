use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const LAN_PORT: u16 = 47891;
const LAN_MULTICAST_ADDR: Ipv4Addr = Ipv4Addr::new(239, 255, 77, 88);
const LAN_PEER_TTL_MS: u64 = 18_000;
const BEACON_MAGIC: &str = "SYND_LAN_V1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanBeaconPayload {
    pub magic: String,
    pub node_id: String,
    pub alias: String,
    pub tier: String,
    pub ram_gb: f64,
    pub gpu_vram_gb: f64,
    pub estimated_tflops: f64,
    pub is_sharing: bool,
    pub worker_ready: bool,
    pub engine_backend: String,
    pub models: Vec<String>,
    #[serde(default)]
    pub coordinator_port: Option<u16>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanPeerInfo {
    pub node_id: String,
    pub alias: String,
    pub ip: String,
    pub tier: String,
    pub ram_gb: f64,
    pub gpu_vram_gb: f64,
    pub estimated_tflops: f64,
    pub is_sharing: bool,
    pub worker_ready: bool,
    pub engine_backend: String,
    pub models: Vec<String>,
    pub coordinator_url: Option<String>,
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnounceLanInput {
    pub node_id: String,
    pub alias: String,
    pub tier: String,
    pub ram_gb: f64,
    pub gpu_vram_gb: f64,
    pub estimated_tflops: f64,
    pub is_sharing: bool,
    pub worker_ready: bool,
    pub engine_backend: String,
    pub models: Vec<String>,
    pub coordinator_port: Option<u16>,
}

static LAN_PEERS: OnceLock<Mutex<HashMap<String, LanPeerInfo>>> = OnceLock::new();
static SELF_BEACON: OnceLock<Mutex<Option<LanBeaconPayload>>> = OnceLock::new();
static LISTENER_STARTED: OnceLock<Mutex<bool>> = OnceLock::new();

fn peers_map() -> &'static Mutex<HashMap<String, LanPeerInfo>> {
    LAN_PEERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn self_beacon_slot() -> &'static Mutex<Option<LanBeaconPayload>> {
    SELF_BEACON.get_or_init(|| Mutex::new(None))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn serialize_lan_beacon(input: &AnnounceLanInput, timestamp_ms: u64) -> Option<String> {
    if input.node_id.trim().is_empty() {
        return None;
    }
    let payload = LanBeaconPayload {
        magic: BEACON_MAGIC.to_string(),
        node_id: input.node_id.trim().to_string(),
        alias: input.alias.trim().chars().take(48).collect(),
        tier: input.tier.trim().to_string(),
        ram_gb: input.ram_gb,
        gpu_vram_gb: input.gpu_vram_gb,
        estimated_tflops: input.estimated_tflops,
        is_sharing: input.is_sharing,
        worker_ready: input.worker_ready,
        engine_backend: input.engine_backend.trim().to_string(),
        models: input
            .models
            .iter()
            .take(16)
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty())
            .collect(),
        coordinator_port: input.coordinator_port,
        timestamp_ms,
    };
    serde_json::to_string(&payload).ok()
}

pub fn parse_lan_beacon(raw: &[u8], sender_ip: IpAddr, received_at_ms: u64) -> Option<LanPeerInfo> {
    if raw.len() > 8192 {
        return None;
    }
    let parsed: LanBeaconPayload = serde_json::from_slice(raw).ok()?;
    if parsed.magic != BEACON_MAGIC || parsed.node_id.trim().is_empty() {
        return None;
    }
    let ip_str = sender_ip.to_string();
    let coordinator_url = parsed
        .coordinator_port
        .filter(|&p| p > 0)
        .map(|p| format!("http://{}:{}", ip_str, p));
    Some(LanPeerInfo {
        node_id: parsed.node_id,
        alias: parsed.alias,
        ip: ip_str,
        tier: parsed.tier,
        ram_gb: parsed.ram_gb,
        gpu_vram_gb: parsed.gpu_vram_gb,
        estimated_tflops: parsed.estimated_tflops,
        is_sharing: parsed.is_sharing,
        worker_ready: parsed.worker_ready,
        engine_backend: parsed.engine_backend,
        models: parsed.models,
        coordinator_url,
        last_seen_ms: received_at_ms,
    })
}

pub fn upsert_and_prune_peers(
    map: &mut HashMap<String, LanPeerInfo>,
    incoming: LanPeerInfo,
    self_node_id: Option<&str>,
    now_ms: u64,
) {
    if self_node_id == Some(incoming.node_id.as_str()) {
        return;
    }
    map.insert(incoming.node_id.clone(), incoming);
    map.retain(|_, peer| now_ms.saturating_sub(peer.last_seen_ms) <= LAN_PEER_TTL_MS);
}

fn ensure_listener_started() {
    let lock = LISTENER_STARTED.get_or_init(|| Mutex::new(false));
    let Ok(mut started) = lock.lock() else {
        return;
    };
    if *started {
        return;
    }
    *started = true;

    std::thread::spawn(|| {
        let bind_addr = SocketAddr::from((Ipv4Addr::UNSPECIFIED, LAN_PORT));
        let Ok(sock) = UdpSocket::bind(bind_addr) else {
            return;
        };
        let _ = sock.join_multicast_v4(&LAN_MULTICAST_ADDR, &Ipv4Addr::UNSPECIFIED);
        let _ = sock.set_broadcast(true);
        let _ = sock.set_read_timeout(Some(Duration::from_millis(800)));

        let mut buf = [0u8; 8192];
        loop {
            match sock.recv_from(&mut buf) {
                Ok((len, src)) => {
                    let now_ms = now_epoch_ms();
                    let self_id = self_beacon_slot()
                        .lock()
                        .ok()
                        .and_then(|g| g.as_ref().map(|b| b.node_id.clone()));
                    if let Some(peer) = parse_lan_beacon(&buf[..len], src.ip(), now_ms) {
                        if let Ok(mut map) = peers_map().lock() {
                            upsert_and_prune_peers(&mut map, peer, self_id.as_deref(), now_ms);
                        }
                    }
                }
                Err(_) => {
                    // Timeout periodico: pulisce i peer scaduti
                    let now_ms = now_epoch_ms();
                    if let Ok(mut map) = peers_map().lock() {
                        map.retain(|_, peer| now_ms.saturating_sub(peer.last_seen_ms) <= LAN_PEER_TTL_MS);
                    }
                }
            }
        }
    });
}

fn broadcast_beacon_once(serialized: &str) {
    let Ok(sock) = UdpSocket::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0))) else {
        return;
    };
    let _ = sock.set_broadcast(true);
    let _ = sock.send_to(
        serialized.as_bytes(),
        SocketAddr::from((LAN_MULTICAST_ADDR, LAN_PORT)),
    );
    let _ = sock.send_to(
        serialized.as_bytes(),
        SocketAddr::from((Ipv4Addr::BROADCAST, LAN_PORT)),
    );
}

#[tauri::command]
pub fn announce_lan_beacon(input: AnnounceLanInput) -> Result<Vec<LanPeerInfo>, String> {
    ensure_listener_started();
    let now_ms = now_epoch_ms();
    if let Some(json) = serialize_lan_beacon(&input, now_ms) {
        if let Ok(parsed) = serde_json::from_str::<LanBeaconPayload>(&json) {
            if let Ok(mut slot) = self_beacon_slot().lock() {
                *slot = Some(parsed);
            }
        }
        let payload_copy = Arc::new(json);
        std::thread::spawn(move || {
            broadcast_beacon_once(&payload_copy);
        });
    }
    get_lan_peers()
}

#[tauri::command]
pub fn get_lan_peers() -> Result<Vec<LanPeerInfo>, String> {
    ensure_listener_started();
    let now_ms = now_epoch_ms();
    let mut map = peers_map().lock().map_err(|e| e.to_string())?;
    map.retain(|_, peer| now_ms.saturating_sub(peer.last_seen_ms) <= LAN_PEER_TTL_MS);
    let mut list: Vec<LanPeerInfo> = map.values().cloned().collect();
    list.sort_by(|a, b| {
        b.estimated_tflops
            .partial_cmp(&a.estimated_tflops)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.node_id.cmp(&b.node_id))
    });
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_parses_and_prunes_lan_beacons_without_external_deps() {
        let input = AnnounceLanInput {
            node_id: "peer-abc".to_string(),
            alias: "Studio-Mac".to_string(),
            tier: "S".to_string(),
            ram_gb: 64.0,
            gpu_vram_gb: 48.0,
            estimated_tflops: 18.5,
            is_sharing: true,
            worker_ready: true,
            engine_backend: "llama.cpp".to_string(),
            models: vec!["qwen2.5-coder:14b".to_string()],
            coordinator_port: Some(3001),
        };
        let encoded = serialize_lan_beacon(&input, 100_000).expect("valid beacon");
        let parsed = parse_lan_beacon(
            encoded.as_bytes(),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)),
            100_500,
        )
        .expect("should parse valid beacon");
        assert_eq!(parsed.node_id, "peer-abc");
        assert_eq!(parsed.coordinator_url.as_deref(), Some("http://192.168.1.42:3001"));

        let mut map = HashMap::new();
        // Self node deve essere ignorato
        upsert_and_prune_peers(&mut map, parsed.clone(), Some("peer-abc"), 100_500);
        assert!(map.is_empty());

        // Peer remoto entra e poi scade dopo TTL (18s)
        upsert_and_prune_peers(&mut map, parsed, Some("other-node"), 100_500);
        assert_eq!(map.len(), 1);
        let fresh = LanPeerInfo {
            node_id: "peer-fresh".to_string(),
            alias: "Linux-GPU".to_string(),
            ip: "192.168.1.43".to_string(),
            tier: "A".to_string(),
            ram_gb: 32.0,
            gpu_vram_gb: 12.0,
            estimated_tflops: 12.0,
            is_sharing: true,
            worker_ready: true,
            engine_backend: "ollama".to_string(),
            models: vec![],
            coordinator_url: None,
            last_seen_ms: 120_000,
        };
        upsert_and_prune_peers(&mut map, fresh, Some("other-node"), 120_000);
        assert_eq!(map.len(), 1);
        assert!(map.contains_key("peer-fresh"));
    }
}
