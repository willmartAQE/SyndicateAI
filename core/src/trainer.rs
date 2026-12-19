//! Trainer di fine-tuning LoRA: probe ambiente, gestione dataset, training
//! locale/worker, salvataggio e fusione adattatori in Ollama.
//!
//! Estratto da `src-tauri/src/trainer.rs`: qui non c'è alcuna dipendenza da
//! Tauri. Le notifiche di avanzamento sono emesse tramite il sink [`NotifyFn`]
//! iniettato, la radice del progetto è ricevuta come parametro e lo spawn dei
//! processi passa attraverso la factory `spawn` iniettata.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, BufReader as AsyncBufReader};
use tokio::process::Command as TokioCommand;

use crate::notify::NotifyFn;

/// Registro condiviso dei job di training annullabili (jobId → flag).
pub type TrainerCancellations =
    Arc<std::sync::Mutex<HashMap<String, Arc<std::sync::atomic::AtomicBool>>>>;

pub const ALLOWED_HF_PREFIXES: &[&str] = &[
    "Qwen/Qwen2.5",
    "Qwen/Qwen3",
    "meta-llama/Llama-3",
    "mistralai/",
    "google/gemma",
    "deepseek-ai/",
    "codellama/",
    "bigcode/",
];

pub const RAW_ARTIFACT_CHUNK_BYTES: usize = 1_500_000;
const TRAINER_SCRIPT_SOURCE: &str = include_str!("../../scripts/train_lora.py");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainerEnvironmentStatus {
    pub python_found: bool,
    pub python_version: String,
    pub python_executable: String,
    pub venv_active: bool,
    pub torch_available: bool,
    pub cuda_available: bool,
    pub mps_available: bool,
    pub bitsandbytes_available: bool,
    pub peft_available: bool,
    pub transformers_available: bool,
    pub trl_available: bool,
    pub datasets_available: bool,
    pub gpu_vram_gb: f64,
    pub ready_for_lora: bool,
    pub ready_for_qlora: bool,
    pub training_backends: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetExampleInput {
    pub instruction: Option<String>,
    pub input: Option<String>,
    pub output: Option<String>,
    pub prompt: Option<String>,
    pub completion: Option<String>,
    pub messages: Option<Vec<serde_json::Value>>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetStats {
    pub total_examples: usize,
    pub dataset_path: String,
    pub last_updated_ms: u64,
    pub sample_previews: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingJobConfig {
    pub job_id: Option<String>,
    pub base_model_hf: String,
    pub ollama_model_name: String,
    pub method: String,
    pub epochs: u32,
    pub lora_rank: u32,
    pub learning_rate: f64,
    pub max_seq_len: u32,
    pub dataset_path: Option<String>,
    pub dataset_jsonl: Option<String>,
    pub hf_token: Option<String>,
    pub allow_any_model: Option<bool>,
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingLocalResult {
    pub job_id: String,
    pub adapter_dir: String,
    pub archive_path: String,
    pub archive_bytes: u64,
    pub merged_dir: Option<String>,
    pub ollama_model: Option<String>,
    pub samples_count: usize,
    pub final_loss: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerTrainingResult {
    pub job_id: String,
    pub chunks: Vec<String>,
    pub archive_bytes: u64,
    pub archive_sha256: String,
    pub dataset_sha256: String,
    pub samples_count: usize,
    pub final_loss: Option<f64>,
}

/// Calcola il digest SHA-256 esadecimale minuscolo in Rust puro (overhead nullo su prompt/chat).
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{:02x}", byte));
    }
    out
}

/// Verifica facoltativamente il SHA-256 atteso rispetto al payload reale e restituisce il digest effettivo.
pub fn verify_optional_sha256(
    bytes: &[u8],
    expected_hex: Option<&str>,
    label: &str,
) -> Result<String, String> {
    let actual = sha256_hex(bytes);
    if let Some(expected_raw) = expected_hex.map(str::trim).filter(|s| !s.is_empty()) {
        let expected_norm = expected_raw.to_ascii_lowercase();
        if expected_norm != actual {
            return Err(format!(
                "Integrità {} compromessa: SHA-256 atteso {} diverso da {}.",
                label,
                &expected_norm[..expected_norm.len().min(12)],
                &actual[..actual.len().min(12)]
            ));
        }
    }
    Ok(actual)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLoraAdapter {
    pub name: String,
    pub adapter_dir: String,
    pub base_model_hf: Option<String>,
    pub method: Option<String>,
    pub created_at_ms: u64,
    pub size_bytes: u64,
    pub has_merged_hf: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawProbeOutput {
    python_found: bool,
    python_version: Option<String>,
    torch_available: bool,
    cuda_available: bool,
    mps_available: bool,
    bitsandbytes_available: bool,
    peft_available: bool,
    transformers_available: bool,
    trl_available: bool,
    datasets_available: bool,
    gpu_vram_gb: f64,
    ready_for_lora: bool,
    ready_for_qlora: bool,
}

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Result<Self, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "syndai_{}_{}_{}",
            prefix,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Impossibile creare directory temporanea training: {}", e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }
        Ok(Self { path: dir })
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

struct CancelRegistrationGuard {
    map: TrainerCancellations,
    job_id: String,
}

impl Drop for CancelRegistrationGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.map.lock() {
            guard.remove(&self.job_id);
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn resolve_syndai_home() -> PathBuf {
    if let Ok(custom) = std::env::var("SYNDAI_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".syndai")
}

pub fn is_allowed_hf_model(model_id: &str) -> bool {
    let trimmed = model_id.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_whitespace())
    {
        return false;
    }
    ALLOWED_HF_PREFIXES
        .iter()
        .any(|prefix| trimmed.starts_with(prefix))
}

pub fn sanitize_adapter_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err("Nome adattatore non valido (1-80 caratteri richiesti).".to_string());
    }
    if trimmed.contains("..") || trimmed.starts_with('.') {
        return Err("Nome adattatore non valido.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(
            "Nome adattatore consentito solo con caratteri alfanumerici, '-', '_' o '.'."
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

pub fn sanitize_ollama_model_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return Err("Nome modello Ollama non valido.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '\\' | ';'))
    {
        return Err("Nome modello Ollama contiene caratteri non consentiti.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err("Nome modello Ollama contiene caratteri non supportati.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn build_ollama_modelfile(merged_dir: &Path) -> String {
    let dir_str = merged_dir.to_string_lossy().replace('\n', " ");
    format!("FROM {}\nPARAMETER temperature 0.2\n", dir_str.trim())
}

pub fn format_dataset_record(example: &DatasetExampleInput) -> Option<serde_json::Value> {
    if let Some(messages) = &example.messages {
        let valid: Vec<serde_json::Value> = messages
            .iter()
            .filter_map(|m| {
                let role = m.get("role")?.as_str()?.trim();
                let content = m.get("content")?.as_str()?.trim();
                if role.is_empty() || content.is_empty() {
                    return None;
                }
                Some(serde_json::json!({ "role": role, "content": content }))
            })
            .collect();
        if valid.len() >= 2 {
            return Some(serde_json::json!({ "messages": valid }));
        }
    }

    if let (Some(instr), Some(out)) = (&example.instruction, &example.output) {
        let i = instr.trim();
        let o = out.trim();
        if !i.is_empty() && !o.is_empty() {
            let inp = example.input.as_deref().unwrap_or("").trim();
            return Some(serde_json::json!({
                "instruction": i,
                "input": inp,
                "output": o
            }));
        }
    }

    if let (Some(prompt), Some(comp)) = (&example.prompt, &example.completion) {
        let p = prompt.trim();
        let c = comp.trim();
        if !p.is_empty() && !c.is_empty() {
            return Some(serde_json::json!({
                "prompt": p,
                "completion": c
            }));
        }
    }

    None
}

fn summarize_record_preview(val: &serde_json::Value) -> String {
    let raw = if let Some(instr) = val.get("instruction").and_then(|v| v.as_str()) {
        instr.to_string()
    } else if let Some(prompt) = val.get("prompt").and_then(|v| v.as_str()) {
        prompt.to_string()
    } else if let Some(msgs) = val.get("messages").and_then(|v| v.as_array()) {
        msgs.iter()
            .find(|m| m.get("role").and_then(|r| r.as_str()) == Some("user"))
            .or_else(|| msgs.first())
            .and_then(|m| m.get("content").and_then(|c| c.as_str()))
            .unwrap_or("")
            .to_string()
    } else {
        String::new()
    };
    let clean: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() > 110 {
        let head: String = clean.chars().take(107).collect();
        format!("{}...", head)
    } else {
        clean
    }
}

fn collect_dataset_stats(
    path: &Path,
) -> Result<(usize, Vec<serde_json::Value>, HashSet<String>), String> {
    let mut records = Vec::new();
    let mut seen = HashSet::new();
    if !path.exists() {
        return Ok((0, records, seen));
    }
    let file = fs::File::open(path)
        .map_err(|e| format!("Impossibile leggere dataset '{}': {}", path.display(), e))?;
    let reader = BufReader::new(file);
    for line in reader.lines() {
        let Ok(raw) = line else { continue };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let canonical = serde_json::to_string(&parsed).unwrap_or_else(|_| trimmed.to_string());
        if seen.insert(canonical) {
            records.push(parsed);
        }
    }
    Ok((records.len(), records, seen))
}

fn build_stats_payload(path: &Path, records: &[serde_json::Value]) -> DatasetStats {
    let last_updated_ms = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let sample_previews = records
        .iter()
        .rev()
        .take(5)
        .map(summarize_record_preview)
        .filter(|s| !s.is_empty())
        .collect();
    DatasetStats {
        total_examples: records.len(),
        dataset_path: path.to_string_lossy().to_string(),
        last_updated_ms,
        sample_previews,
    }
}

pub fn append_examples_to_file(
    path: &Path,
    examples: &[DatasetExampleInput],
) -> Result<DatasetStats, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Impossibile creare directory dataset: {}", e))?;
    }
    let (_, mut records, mut seen) = collect_dataset_stats(path)?;
    let mut to_append = Vec::new();
    for ex in examples {
        if let Some(val) = format_dataset_record(ex) {
            let canonical = serde_json::to_string(&val)
                .map_err(|e| format!("Errore serializzazione esempio dataset: {}", e))?;
            if seen.insert(canonical.clone()) {
                records.push(val);
                to_append.push(canonical);
            }
        }
    }
    if !to_append.is_empty() {
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| format!("Impossibile scrivere dataset '{}': {}", path.display(), e))?;
        for line in to_append {
            writeln!(file, "{}", line)
                .map_err(|e| format!("Errore scrittura riga dataset: {}", e))?;
        }
    }
    Ok(build_stats_payload(path, &records))
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if cleaned.len() % 4 != 0 {
        return Err("Lunghezza base64 non valida.".to_string());
    }
    let decode_char = |c: u8| -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("Carattere base64 non valido: {}", c as char)),
        }
    };

    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.chunks_exact(4) {
        let a = decode_char(chunk[0])?;
        let b = decode_char(chunk[1])?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        let c = if pad2 { 0 } else { decode_char(chunk[2])? };
        let d = if pad3 { 0 } else { decode_char(chunk[3])? };
        if pad2 && !pad3 {
            return Err("Padding base64 non valido.".to_string());
        }
        let n = ((a as u32) << 18) | ((b as u32) << 12) | ((c as u32) << 6) | (d as u32);
        out.push(((n >> 16) & 0xff) as u8);
        if !pad2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if !pad3 {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}

fn encode_base64(input: &[u8]) -> String {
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

pub fn split_bytes_into_b64_chunks(data: &[u8], max_raw_chunk_bytes: usize) -> Vec<String> {
    let chunk_size = max_raw_chunk_bytes.max(1024);
    data.chunks(chunk_size).map(encode_base64).collect()
}

pub fn reassemble_b64_chunks(chunks: &[String]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    for chunk in chunks {
        let bytes = decode_base64(chunk)?;
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

pub fn validate_tar_entries(entries: &[String]) -> Result<(), String> {
    for raw in entries {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('/') || trimmed.starts_with('\\') {
            return Err(format!("Percorso assoluto non consentito nell'archivio: {}", trimmed));
        }
        if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
            return Err(format!("Path traversal non consentito nell'archivio: {}", trimmed));
        }
    }
    Ok(())
}

pub fn validate_tar_verbose_listing(verbose_stdout: &str) -> Result<(), String> {
    for raw_line in verbose_stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mode_char = line.chars().next().unwrap_or('?');
        if mode_char != '-' && mode_char != 'd' {
            return Err(format!(
                "Tipo di entry non consentito nell'archivio adapter (symlink/hardlink/speciale bloccato): {}",
                line
            ));
        }
        if line.contains(" -> ") || line.contains(" link to ") {
            return Err(format!(
                "Collegamento symlink/hardlink non consentito nell'archivio: {}",
                line
            ));
        }
    }
    Ok(())
}

pub fn resolve_effective_adapter_dir(adapter_root: &Path) -> PathBuf {
    if adapter_root.join("adapter_config.json").exists() {
        return adapter_root.to_path_buf();
    }
    let nested = adapter_root.join("adapter");
    if nested.join("adapter_config.json").exists() {
        return nested;
    }
    adapter_root.to_path_buf()
}

pub fn ensure_canonical_trainer_script(home: &Path) -> Result<PathBuf, String> {
    let trainer_dir = home.join("trainer");
    fs::create_dir_all(&trainer_dir)
        .map_err(|e| format!("Impossibile creare directory trainer: {}", e))?;
    let script_path = trainer_dir.join("train_lora.py");
    let needs_write = match fs::read_to_string(&script_path) {
        Ok(existing) => existing != TRAINER_SCRIPT_SOURCE,
        Err(_) => true,
    };
    if needs_write {
        fs::write(&script_path, TRAINER_SCRIPT_SOURCE)
            .map_err(|e| format!("Impossibile scrivere train_lora.py: {}", e))?;
    }
    Ok(script_path)
}

fn venv_python_path(home: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        home.join("trainer-venv").join("Scripts").join("python.exe")
    }
    #[cfg(not(windows))]
    {
        home.join("trainer-venv").join("bin").join("python")
    }
}

#[cfg(target_os = "macos")]
fn pick_macos_trainer_python() -> String {
    for candidate in ["python3.12", "python3.11", "python3.13"] {
        if let Ok(output) = StdCommand::new(candidate).arg("--version").output() {
            if output.status.success() {
                return candidate.to_string();
            }
        }
    }
    "python3".to_string()
}

fn pick_python_executable(home: &Path) -> (String, bool) {
    let venv_py = venv_python_path(home);
    if venv_py.exists() {
        return (venv_py.to_string_lossy().to_string(), true);
    }
    #[cfg(windows)]
    {
        ("python".to_string(), false)
    }
    #[cfg(target_os = "macos")]
    {
        (pick_macos_trainer_python(), false)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        ("python3".to_string(), false)
    }
}

fn write_private_json(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    let body = serde_json::to_string(value)
        .map_err(|e| format!("Errore serializzazione config training: {}", e))?;
    fs::write(path, body)
        .map_err(|e| format!("Impossibile scrivere file temporaneo config: {}", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn default_unavailable_env(python_exec: String, venv_active: bool) -> TrainerEnvironmentStatus {
    TrainerEnvironmentStatus {
        python_found: false,
        python_version: String::new(),
        python_executable: python_exec,
        venv_active,
        torch_available: false,
        cuda_available: false,
        mps_available: false,
        bitsandbytes_available: false,
        peft_available: false,
        transformers_available: false,
        trl_available: false,
        datasets_available: false,
        gpu_vram_gb: 0.0,
        ready_for_lora: false,
        ready_for_qlora: false,
        training_backends: Vec::new(),
    }
}

fn derive_training_backends(raw: &RawProbeOutput) -> Vec<String> {
    let mut backends = Vec::new();
    if raw.cuda_available {
        backends.push("cuda".to_string());
    }
    if raw.mps_available {
        backends.push("mps".to_string());
    }
    if raw.ready_for_qlora {
        backends.push("qlora".to_string());
    }
    if raw.ready_for_lora {
        backends.push("lora".to_string());
    }
    backends
}

pub async fn check_trainer_environment<F>(spawn: &F) -> Result<TrainerEnvironmentStatus, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let home = resolve_syndai_home();
    let script = ensure_canonical_trainer_script(&home)?;
    let (python_exec, venv_active) = pick_python_executable(&home);

    let output = TokioCommand::from(spawn(&python_exec))
        .arg(&script)
        .arg("--probe")
        .output()
        .await;

    let Ok(out) = output else {
        return Ok(default_unavailable_env(python_exec, venv_active));
    };
    if !out.status.success() {
        return Ok(default_unavailable_env(python_exec, venv_active));
    }

    let stdout_str = String::from_utf8_lossy(&out.stdout);
    let Ok(raw) = serde_json::from_str::<RawProbeOutput>(stdout_str.trim()) else {
        return Ok(default_unavailable_env(python_exec, venv_active));
    };

    let training_backends = derive_training_backends(&raw);
    Ok(TrainerEnvironmentStatus {
        python_found: raw.python_found,
        python_version: raw.python_version.unwrap_or_default(),
        python_executable: python_exec,
        venv_active,
        torch_available: raw.torch_available,
        cuda_available: raw.cuda_available,
        mps_available: raw.mps_available,
        bitsandbytes_available: raw.bitsandbytes_available,
        peft_available: raw.peft_available,
        transformers_available: raw.transformers_available,
        trl_available: raw.trl_available,
        datasets_available: raw.datasets_available,
        gpu_vram_gb: raw.gpu_vram_gb,
        ready_for_lora: raw.ready_for_lora,
        ready_for_qlora: raw.ready_for_qlora,
        training_backends,
    })
}

async fn run_command_stream_logs<F>(
    notify: &NotifyFn,
    program: &str,
    args: &[String],
    spawn: &F,
) -> Result<(), String>
where
    F: Fn(&str) -> std::process::Command,
{
    let mut cmd = TokioCommand::from(spawn(program));
    cmd.args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Impossibile avviare '{}': {}", program, e))?;

    if let Some(stdout) = child.stdout.take() {
        let notify_clone = notify.clone();
        tokio::spawn(async move {
            let mut lines = AsyncBufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    notify_clone(
                        "trainer-log",
                        serde_json::json!({ "level": "info", "message": line }),
                    );
                }
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let notify_clone = notify.clone();
        tokio::spawn(async move {
            let mut lines = AsyncBufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    notify_clone(
                        "trainer-log",
                        serde_json::json!({ "level": "warn", "message": line }),
                    );
                }
            }
        });
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Errore attesa '{}': {}", program, e))?;
    if !status.success() {
        return Err(format!(
            "Comando '{}' terminato con codice {:?}.",
            program,
            status.code()
        ));
    }
    Ok(())
}

pub async fn install_trainer_dependencies<F>(
    notify: &NotifyFn,
    spawn: &F,
) -> Result<TrainerEnvironmentStatus, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let home = resolve_syndai_home();
    let venv_dir = home.join("trainer-venv");
    let venv_py = venv_python_path(&home);

    #[cfg(target_os = "macos")]
    {
        let incompatible_venv = venv_py.exists()
            && StdCommand::new(&venv_py)
                .args(["-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"])
                .output()
                .ok()
                .and_then(|output| {
                    if output.status.success() {
                        String::from_utf8(output.stdout).ok()
                    } else {
                        None
                    }
                })
                .map(|version| !version.trim().starts_with("3.12") && !version.trim().starts_with("3.11") && !version.trim().starts_with("3.13"))
                .unwrap_or(true);

        if incompatible_venv {
            let _ = fs::remove_dir_all(&venv_dir);
        }
    }

    if !venv_py.exists() {
        notify(
            "trainer-log",
            serde_json::json!({
                "level": "info",
                "message": "Creazione virtualenv Python dedicata ~/.syndai/trainer-venv..."
            }),
        );
        #[cfg(windows)]
        let sys_py = "python".to_string();
        #[cfg(target_os = "macos")]
        let sys_py = pick_macos_trainer_python();
        #[cfg(not(any(windows, target_os = "macos")))]
        let sys_py = "python3".to_string();

        run_command_stream_logs(
            notify,
            &sys_py,
            &[
                "-m".to_string(),
                "venv".to_string(),
                venv_dir.to_string_lossy().to_string(),
            ],
            spawn,
        )
        .await?;
    }

    let py_str = venv_py.to_string_lossy().to_string();
    notify(
        "trainer-log",
        serde_json::json!({
            "level": "info",
            "message": "Aggiornamento pip e installazione PyTorch + PEFT + Transformers + TRL..."
        }),
    );

    run_command_stream_logs(
        notify,
        &py_str,
        &[
            "-m".to_string(),
            "pip".to_string(),
            "install".to_string(),
            "--upgrade".to_string(),
            "pip".to_string(),
        ],
        spawn,
    )
    .await?;

    #[allow(unused_mut)]
    let mut packages = vec![
        "-m".to_string(),
        "pip".to_string(),
        "install".to_string(),
        "torch".to_string(),
        "transformers".to_string(),
        "peft".to_string(),
        "trl".to_string(),
        "datasets".to_string(),
        "accelerate".to_string(),
        "safetensors".to_string(),
    ];
    #[cfg(not(target_os = "macos"))]
    {
        packages.push("bitsandbytes".to_string());
    }

    run_command_stream_logs(notify, &py_str, &packages, spawn).await?;
    check_trainer_environment(spawn).await
}

fn resolve_project_dataset_path(project_root: &Path) -> PathBuf {
    project_root
        .join(".syndai")
        .join("training-dataset.jsonl")
}

pub fn get_project_dataset_stats(project_root: &Path) -> Result<DatasetStats, String> {
    let ds_path = resolve_project_dataset_path(project_root);
    let (_, records, _) = collect_dataset_stats(&ds_path)?;
    Ok(build_stats_payload(&ds_path, &records))
}

pub fn append_dataset_examples(
    project_root: &Path,
    examples: Vec<DatasetExampleInput>,
) -> Result<DatasetStats, String> {
    let ds_path = resolve_project_dataset_path(project_root);
    append_examples_to_file(&ds_path, &examples)
}

pub fn export_project_dataset(project_root: &Path) -> Result<String, String> {
    let ds_path = resolve_project_dataset_path(project_root);
    if !ds_path.exists() {
        return Err("Nessun dataset trovato in .syndai/training-dataset.jsonl.".to_string());
    }
    let raw = fs::read_to_string(&ds_path)
        .map_err(|e| format!("Impossibile leggere dataset: {}", e))?;
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        return Err("Il dataset locale è vuoto.".to_string());
    }
    Ok(trimmed)
}

fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            total += dir_size_bytes(&p);
        } else if let Ok(meta) = entry.metadata() {
            total += meta.len();
        }
    }
    total
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst)
        .map_err(|e| format!("Impossibile creare '{}': {}", dst.display(), e))?;
    for entry in fs::read_dir(src)
        .map_err(|e| format!("Impossibile leggere '{}': {}", src.display(), e))?
        .flatten()
    {
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            fs::copy(&src_path, &dst_path).map_err(|e| {
                format!(
                    "Impossibile copiare '{}' -> '{}': {}",
                    src_path.display(),
                    dst_path.display(),
                    e
                )
            })?;
        }
    }
    Ok(())
}

async fn import_merged_dir_to_ollama<F>(
    merged_dir: &Path,
    ollama_model_name: &str,
    spawn: &F,
) -> Result<String, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let safe_model = sanitize_ollama_model_name(ollama_model_name)?;
    if !merged_dir.exists() {
        return Err(format!(
            "Directory modello fuso inesistente: {}",
            merged_dir.display()
        ));
    }
    let modelfile_path = merged_dir.join("Modelfile");
    fs::write(&modelfile_path, build_ollama_modelfile(merged_dir))
        .map_err(|e| format!("Impossibile scrivere Modelfile: {}", e))?;

    let output = TokioCommand::from(spawn("ollama"))
        .arg("create")
        .arg(&safe_model)
        .arg("-f")
        .arg(&modelfile_path)
        .output()
        .await
        .map_err(|e| format!("Impossibile eseguire 'ollama create': {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        return Err(format!(
            "ollama create fallito ({}): {} {}",
            safe_model,
            stderr.trim(),
            stdout.trim()
        ));
    }
    Ok(safe_model)
}

