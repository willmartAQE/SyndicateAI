//! Adapter sottile per il mesh LAN.
//!
//! La logica (beacon UDP, registry dei peer, TTL) vive in
//! `syndicate_core::lan_mesh`. Qui restano solo i `#[tauri::command]` che
//! delegano al core, mantenuti per compatibilità con l'`invoke_handler` di
//! `main.rs`.

use syndicate_core::lan_mesh::{AnnounceLanInput, LanPeerInfo};

#[tauri::command]
pub fn announce_lan_beacon(input: AnnounceLanInput) -> Result<Vec<LanPeerInfo>, String> {
    syndicate_core::lan_mesh::announce_lan_beacon(input)
}

#[tauri::command]
pub fn get_lan_peers() -> Result<Vec<LanPeerInfo>, String> {
    syndicate_core::lan_mesh::get_lan_peers()
}
