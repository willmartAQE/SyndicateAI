//! Canale di notifica push (server → client) per streaming/progress.
use serde_json::Value;
use std::sync::Arc;

/// Callback iniettata che emette una notifica `(name, payload)` verso il client.
pub type NotifyFn = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// Sink no-op (test, o client che non supporta notifiche).
pub fn noop() -> NotifyFn {
    Arc::new(|_, _| {})
}
