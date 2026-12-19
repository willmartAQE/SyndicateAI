//! Protocollo di trasporto: framing LSP-style + tipi JSON-RPC 2.0.
//!
//! Framing: ogni messaggio è preceduto da header `Content-Length: N\r\n\r\n`
//! e seguito da N byte di body JSON (UTF-8). È lo stesso schema usato da LSP,
//! quindi riusabile con client esistenti e debuggabile a mano.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, BufRead, Write};

/// Codici di errore standard JSON-RPC 2.0.
pub const ERR_PARSE: i64 = -32700;
pub const ERR_METHOD_NOT_FOUND: i64 = -32601;
/// Errore di policy (server-defined, range -32000..-32099): comando bloccato dalla sandbox.
pub const ERR_POLICY: i64 = -32001;

/// Richiesta in ingresso (dal client verso il core).
#[derive(Debug, Deserialize)]
pub struct RpcRequest {
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

/// Errore JSON-RPC.
#[derive(Debug, Serialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

/// Risposta in uscita (dal core verso il client).
#[derive(Debug, Serialize)]
pub struct RpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

impl RpcResponse {
    pub fn ok(id: Value, result: Value) -> Self {
        Self { jsonrpc: "2.0", id, result: Some(result), error: None }
    }

    pub fn err(id: Value, error: RpcError) -> Self {
        Self { jsonrpc: "2.0", id, result: None, error: Some(error) }
    }
}

/// Notifica in uscita (push server→client, senza id).
#[derive(Debug, Serialize)]
pub struct RpcNotification {
    pub jsonrpc: &'static str,
    pub method: String,
    pub params: Value,
}

impl RpcNotification {
    pub fn new(method: impl Into<String>, params: Value) -> Self {
        Self { jsonrpc: "2.0", method: method.into(), params }
    }
}

/// Legge un messaggio con framing `Content-Length`. Ritorna `None` a EOF.
pub fn read_message<R: BufRead>(reader: &mut R) -> io::Result<Option<String>> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            return Ok(None); // EOF pulito
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break; // fine degli header
        }
        if let Some(rest) = trimmed.strip_prefix("Content-Length:") {
            content_length = rest.trim().parse::<usize>().ok();
        }
    }

    let len = match content_length {
        Some(l) => l,
        None => return Ok(None),
    };
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf)?;
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

/// Scrive un messaggio con framing `Content-Length`.
pub fn write_message<W: Write>(writer: &mut W, payload: &str) -> io::Result<()> {
    write!(writer, "Content-Length: {}\r\n\r\n", payload.len())?;
    writer.write_all(payload.as_bytes())?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn framing_roundtrip() {
        let mut out: Vec<u8> = Vec::new();
        write_message(&mut out, r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#).unwrap();

        let mut reader = Cursor::new(out);
        let msg = read_message(&mut reader).unwrap().unwrap();
        assert_eq!(msg, r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#);

        // Dopo il primo messaggio, EOF.
        assert!(read_message(&mut reader).unwrap().is_none());
    }

    #[test]
    fn framing_reads_two_consecutive_messages() {
        let mut out: Vec<u8> = Vec::new();
        write_message(&mut out, r#"{"id":1}"#).unwrap();
        write_message(&mut out, r#"{"id":2}"#).unwrap();

        let mut reader = Cursor::new(out);
        assert_eq!(read_message(&mut reader).unwrap().unwrap(), r#"{"id":1}"#);
        assert_eq!(read_message(&mut reader).unwrap().unwrap(), r#"{"id":2}"#);
        assert!(read_message(&mut reader).unwrap().is_none());
    }
}