#[derive(Debug)]
struct SubprocessCompleteOutput {
    adapter_dir: String,
    archive_path: String,
    archive_bytes: u64,
    merged_dir: Option<String>,
    samples_count: usize,
    final_loss: Option<f64>,
}

async fn run_python_trainer_subprocess<F>(
    cancellations: &TrainerCancellations,
    notify: &NotifyFn,
    job_id: &str,
    mode: &str,
    config_path: &Path,
    event_prefix: &str,
    dry_run: bool,
    spawn: &F,
) -> Result<SubprocessCompleteOutput, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let home = resolve_syndai_home();
    let script_path = ensure_canonical_trainer_script(&home)?;
    let (python_exec, _) = pick_python_executable(&home);

    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = cancellations.lock().map_err(|e| e.to_string())?;
        guard.insert(job_id.to_string(), Arc::clone(&cancel_flag));
    }
    let _cancel_guard = CancelRegistrationGuard {
        map: Arc::clone(cancellations),
        job_id: job_id.to_string(),
    };

    let mut cmd = TokioCommand::from(spawn(&python_exec));
    cmd.arg(&script_path)
        .arg("--mode")
        .arg(mode)
        .arg("--config")
        .arg(config_path);
    if dry_run {
        cmd.arg("--dry-run");
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Impossibile avviare train_lora.py: {}", e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Impossibile aprire stdout di train_lora.py".to_string())?;

    if let Some(stderr) = child.stderr.take() {
        let notify_clone = notify.clone();
        let prefix = event_prefix.to_string();
        let jid = job_id.to_string();
        tokio::spawn(async move {
            let mut lines = AsyncBufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    notify_clone(
                        &format!("{}-log", prefix),
                        serde_json::json!({
                            "jobId": jid,
                            "level": "warn",
                            "message": line
                        }),
                    );
                }
            }
        });
    }

    let mut reader = AsyncBufReader::new(stdout).lines();
    let mut completion: Option<SubprocessCompleteOutput> = None;
    let mut script_error: Option<String> = None;
    let progress_event = format!("{}-progress", event_prefix);
    let log_event = format!("{}-log", event_prefix);

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            return Err("Training annullato dall'utente.".to_string());
        }

        tokio::select! {
            line_res = reader.next_line() => {
                match line_res {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(mut json_val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                            let ev_type = json_val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            match ev_type {
                                "progress" => {
                                    if let Some(obj) = json_val.as_object_mut() {
                                        obj.insert("jobId".to_string(), serde_json::Value::String(job_id.to_string()));
                                    }
                                    notify(&progress_event, json_val);
                                }
                                "log" => {
                                    if let Some(obj) = json_val.as_object_mut() {
                                        obj.insert("jobId".to_string(), serde_json::Value::String(job_id.to_string()));
                                    }
                                    notify(&log_event, json_val);
                                }
                                "complete" => {
                                    completion = Some(SubprocessCompleteOutput {
                                        adapter_dir: json_val
                                            .get("adapterDir")
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("")
                                            .to_string(),
                                        archive_path: json_val
                                            .get("archivePath")
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("")
                                            .to_string(),
                                        archive_bytes: json_val
                                            .get("archiveBytes")
                                            .and_then(|v| v.as_u64())
                                            .unwrap_or(0),
                                        merged_dir: json_val
                                            .get("mergedDir")
                                            .and_then(|v| v.as_str())
                                            .filter(|s| !s.is_empty())
                                            .map(|s| s.to_string()),
                                        samples_count: json_val
                                            .get("samplesCount")
                                            .and_then(|v| v.as_u64())
                                            .unwrap_or(0) as usize,
                                        final_loss: json_val.get("finalLoss").and_then(|v| v.as_f64()),
                                    });
                                }
                                "error" => {
                                    script_error = json_val
                                        .get("error")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string())
                                        .or_else(|| Some("Errore sconosciuto in train_lora.py".to_string()));
                                }
                                _ => {}
                            }
                        } else {
                            notify(
                                &log_event,
                                serde_json::json!({
                                    "jobId": job_id,
                                    "level": "info",
                                    "message": trimmed
                                }),
                            );
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        let _ = child.kill().await;
                        return Err(format!("Errore lettura output trainer: {}", e));
                    }
                }
            }
            _ = tokio::time::sleep(Duration::from_millis(200)) => {
                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = child.kill().await;
                    return Err("Training annullato dall'utente.".to_string());
                }
            }
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Errore attesa train_lora.py: {}", e))?;

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Training annullato dall'utente.".to_string());
    }
    if let Some(err) = script_error {
        return Err(err);
    }
    if !status.success() {
        return Err(format!(
            "train_lora.py terminato con codice {:?}.",
            status.code()
        ));
    }
    completion.ok_or_else(|| "train_lora.py terminato senza evento 'complete'.".to_string())
}

