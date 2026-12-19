//! Utility di rete condivise: URL di default dei servizi locali e normalizzazione.
//!
//! Estratto da `src-tauri/src/main.rs`: qui non c'è alcuna dipendenza da Tauri.

/// Endpoint di default del runtime locale Ollama.
pub const DEFAULT_OLLAMA_URL: &str = "http://localhost:11434";

/// Server di coordinamento di default (Sharing Mode / heartbeat).
pub const DEFAULT_SERVER_URL: &str = "https://synd-ai-wm-01.fly.dev";

/// Normalizza gli URL rimuovendo eventuali slash finali.
pub fn normalize_base_url(input: Option<String>, fallback: &str) -> String {
    let raw = input.unwrap_or_else(|| fallback.to_string());
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}