pub async fn run_local_lora_training<F>(
    cancellations: &TrainerCancellations,
    notify: &NotifyFn,
    project_root: &Path,
    config: TrainingJobConfig,
    spawn: &F,
) -> Result<TrainingLocalResult, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let allow_any = config.allow_any_model.unwrap_or(false);
    if !allow_any && !is_allowed_hf_model(&config.base_model_hf) {
        return Err(format!(
            "Modello HuggingFace '{}' non incluso nell'allowlist sicura.",
            config.base_model_hf
        ));
    }
    let safe_ollama = sanitize_ollama_model_name(&config.ollama_model_name)?;
    let adapter_name = sanitize_adapter_name(&safe_ollama.replace(':', "-"))?;
    let job_id = config
        .job_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("local-train-{}", now_ms()));
    let dry_run = config.dry_run.unwrap_or(false);

    let temp_guard = TempDirGuard::new("local_train")?;
    let dataset_file = if let Some(jsonl) = &config.dataset_jsonl {
        let p = temp_guard.path.join("dataset.jsonl");
        fs::write(&p, jsonl).map_err(|e| format!("Impossibile scrivere dataset temp: {}", e))?;
        p
    } else if let Some(p_str) = &config.dataset_path {
        PathBuf::from(p_str)
    } else {
        resolve_project_dataset_path(project_root)
    };

    if !dataset_file.exists() {
        return Err("Dataset di training non trovato.".to_string());
    }

    let home = resolve_syndai_home();
    let run_dir = temp_guard.path.join("run_out");
    fs::create_dir_all(&run_dir)
        .map_err(|e| format!("Impossibile creare directory output training: {}", e))?;

    let mut cfg_json = serde_json::json!({
        "baseModelHf": config.base_model_hf.trim(),
        "method": config.method.trim(),
        "epochs": config.epochs.clamp(1, 20),
        "loraRank": config.lora_rank.clamp(4, 128),
        "learningRate": config.learning_rate,
        "maxSeqLen": config.max_seq_len.clamp(128, 8192),
        "datasetPath": dataset_file.to_string_lossy().to_string(),
        "outputDir": run_dir.to_string_lossy().to_string(),
        "mergeWeights": true,
        "allowAnyModel": allow_any
    });
    if let Some(tok) = config
        .hf_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = cfg_json.as_object_mut() {
            obj.insert("hfToken".to_string(), serde_json::Value::String(tok.to_string()));
        }
    }

    let cfg_path = temp_guard.path.join("config.json");
    write_private_json(&cfg_path, &cfg_json)?;

    let out = run_python_trainer_subprocess(
        cancellations,
        notify,
        &job_id,
        "train",
        &cfg_path,
        "trainer",
        dry_run,
        spawn,
    )
    .await?;

    let saved_adapter_dir = home.join("adapters").join(&adapter_name);
    if !out.adapter_dir.is_empty() && Path::new(&out.adapter_dir).exists() {
        let _ = fs::remove_dir_all(&saved_adapter_dir);
        copy_dir_recursive(Path::new(&out.adapter_dir), &saved_adapter_dir)?;
    }

    let saved_archive = saved_adapter_dir.join("adapter.tar.gz");
    if !out.archive_path.is_empty() && Path::new(&out.archive_path).exists() {
        fs::create_dir_all(&saved_adapter_dir)
            .map_err(|e| format!("Errore creazione directory adapter: {}", e))?;
        let _ = fs::copy(&out.archive_path, &saved_archive);
    }

    let mut created_ollama_model: Option<String> = None;
    let mut final_merged_dir: Option<String> = None;
    if let Some(ref merged) = out.merged_dir {
        let merged_dst = saved_adapter_dir.join("merged_hf");
        if Path::new(merged).exists() {
            let _ = fs::remove_dir_all(&merged_dst);
            copy_dir_recursive(Path::new(merged), &merged_dst)?;
            final_merged_dir = Some(merged_dst.to_string_lossy().to_string());
            if !dry_run {
                notify(
                    "trainer-progress",
                    serde_json::json!({
                        "jobId": job_id,
                        "phase": "importing_ollama",
                        "epoch": config.epochs,
                        "totalEpochs": config.epochs,
                        "step": 1,
                        "totalSteps": 1
                    }),
                );
                created_ollama_model =
                    Some(import_merged_dir_to_ollama(&merged_dst, &safe_ollama, spawn).await?);
            }
        }
    }

    Ok(TrainingLocalResult {
        job_id,
        adapter_dir: saved_adapter_dir.to_string_lossy().to_string(),
        archive_path: saved_archive.to_string_lossy().to_string(),
        archive_bytes: out.archive_bytes,
        merged_dir: final_merged_dir,
        ollama_model: created_ollama_model,
        samples_count: out.samples_count,
        final_loss: out.final_loss,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn execute_worker_training_job<F>(
    cancellations: &TrainerCancellations,
    notify: &NotifyFn,
    job_id: String,
    base_model_hf: String,
    method: String,
    epochs: u32,
    lora_rank: u32,
    learning_rate: f64,
    max_seq_len: u32,
    dataset_jsonl: String,
    hf_token: Option<String>,
    dry_run: Option<bool>,
    expected_dataset_sha256: Option<String>,
    spawn: &F,
) -> Result<WorkerTrainingResult, String>
where
    F: Fn(&str) -> std::process::Command,
{
    if !is_allowed_hf_model(&base_model_hf) {
        return Err(format!(
            "Modello HF '{}' non consentito su worker remoto.",
            base_model_hf
        ));
    }
    if dataset_jsonl.trim().is_empty() {
        return Err("Dataset remoto vuoto.".to_string());
    }
    let dataset_sha256 = verify_optional_sha256(
        dataset_jsonl.as_bytes(),
        expected_dataset_sha256.as_deref(),
        "dataset LoRA JSONL",
    )?;

    let temp_guard = TempDirGuard::new("worker_train")?;
    let ds_path = temp_guard.path.join("dataset.jsonl");
    fs::write(&ds_path, dataset_jsonl.as_bytes())
        .map_err(|e| format!("Impossibile scrivere dataset worker: {}", e))?;

    let out_dir = temp_guard.path.join("out");
    fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Impossibile creare directory output worker: {}", e))?;

    let mut cfg_json = serde_json::json!({
        "baseModelHf": base_model_hf.trim(),
        "method": method.trim(),
        "epochs": epochs.clamp(1, 20),
        "loraRank": lora_rank.clamp(4, 128),
        "learningRate": learning_rate,
        "maxSeqLen": max_seq_len.clamp(128, 8192),
        "datasetPath": ds_path.to_string_lossy().to_string(),
        "outputDir": out_dir.to_string_lossy().to_string(),
        "mergeWeights": false,
        "allowAnyModel": false
    });
    if let Some(tok) = hf_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = cfg_json.as_object_mut() {
            obj.insert("hfToken".to_string(), serde_json::Value::String(tok.to_string()));
        }
    }

    let cfg_path = temp_guard.path.join("config.json");
    write_private_json(&cfg_path, &cfg_json)?;

    let out = run_python_trainer_subprocess(
        cancellations,
        notify,
        &job_id,
        "train",
        &cfg_path,
        "worker-training",
        dry_run.unwrap_or(false),
        spawn,
    )
    .await?;

    let archive_bytes = fs::read(&out.archive_path)
        .map_err(|e| format!("Impossibile leggere adapter.tar.gz generato: {}", e))?;
    let total_len = archive_bytes.len() as u64;
    let archive_sha256 = sha256_hex(&archive_bytes);
    let chunks = split_bytes_into_b64_chunks(&archive_bytes, RAW_ARTIFACT_CHUNK_BYTES);

    Ok(WorkerTrainingResult {
        job_id,
        chunks,
        archive_bytes: total_len,
        archive_sha256,
        dataset_sha256,
        samples_count: out.samples_count,
        final_loss: out.final_loss,
    })
}

pub fn cancel_training_job(
    cancellations: &TrainerCancellations,
    job_id: String,
) -> Result<(), String> {
    let guard = cancellations.lock().map_err(|e| e.to_string())?;
    if let Some(flag) = guard.get(&job_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

pub fn save_remote_lora_adapter<F>(
    adapter_name: String,
    chunks_b64: Vec<String>,
    base_model_hf: Option<String>,
    method: Option<String>,
    expected_archive_sha256: Option<String>,
    dataset_sha256: Option<String>,
    spawn: &F,
) -> Result<SavedLoraAdapter, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let safe_name = sanitize_adapter_name(&adapter_name)?;
    if chunks_b64.is_empty() {
        return Err("Nessun chunk adattatore ricevuto.".to_string());
    }
    let archive_bytes = reassemble_b64_chunks(&chunks_b64)?;
    let archive_sha256 = verify_optional_sha256(
        &archive_bytes,
        expected_archive_sha256.as_deref(),
        "archivio LoRA adapter.tar.gz",
    )?;

    let home = resolve_syndai_home();
    let adapter_dir = home.join("adapters").join(&safe_name);
    fs::create_dir_all(&adapter_dir)
        .map_err(|e| format!("Impossibile creare directory adattatore: {}", e))?;

    let archive_path = adapter_dir.join("adapter.tar.gz");
    fs::write(&archive_path, &archive_bytes)
        .map_err(|e| format!("Impossibile salvare adapter.tar.gz: {}", e))?;

    let list_out = spawn("tar")
        .arg("-tzf")
        .arg(&archive_path)
        .output()
        .map_err(|e| format!("Impossibile ispezionare archivio tar: {}", e))?;
    if !list_out.status.success() {
        return Err("Archivio adapter.tar.gz corrotto o non valido.".to_string());
    }
    let entries: Vec<String> = String::from_utf8_lossy(&list_out.stdout)
        .lines()
        .map(|s| s.to_string())
        .collect();
    validate_tar_entries(&entries)?;

    let verbose_out = spawn("tar")
        .arg("-tvzf")
        .arg(&archive_path)
        .output()
        .map_err(|e| format!("Impossibile verificare metadati archivio tar: {}", e))?;
    if !verbose_out.status.success() {
        return Err("Archivio adapter.tar.gz non leggibile con tar -tvzf.".to_string());
    }
    validate_tar_verbose_listing(&String::from_utf8_lossy(&verbose_out.stdout))?;

    let staging = TempDirGuard::new("adapter_extract")?;
    let extract_out = spawn("tar")
        .arg("-xzf")
        .arg(&archive_path)
        .arg("-C")
        .arg(&staging.path)
        .output()
        .map_err(|e| format!("Impossibile estrarre adapter.tar.gz: {}", e))?;
    if !extract_out.status.success() {
        return Err(format!(
            "Estrazione adapter fallita: {}",
            String::from_utf8_lossy(&extract_out.stderr).trim()
        ));
    }

    let extracted_root = resolve_effective_adapter_dir(&staging.path);
    copy_dir_recursive(&extracted_root, &adapter_dir)?;

    let manifest_path = adapter_dir.join("manifest.json");
    if !manifest_path.exists() {
        let mut meta = serde_json::json!({
            "baseModelHf": base_model_hf,
            "method": method,
            "archiveSha256": archive_sha256,
            "createdAtMs": now_ms(),
        });
        if let Some(ds_hash) = dataset_sha256.as_deref().filter(|s| !s.is_empty()) {
            if let Some(obj) = meta.as_object_mut() {
                obj.insert(
                    "datasetSha256".to_string(),
                    serde_json::Value::String(ds_hash.to_string()),
                );
            }
        }
        let _ = fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&meta).unwrap_or_default(),
        );
    }

    Ok(SavedLoraAdapter {
        name: safe_name,
        adapter_dir: adapter_dir.to_string_lossy().to_string(),
        base_model_hf,
        method,
        created_at_ms: now_ms(),
        size_bytes: dir_size_bytes(&adapter_dir),
        has_merged_hf: adapter_dir.join("merged_hf").exists(),
    })
}

pub fn list_saved_adapters() -> Result<Vec<SavedLoraAdapter>, String> {
    let home = resolve_syndai_home();
    let root = home.join("adapters");
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut adapters = Vec::new();
    let read_dir = fs::read_dir(&root)
        .map_err(|e| format!("Impossibile leggere ~/.syndai/adapters: {}", e))?;
    for entry in read_dir.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let mut base_model_hf = None;
        let mut method = None;
        let manifest_path = dir.join("manifest.json");
        if let Ok(raw) = fs::read_to_string(&manifest_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                base_model_hf = val
                    .get("baseModelHf")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                method = val
                    .get("method")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
            }
        }
        let created_at_ms = fs::metadata(&dir)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        adapters.push(SavedLoraAdapter {
            name,
            adapter_dir: dir.to_string_lossy().to_string(),
            base_model_hf,
            method,
            created_at_ms,
            size_bytes: dir_size_bytes(&dir),
            has_merged_hf: dir.join("merged_hf").exists(),
        });
    }
    adapters.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    Ok(adapters)
}

pub async fn merge_lora_adapter_to_ollama<F>(
    cancellations: &TrainerCancellations,
    notify: &NotifyFn,
    adapter_name: String,
    base_model_hf: String,
    ollama_model_name: String,
    hf_token: Option<String>,
    spawn: &F,
) -> Result<String, String>
where
    F: Fn(&str) -> std::process::Command,
{
    let safe_name = sanitize_adapter_name(&adapter_name)?;
    let safe_ollama = sanitize_ollama_model_name(&ollama_model_name)?;
    let home = resolve_syndai_home();
    let adapter_dir = home.join("adapters").join(&safe_name);
    if !adapter_dir.exists() {
        return Err(format!("Adattatore '{}' non trovato.", safe_name));
    }

    let merged_dst = adapter_dir.join("merged_hf");
    if merged_dst.exists() {
        return import_merged_dir_to_ollama(&merged_dst, &safe_ollama, spawn).await;
    }

    let temp_guard = TempDirGuard::new("merge_lora")?;
    let effective_adapter_dir = resolve_effective_adapter_dir(&adapter_dir);
    let mut cfg_json = serde_json::json!({
        "baseModelHf": base_model_hf.trim(),
        "adapterDir": effective_adapter_dir.to_string_lossy().to_string(),
        "outputDir": merged_dst.to_string_lossy().to_string(),
        "allowAnyModel": true
    });
    if let Some(tok) = hf_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(obj) = cfg_json.as_object_mut() {
            obj.insert("hfToken".to_string(), serde_json::Value::String(tok.to_string()));
        }
    }
    let cfg_path = temp_guard.path.join("merge_config.json");
    write_private_json(&cfg_path, &cfg_json)?;

    let job_id = format!("merge-{}", now_ms());
    let out = run_python_trainer_subprocess(
        cancellations,
        notify,
        &job_id,
        "merge",
        &cfg_path,
        "trainer",
        false,
        spawn,
    )
    .await?;

    let final_merged = out
        .merged_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| merged_dst.clone());

    import_merged_dir_to_ollama(&final_merged, &safe_ollama, spawn).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{}_{}_{}", prefix, std::process::id(), nanos));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn allowlist_and_adapter_name_validation() {
        assert!(is_allowed_hf_model("Qwen/Qwen2.5-Coder-7B-Instruct"));
        assert!(is_allowed_hf_model("meta-llama/Llama-3.1-8B-Instruct"));
        assert!(!is_allowed_hf_model("evil/untrusted-model"));
        assert!(!is_allowed_hf_model("Qwen/Qwen2.5/../escape"));

        assert_eq!(sanitize_adapter_name("my_coder_lora-v1").unwrap(), "my_coder_lora-v1");
        assert!(sanitize_adapter_name("").is_err());
        assert!(sanitize_adapter_name("../escape").is_err());
        assert!(sanitize_adapter_name("foo/bar").is_err());
        assert!(sanitize_ollama_model_name("syndai-custom:latest").is_ok());
        assert!(sanitize_ollama_model_name("bad;rm -rf").is_err());
    }

    #[test]
    fn modelfile_uses_from_merged_dir_and_never_adapter() {
        let merged = Path::new("/tmp/syndai/merged_hf");
        let content = build_ollama_modelfile(merged);
        assert!(content.contains("FROM /tmp/syndai/merged_hf"));
        assert!(!content.contains("ADAPTER"));
    }

    #[test]
    fn dataset_append_and_deduplication() {
        let dir = temp_test_dir("syndai_trainer_ds");
        let ds_path = dir.join(".syndai").join("training-dataset.jsonl");
        let examples = vec![
            DatasetExampleInput {
                instruction: Some("Write Rust tests".to_string()),
                input: Some("add fn".to_string()),
                output: Some("#[test] fn t() {}".to_string()),
                prompt: None,
                completion: None,
                messages: None,
                source: Some("agent".to_string()),
            },
            DatasetExampleInput {
                instruction: Some("Write Rust tests".to_string()),
                input: Some("add fn".to_string()),
                output: Some("#[test] fn t() {}".to_string()),
                prompt: None,
                completion: None,
                messages: None,
                source: Some("agent".to_string()),
            },
            DatasetExampleInput {
                instruction: Some("   ".to_string()),
                input: None,
                output: Some("ignored".to_string()),
                prompt: None,
                completion: None,
                messages: None,
                source: None,
            },
        ];
        let stats = append_examples_to_file(&ds_path, &examples).unwrap();
        assert_eq!(stats.total_examples, 1);

        let stats2 = append_examples_to_file(
            &ds_path,
            &[DatasetExampleInput {
                instruction: None,
                input: None,
                output: None,
                prompt: Some("Explain LoRA".to_string()),
                completion: Some("Low-Rank Adaptation".to_string()),
                messages: None,
                source: None,
            }],
        )
        .unwrap();
        assert_eq!(stats2.total_examples, 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn base64_chunk_split_reassemble_and_tar_safety() {
        let payload: Vec<u8> = (0..5000).map(|i| (i % 251) as u8).collect();
        let chunks = split_bytes_into_b64_chunks(&payload, 1024);
        assert_eq!(chunks.len(), 5);
        for chunk in &chunks {
            assert!(chunk.len() <= 2048);
        }
        let restored = reassemble_b64_chunks(&chunks).unwrap();
        assert_eq!(restored, payload);
        assert!(decode_base64("abc").is_err());

        assert!(validate_tar_entries(&[
            "adapter_config.json".to_string(),
            "adapter_model.safetensors".to_string(),
        ])
        .is_ok());
        assert!(validate_tar_entries(&["../evil.txt".to_string()]).is_err());
        assert!(validate_tar_entries(&["/etc/passwd".to_string()]).is_err());

        assert!(validate_tar_verbose_listing(
            "drwxr-xr-x 0 user group 0 Dec 8 12:00 adapter/\n-rw-r--r-- 0 user group 210 Dec 8 12:00 adapter/adapter_config.json\n"
        )
        .is_ok());
        assert!(validate_tar_verbose_listing(
            "lrwxr-xr-x 0 user group 0 Dec 8 12:00 adapter/evil -> /etc/passwd\n"
        )
        .is_err());
        assert!(validate_tar_verbose_listing(
            "hrw-r--r-- 0 user group 0 Dec 8 12:00 adapter/hard link to /etc/passwd\n"
        )
        .is_err());

        let nested_root = temp_test_dir("syndai_adapter_layout");
        let nested_inner = nested_root.join("adapter");
        fs::create_dir_all(&nested_inner).unwrap();
        fs::write(nested_inner.join("adapter_config.json"), "{}").unwrap();
        assert_eq!(resolve_effective_adapter_dir(&nested_root), nested_inner);
        fs::write(nested_root.join("adapter_config.json"), "{}").unwrap();
        assert_eq!(resolve_effective_adapter_dir(&nested_root), nested_root);
        let _ = fs::remove_dir_all(&nested_root);
    }

    #[test]
    fn canonical_script_materialization() {
        let dir = temp_test_dir("syndai_trainer_script");
        let script_path = ensure_canonical_trainer_script(&dir).unwrap();
        assert!(script_path.exists());
        let body = fs::read_to_string(&script_path).unwrap();
        assert!(body.contains("ALLOWED_HF_PREFIXES"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sha256_digest_and_verification_detects_tampering() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let expected = sha256_hex(b"{\"prompt\":\"hi\",\"completion\":\"ok\"}\n");
        assert!(verify_optional_sha256(b"{\"prompt\":\"hi\",\"completion\":\"ok\"}\n", Some(&expected), "dataset").is_ok());
        assert!(verify_optional_sha256(b"{\"prompt\":\"hi\",\"completion\":\"tampered\"}\n", Some(&expected), "dataset").is_err());
        assert!(verify_optional_sha256(b"anything", None, "dataset").is_ok());
    }
}
