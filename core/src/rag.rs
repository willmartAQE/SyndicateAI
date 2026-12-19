//! RAG semantico: indicizzazione incrementale del progetto, embedding via Ollama
//! e ricerca ibrida BM25 + vettoriale.
//!
//! Estratto da `src-tauri/src/rag.rs`: qui non c'è alcuna dipendenza da Tauri.
//! Le notifiche di avanzamento sono emesse tramite il sink [`NotifyFn`] iniettato,
//! il client HTTP e la radice progetto sono ricevuti come parametri.

use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

use crate::net::{normalize_base_url, DEFAULT_OLLAMA_URL};
use crate::notify::NotifyFn;
use crate::project::EXCLUDED_DIRS;

pub const RECOMMENDED_EMBEDDING_MODEL: &str = "nomic-embed-text";
const INDEX_VERSION: u32 = 1;
const MAX_INDEXABLE_BYTES: usize = 512 * 1024;
const MAX_CHUNKS_PER_PROJECT: usize = 1500;
const CHUNK_SOFT_CHARS: usize = 850;
const CHUNK_HARD_CHARS: usize = 1200;
const CHUNK_OVERLAP_CHARS: usize = 150;
const EMBED_CONCURRENCY: usize = 4;

static RAG_IO_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();
static RAG_WRITER_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

fn rag_io_lock() -> &'static AsyncMutex<()> {
    RAG_IO_LOCK.get_or_init(|| AsyncMutex::new(()))
}

fn rag_writer_lock() -> &'static AsyncMutex<()> {
    RAG_WRITER_LOCK.get_or_init(|| AsyncMutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagIndexStatus {
    pub indexed_files: usize,
    pub total_chunks: usize,
    pub embedding_model: Option<String>,
    pub semantic_enabled: bool,
    pub recommended_model: String,
    pub last_indexed_at_ms: u64,
    pub index_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagQueryHit {
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub content: String,
    pub score: f64,
    pub matched_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagSearchResponse {
    pub hits: Vec<RagQueryHit>,
    pub total_chars: usize,
    pub used_semantic: bool,
    pub embedding_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagIndexProgress {
    pub processed_files: usize,
    pub total_files: usize,
    pub total_chunks: usize,
    pub semantic_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RagChunkRecord {
    id: String,
    path: String,
    start_line: usize,
    end_line: usize,
    content: String,
    embedding: Vec<f32>,
    #[serde(default)]
    mtime_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RagDiskIndex {
    version: u32,
    embedding_model: Option<String>,
    files: HashMap<String, String>,
    chunks: Vec<RagChunkRecord>,
    last_indexed_at_ms: u64,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn fnv1a_128_hex(input: &str) -> String {
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0x84222325cbf29ce4;
    for &b in input.as_bytes() {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 = h2.wrapping_mul(0x100000001b3);
        h2 ^= b as u64;
    }
    format!("{:016x}{:016x}", h1, h2)
}

fn index_file_path(root: &Path) -> PathBuf {
    root.join(".syndai").join("rag-index.json")
}

fn is_natural_boundary(line: &str) -> bool {
    let t = line.trim_start();
    t.is_empty()
        || t.starts_with('#')
        || t.starts_with("fn ")
        || t.starts_with("pub fn ")
        || t.starts_with("pub async fn ")
        || t.starts_with("async fn ")
        || t.starts_with("export ")
        || t.starts_with("function ")
        || t.starts_with("class ")
        || t.starts_with("def ")
        || t.starts_with("impl ")
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut cut = max_bytes;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    &s[..cut]
}

fn chunk_text_lines(_path: &str, content: &str) -> Vec<(usize, usize, String)> {
    let lines: Vec<&str> = content.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let mut chunks = Vec::new();
    let mut idx = 0usize;
    while idx < lines.len() {
        let start_idx = idx;
        let mut buf = String::new();
        let mut end_idx = idx;

        while end_idx < lines.len() {
            let raw_line = lines[end_idx];
            let line = if raw_line.len() > CHUNK_HARD_CHARS {
                truncate_utf8(raw_line, CHUNK_HARD_CHARS)
            } else {
                raw_line
            };
            let next_len = buf.len() + line.len() + 1;

            if !buf.is_empty() && next_len > CHUNK_HARD_CHARS {
                break;
            }
            if buf.len() >= CHUNK_SOFT_CHARS && is_natural_boundary(line) {
                break;
            }

            if !buf.is_empty() {
                buf.push('\n');
            }
            buf.push_str(line);
            end_idx += 1;

            if buf.len() >= CHUNK_HARD_CHARS {
                break;
            }
        }

        if buf.trim().is_empty() {
            idx = end_idx.max(idx + 1);
            continue;
        }

        chunks.push((start_idx + 1, end_idx.max(start_idx + 1), buf));

        if end_idx >= lines.len() {
            break;
        }

        // Mantiene ~CHUNK_OVERLAP_CHARS di sovrapposizione sulle righe finali del chunk
        let mut overlap_chars = 0usize;
        let mut next_idx = end_idx;
        while next_idx > start_idx + 1 {
            let line_len = lines[next_idx - 1].len() + 1;
            if overlap_chars + line_len > CHUNK_OVERLAP_CHARS && next_idx < end_idx {
                break;
            }
            overlap_chars += line_len;
            next_idx -= 1;
            if overlap_chars >= CHUNK_OVERLAP_CHARS {
                break;
            }
        }
        idx = next_idx.max(start_idx + 1);
    }

    chunks
}

fn is_skipped_extension_or_name(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(
        name.as_str(),
        "package-lock.json" | "yarn.lock" | "pnpm-lock.yaml" | "cargo.lock" | ".ds_store" | "thumbs.db"
    ) {
        return true;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "svg"
            | "pdf"
            | "zip"
            | "tar"
            | "gz"
            | "7z"
            | "exe"
            | "dll"
            | "so"
            | "dylib"
            | "app"
            | "dmg"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "sqlite"
            | "sqlite-wal"
            | "sqlite-shm"
            | "db"
            | "bin"
            | "dat"
            | "wasm"
            | "mp3"
            | "mp4"
            | "mov"
            | "pyc"
    )
}

fn is_likely_binary(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(8192);
    bytes[..check_len].contains(&0u8)
}

fn collect_indexable_files(root: &Path) -> Vec<PathBuf> {
    fn walk(dir: &Path, root: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut children: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|x| x.path())).collect();
        children.sort();

        for path in children {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let Ok(sym_meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            let file_type = sym_meta.file_type();
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if EXCLUDED_DIRS.contains(&name) || name.starts_with('.') {
                    continue;
                }
                walk(&path, root, out);
                continue;
            }
            if !file_type.is_file() || is_skipped_extension_or_name(&path) {
                continue;
            }
            if sym_meta.len() == 0 || sym_meta.len() as usize > MAX_INDEXABLE_BYTES {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if is_likely_binary(&bytes) || std::str::from_utf8(&bytes).is_err() {
                continue;
            }
            if path.strip_prefix(root).is_ok() {
                out.push(path);
            }
        }
    }

    let mut result = Vec::new();
    walk(root, root, &mut result);
    result
}

// Usato solo dai test (la pipeline di indicizzazione usa la variante con mtime):
// mantenuto per copertura 1:1 della logica estratta da `src-tauri`.
#[allow(dead_code)]
fn reconcile_index_for_files(
    prev: &RagDiskIndex,
    files: Vec<(String, String)>,
    next_embedding_model: Option<String>,
) -> (RagDiskIndex, Vec<usize>) {
    let files_with_mtime = files
        .into_iter()
        .map(|(rel, content)| (rel, content, 0u64))
        .collect();
    reconcile_index_for_files_with_mtimes(prev, files_with_mtime, next_embedding_model)
}

fn reconcile_index_for_files_with_mtimes(
    prev: &RagDiskIndex,
    files: Vec<(String, String, u64)>,
    next_embedding_model: Option<String>,
) -> (RagDiskIndex, Vec<usize>) {
    let model_same = prev.embedding_model == next_embedding_model;
    let mut prev_chunks_by_path: HashMap<String, Vec<RagChunkRecord>> = HashMap::new();
    for ch in &prev.chunks {
        prev_chunks_by_path
            .entry(ch.path.clone())
            .or_default()
            .push(ch.clone());
    }

    let mut next_files: HashMap<String, String> = HashMap::new();
    let mut next_chunks: Vec<RagChunkRecord> = Vec::new();
    let mut need_embedding_indices: Vec<usize> = Vec::new();

    for (rel_path, content, mtime_ms) in files {
        if next_chunks.len() >= MAX_CHUNKS_PER_PROJECT {
            break;
        }
        let content_hash = fnv1a_128_hex(&content);
        let unchanged = prev.files.get(&rel_path) == Some(&content_hash);
        next_files.insert(rel_path.clone(), content_hash.clone());

        if unchanged && model_same {
            if let Some(existing) = prev_chunks_by_path.get(&rel_path) {
                for ch in existing {
                    if next_chunks.len() >= MAX_CHUNKS_PER_PROJECT {
                        break;
                    }
                    let idx = next_chunks.len();
                    let needs_vec = next_embedding_model.is_some() && ch.embedding.is_empty();
                    let mut cloned = ch.clone();
                    if cloned.mtime_ms == 0 && mtime_ms > 0 {
                        cloned.mtime_ms = mtime_ms;
                    }
                    next_chunks.push(cloned);
                    if needs_vec {
                        need_embedding_indices.push(idx);
                    }
                }
                continue;
            }
        }

        let sliced = chunk_text_lines(&rel_path, &content);
        for (chunk_num, (start_line, end_line, text)) in sliced.into_iter().enumerate() {
            if next_chunks.len() >= MAX_CHUNKS_PER_PROJECT {
                break;
            }
            let idx = next_chunks.len();
            if next_embedding_model.is_some() {
                need_embedding_indices.push(idx);
            }
            next_chunks.push(RagChunkRecord {
                id: format!("{}:{}#{}", rel_path, start_line, chunk_num),
                path: rel_path.clone(),
                start_line,
                end_line,
                content: text,
                embedding: Vec::new(),
                mtime_ms,
            });
        }
    }

    let next_index = RagDiskIndex {
        version: INDEX_VERSION,
        embedding_model: next_embedding_model,
        files: next_files,
        chunks: next_chunks,
        last_indexed_at_ms: now_epoch_ms(),
    };
    (next_index, need_embedding_indices)
}

fn tokenize_terms(text: &str) -> Vec<String> {
    let mut terms = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_alphanumeric() || ch == '_' {
            for lc in ch.to_lowercase() {
                cur.push(lc);
            }
        } else if !cur.is_empty() {
            if cur.chars().count() >= 2 {
                terms.push(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
        }
    }
    if !cur.is_empty() && cur.chars().count() >= 2 {
        terms.push(cur);
    }
    terms
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = x as f64;
        let yf = y as f64;
        dot += xf * yf;
        na += xf * xf;
        nb += yf * yf;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        (dot / denom).clamp(0.0, 1.0)
    }
}

fn reciprocal_rank_fusion(rankings: &[Vec<usize>], k: f64) -> HashMap<usize, f64> {
    let mut fused: HashMap<usize, f64> = HashMap::new();
    let safe_k = k.max(1.0);
    for list in rankings {
        for (rank_idx, &chunk_idx) in list.iter().enumerate() {
            let contribution = 1.0 / (safe_k + (rank_idx + 1) as f64);
            *fused.entry(chunk_idx).or_insert(0.0) += contribution;
        }
    }
    fused
}

fn temporal_boost_factor(mtime_ms: u64, now_ms: u64, half_life_days: f64, floor: f64) -> f64 {
    if mtime_ms == 0 || now_ms <= mtime_ms {
        return 1.0;
    }
    let age_days = (now_ms - mtime_ms) as f64 / 86_400_000.0;
    let decay = 0.5f64.powf(age_days / half_life_days.max(1.0));
    decay.clamp(floor.clamp(0.1, 1.0), 1.0)
}

fn score_chunks_hybrid(
    index: &RagDiskIndex,
    query: &str,
    query_embedding: Option<&[f32]>,
    top_k: usize,
    exclude_paths: &HashSet<String>,
) -> RagSearchResponse {
    score_chunks_hybrid_at(
        index,
        query,
        query_embedding,
        top_k,
        exclude_paths,
        now_epoch_ms(),
    )
}

fn score_chunks_hybrid_at(
    index: &RagDiskIndex,
    query: &str,
    query_embedding: Option<&[f32]>,
    top_k: usize,
    exclude_paths: &HashSet<String>,
    now_ms: u64,
) -> RagSearchResponse {
    let effective_k = top_k.clamp(1, 20);
    if index.chunks.is_empty() {
        return RagSearchResponse {
            hits: Vec::new(),
            total_chars: 0,
            used_semantic: false,
            embedding_model: index.embedding_model.clone(),
        };
    }

    let query_terms = tokenize_terms(query);
    let query_term_set: HashSet<String> = query_terms.into_iter().collect();

    let mut doc_term_freqs: Vec<(usize, HashMap<String, usize>, usize)> = Vec::new();
    let mut df: HashMap<String, usize> = HashMap::new();
    let mut total_doc_len = 0usize;

    for (idx, chunk) in index.chunks.iter().enumerate() {
        if exclude_paths.contains(&chunk.path) {
            continue;
        }
        let tokens = tokenize_terms(&format!("{}\n{}", chunk.path, chunk.content));
        let len = tokens.len().max(1);
        total_doc_len += len;
        let mut tf: HashMap<String, usize> = HashMap::new();
        for tok in tokens {
            *tf.entry(tok).or_insert(0) += 1;
        }
        for term in tf.keys() {
            if query_term_set.contains(term) {
                *df.entry(term.clone()).or_insert(0) += 1;
            }
        }
        doc_term_freqs.push((idx, tf, len));
    }

    if doc_term_freqs.is_empty() {
        return RagSearchResponse {
            hits: Vec::new(),
            total_chars: 0,
            used_semantic: false,
            embedding_model: index.embedding_model.clone(),
        };
    }

    let n_docs = doc_term_freqs.len() as f64;
    let avg_dl = (total_doc_len as f64 / n_docs).max(1.0);
    let k1 = 1.2f64;
    let b = 0.75f64;

    let mut bm25_scored: Vec<(usize, f64)> = Vec::new();
    for (idx, tf, doc_len) in &doc_term_freqs {
        let mut score = 0.0f64;
        for term in &query_term_set {
            let Some(&freq) = tf.get(term) else {
                continue;
            };
            let n_qi = *df.get(term).unwrap_or(&0) as f64;
            let idf = ((n_docs - n_qi + 0.5) / (n_qi + 0.5) + 1.0).ln().max(0.0);
            let f = freq as f64;
            let dl_norm = 1.0 - b + b * (*doc_len as f64 / avg_dl);
            score += idf * ((f * (k1 + 1.0)) / (f + k1 * dl_norm));
        }
        if score > 0.0 {
            bm25_scored.push((*idx, score));
        }
    }
    bm25_scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let bm25_ranking: Vec<usize> = bm25_scored.iter().map(|(idx, _)| *idx).collect();

    let q_emb = query_embedding.filter(|v| !v.is_empty());
    let mut semantic_scored: Vec<(usize, f64)> = Vec::new();
    if let Some(qv) = q_emb {
        for (chunk_idx, _, _) in &doc_term_freqs {
            let ch = &index.chunks[*chunk_idx];
            if ch.embedding.len() == qv.len() {
                let cos = cosine_similarity(qv, &ch.embedding);
                if cos > 0.0 {
                    semantic_scored.push((*chunk_idx, cos));
                }
            }
        }
    }
    semantic_scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let semantic_ranking: Vec<usize> = semantic_scored.iter().map(|(idx, _)| *idx).collect();
    let used_semantic = !semantic_ranking.is_empty();

    let mut ranking_lists: Vec<Vec<usize>> = Vec::new();
    if !bm25_ranking.is_empty() {
        ranking_lists.push(bm25_ranking);
    }
    if !semantic_ranking.is_empty() {
        ranking_lists.push(semantic_ranking);
    }

    let fused_scores = reciprocal_rank_fusion(&ranking_lists, 60.0);
    let mut ranked: Vec<(usize, f64, bool)> = fused_scores
        .into_iter()
        .map(|(chunk_idx, rrf_score)| {
            let ch = &index.chunks[chunk_idx];
            let boost = temporal_boost_factor(ch.mtime_ms, now_ms, 14.0, 0.75);
            (chunk_idx, rrf_score * boost, used_semantic)
        })
        .filter(|(_, score, _)| *score > 0.0)
        .collect();

    ranked.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });

    let mut per_file_counts: HashMap<String, usize> = HashMap::new();
    let mut hits = Vec::new();
    let mut total_chars = 0usize;

    for (chunk_idx, score, is_sem) in ranked {
        if hits.len() >= effective_k {
            break;
        }
        let ch = &index.chunks[chunk_idx];
        let count = per_file_counts.entry(ch.path.clone()).or_insert(0);
        if *count >= 2 {
            continue;
        }
        *count += 1;
        total_chars += ch.content.len();
        hits.push(RagQueryHit {
            path: ch.path.clone(),
            start_line: ch.start_line,
            end_line: ch.end_line,
            content: ch.content.clone(),
            score: (score * 10_000.0).round() / 10_000.0,
            matched_by: if is_sem {
                "hybrid".to_string()
            } else {
                "bm25".to_string()
            },
        });
    }

    RagSearchResponse {
        hits,
        total_chars,
        used_semantic,
        embedding_model: index.embedding_model.clone(),
    }
}

fn load_disk_index(path: &Path) -> RagDiskIndex {
    let Ok(raw) = fs::read_to_string(path) else {
        return RagDiskIndex::default();
    };
    match serde_json::from_str::<RagDiskIndex>(&raw) {
        Ok(idx) if idx.version == INDEX_VERSION => idx,
        _ => RagDiskIndex::default(),
    }
}

fn save_disk_index_atomic(path: &Path, index: &RagDiskIndex) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Impossibile creare {}: {}", parent.display(), e))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let serialized = serde_json::to_string(index)
        .map_err(|e| format!("Errore serializzazione indice RAG: {}", e))?;
    fs::write(&tmp_path, serialized)
        .map_err(|e| format!("Errore scrittura temporanea indice RAG: {}", e))?;
    fs::rename(&tmp_path, path)
        .map_err(|e| format!("Errore salvataggio atomico indice RAG: {}", e))
}

fn pick_embedding_model_from_names(names: &[String]) -> Option<String> {
    let lower_pairs: Vec<(String, &String)> = names
        .iter()
        .map(|n| (n.trim().to_ascii_lowercase(), n))
        .collect();

    for exact_prefix in ["nomic-embed-text", "mxbai-embed-large", "all-minilm"] {
        if let Some((_, orig)) = lower_pairs
            .iter()
            .find(|(low, _)| low == exact_prefix || low.starts_with(&format!("{}:", exact_prefix)))
        {
            return Some((*orig).clone());
        }
    }
    for hint in ["embed", "bge"] {
        if let Some((_, orig)) = lower_pairs.iter().find(|(low, _)| low.contains(hint)) {
            return Some((*orig).clone());
        }
    }
    None
}

async fn detect_ollama_embedding_model(client: &reqwest::Client, ollama_url: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct TagEntry {
        name: String,
    }
    #[derive(Deserialize)]
    struct TagsResponse {
        models: Option<Vec<TagEntry>>,
    }

    let url = format!("{}/api/tags", ollama_url);
    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed = resp.json::<TagsResponse>().await.ok()?;
    let names: Vec<String> = parsed
        .models
        .unwrap_or_default()
        .into_iter()
        .map(|m| m.name)
        .collect();
    pick_embedding_model_from_names(&names)
}

async fn request_ollama_embedding(
    client: &reqwest::Client,
    ollama_url: &str,
    model: &str,
    prompt_text: &str,
) -> Option<Vec<f32>> {
    #[derive(Serialize)]
    struct EmbedReq<'a> {
        model: &'a str,
        prompt: &'a str,
    }
    #[derive(Deserialize)]
    struct EmbedResp {
        embedding: Option<Vec<f32>>,
    }

    let url = format!("{}/api/embeddings", ollama_url);
    let resp = client
        .post(&url)
        .timeout(Duration::from_secs(12))
        .json(&EmbedReq {
            model,
            prompt: prompt_text,
        })
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed = resp.json::<EmbedResp>().await.ok()?;
    parsed.embedding.filter(|v| !v.is_empty())
}

fn build_status(root: &Path, index: &RagDiskIndex, active_model: Option<String>) -> RagIndexStatus {
    let semantic_ready = active_model.is_some()
        && index.embedding_model == active_model
        && !index.chunks.is_empty()
        && index.chunks.iter().any(|c| !c.embedding.is_empty());
    RagIndexStatus {
        indexed_files: index.files.len(),
        total_chunks: index.chunks.len(),
        embedding_model: active_model.or_else(|| index.embedding_model.clone()),
        semantic_enabled: semantic_ready,
        recommended_model: RECOMMENDED_EMBEDDING_MODEL.to_string(),
        last_indexed_at_ms: index.last_indexed_at_ms,
        index_path: index_file_path(root).to_string_lossy().to_string(),
    }
}

pub async fn index_project_rag(
    notify: &NotifyFn,
    http: &reqwest::Client,
    root: &Path,
    ollama_url: Option<String>,
    force: Option<bool>,
) -> Result<RagIndexStatus, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let force_rebuild = force.unwrap_or(false);
    let detected_model = detect_ollama_embedding_model(http, &endpoint).await;

    let _writer_guard = rag_writer_lock().lock().await;
    let idx_path = index_file_path(root);
    let prev_index = if force_rebuild {
        RagDiskIndex::default()
    } else {
        let _io_guard = rag_io_lock().lock().await;
        load_disk_index(&idx_path)
    };
    // Se Ollama è offline durante una re-indicizzazione incrementale, preserva il modello e gli embedding già su disco
    let effective_model = detected_model
        .clone()
        .or_else(|| if force_rebuild { None } else { prev_index.embedding_model.clone() });

    let root_for_scan = root.to_path_buf();
    let scanned_files = tokio::task::spawn_blocking(move || -> Vec<(String, String, u64)> {
        collect_indexable_files(&root_for_scan)
            .into_iter()
            .filter_map(|abs| {
                let rel = abs
                    .strip_prefix(&root_for_scan)
                    .ok()?
                    .to_string_lossy()
                    .replace('\\', "/");
                let text = fs::read_to_string(&abs).ok()?;
                let mtime_ms = fs::metadata(&abs)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                Some((rel, text, mtime_ms))
            })
            .collect()
    })
    .await
    .map_err(|e| format!("Errore scansione file RAG: {}", e))?;

    let total_files = scanned_files.len();
    let (mut next_index, pending_indices) =
        reconcile_index_for_files_with_mtimes(&prev_index, scanned_files, effective_model.clone());

    if let (Some(ref model_name), true) = (&detected_model, !pending_indices.is_empty()) {
        let total_pending = pending_indices.len();
        let mut done_pending = 0usize;
        for batch in pending_indices.chunks(EMBED_CONCURRENCY) {
            let futs = batch.iter().map(|&idx| {
                let ch = &next_index.chunks[idx];
                let snippet = format!("File: {}\n{}", ch.path, ch.content);
                let client = http.clone();
                let url = endpoint.clone();
                let model = model_name.clone();
                async move { (idx, request_ollama_embedding(&client, &url, &model, &snippet).await) }
            });
            let results = join_all(futs).await;
            for (idx, emb_opt) in results {
                done_pending += 1;
                if let Some(vec) = emb_opt {
                    next_index.chunks[idx].embedding = vec;
                }
            }
            let processed_ratio = if total_pending > 0 && total_files > 0 {
                ((done_pending * total_files) / total_pending).min(total_files)
            } else {
                total_files
            };
            notify(
                "rag-index-progress",
                serde_json::to_value(RagIndexProgress {
                    processed_files: processed_ratio,
                    total_files,
                    total_chunks: next_index.chunks.len(),
                    semantic_enabled: true,
                })
                .unwrap_or(serde_json::Value::Null),
            );
        }
    } else {
        notify(
            "rag-index-progress",
            serde_json::to_value(RagIndexProgress {
                processed_files: total_files,
                total_files,
                total_chunks: next_index.chunks.len(),
                semantic_enabled: detected_model.is_some(),
            })
            .unwrap_or(serde_json::Value::Null),
        );
    }

    {
        let _io_guard = rag_io_lock().lock().await;
        save_disk_index_atomic(&idx_path, &next_index)?;
    }
    Ok(build_status(root, &next_index, detected_model))
}

pub async fn query_project_rag(
    http: &reqwest::Client,
    root: &Path,
    query: String,
    ollama_url: Option<String>,
    top_k: Option<usize>,
    exclude_paths: Option<Vec<String>>,
) -> Result<RagSearchResponse, String> {
    let trimmed_query = query.trim();
    if trimmed_query.is_empty() {
        return Ok(RagSearchResponse {
            hits: Vec::new(),
            total_chars: 0,
            used_semantic: false,
            embedding_model: None,
        });
    }

    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let idx_path = index_file_path(root);
    let disk_index = {
        let _io_guard = rag_io_lock().lock().await;
        load_disk_index(&idx_path)
    };

    if disk_index.chunks.is_empty() {
        return Ok(RagSearchResponse {
            hits: Vec::new(),
            total_chars: 0,
            used_semantic: false,
            embedding_model: disk_index.embedding_model,
        });
    }

    let query_embedding = if let Some(ref model_name) = disk_index.embedding_model {
        request_ollama_embedding(http, &endpoint, model_name, trimmed_query).await
    } else {
        None
    };

    let exclude_set: HashSet<String> = exclude_paths
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.trim().trim_start_matches("./").to_string())
        .collect();

    Ok(score_chunks_hybrid(
        &disk_index,
        trimmed_query,
        query_embedding.as_deref(),
        top_k.unwrap_or(6),
        &exclude_set,
    ))
}

pub async fn get_rag_status(
    http: &reqwest::Client,
    root: &Path,
    ollama_url: Option<String>,
) -> Result<RagIndexStatus, String> {
    let endpoint = normalize_base_url(ollama_url, DEFAULT_OLLAMA_URL);
    let active_model = detect_ollama_embedding_model(http, &endpoint).await;
    let idx_path = index_file_path(root);
    let disk_index = {
        let _io_guard = rag_io_lock().lock().await;
        load_disk_index(&idx_path)
    };
    Ok(build_status(root, &disk_index, active_model))
}

pub async fn clear_project_rag(root: &Path) -> Result<(), String> {
    let idx_path = index_file_path(root);
    let _writer_guard = rag_writer_lock().lock().await;
    let _io_guard = rag_io_lock().lock().await;
    if idx_path.exists() {
        fs::remove_file(&idx_path)
            .map_err(|e| format!("Errore rimozione indice RAG: {}", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_markdown_and_code_with_overlap_and_line_bounds() {
        let mut lines = Vec::new();
        for i in 1..=60 {
            lines.push(format!(
                "// line {} some substantive implementation tokens alpha beta gamma {}",
                i,
                i * 3
            ));
        }
        let content = lines.join("\n");
        let chunks = chunk_text_lines("src/sample.rs", &content);
        assert!(chunks.len() >= 2);
        assert_eq!(chunks[0].0, 1);
        for (start, end, text) in &chunks {
            assert!(*start >= 1 && *end >= *start);
            assert!(text.len() <= 1450);
            assert!(!text.trim().is_empty());
        }
        assert!(chunks[1].0 <= chunks[0].1 + 1, "chunks should overlap or abut cleanly");
    }

    #[test]
    fn skips_binary_oversize_and_syndai_dir() {
        let temp_dir = std::env::temp_dir().join(format!("synd_rag_skip_{}", std::process::id()));
        let outside_file = std::env::temp_dir().join(format!("synd_rag_outside_{}.txt", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(temp_dir.join(".syndai")).unwrap();
        fs::create_dir_all(temp_dir.join("src")).unwrap();
        fs::write(&outside_file, "secret outside sandbox").unwrap();
        fs::write(temp_dir.join(".syndai/rag-index.json"), "{}").unwrap();
        fs::write(temp_dir.join("src/binary.dat"), &[0u8, 159u8, 0u8, 42u8]).unwrap();
        fs::write(temp_dir.join("src/huge.txt"), "a".repeat(600 * 1024)).unwrap();
        fs::write(temp_dir.join("src/valid.md"), "# Titolo\nContenuto reale di trading.").unwrap();

        #[cfg(unix)]
        {
            let _ = std::os::unix::fs::symlink(&outside_file, temp_dir.join("src/leak_link.txt"));
            let _ = std::os::unix::fs::symlink(&temp_dir, temp_dir.join("src/loop_dir"));
        }

        let files = collect_indexable_files(&temp_dir);
        let rels: Vec<String> = files
            .iter()
            .filter_map(|p| p.strip_prefix(&temp_dir).ok())
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();

        let _ = fs::remove_dir_all(&temp_dir);
        let _ = fs::remove_file(&outside_file);
        assert_eq!(rels, vec!["src/valid.md".to_string()]);
    }

    #[test]
    fn incremental_hash_preserves_unchanged_chunks_and_vectors() {
        let prev_files = vec![
            ("a.rs".to_string(), "fn alpha() { let x = 1; }\n".to_string()),
            ("b.rs".to_string(), "fn beta() { let y = 2; }\n".to_string()),
        ];
        let (mut idx1, need1) = reconcile_index_for_files(
            &RagDiskIndex::default(),
            prev_files.clone(),
            Some("nomic-embed-text".into()),
        );
        assert_eq!(need1.len(), 2);
        for i in need1 {
            idx1.chunks[i].embedding = vec![1.0, 0.0];
        }

        let next_files = vec![
            ("a.rs".to_string(), "fn alpha() { let x = 1; }\n".to_string()),
            ("b.rs".to_string(), "fn beta_updated() { let y = 99; }\n".to_string()),
        ];
        let (idx2, need2) =
            reconcile_index_for_files(&idx1, next_files, Some("nomic-embed-text".into()));
        assert_eq!(need2.len(), 1);
        assert_eq!(idx2.chunks[need2[0]].path, "b.rs");
        let a_chunk = idx2.chunks.iter().find(|c| c.path == "a.rs").unwrap();
        assert_eq!(a_chunk.embedding, vec![1.0, 0.0]);
    }

    #[test]
    fn invalidates_stale_vectors_when_embedding_model_changes() {
        let files = vec![(
            "a.md".to_string(),
            "# Capitolo 1\nStrategie di gestione del rischio.".to_string(),
        )];
        let (mut idx1, _) = reconcile_index_for_files(&RagDiskIndex::default(), files.clone(), None);
        assert!(idx1.chunks[0].embedding.is_empty());

        let (idx2, need2) =
            reconcile_index_for_files(&idx1, files.clone(), Some("nomic-embed-text".into()));
        assert_eq!(need2, vec![0]);
        assert!(idx2.chunks[0].embedding.is_empty());

        idx1.embedding_model = Some("old-embed".into());
        idx1.chunks[0].embedding = vec![0.5, 0.5];
        let (idx3, need3) =
            reconcile_index_for_files(&idx1, files, Some("nomic-embed-text".into()));
        assert_eq!(need3, vec![0]);
        assert!(idx3.chunks[0].embedding.is_empty());
    }

    #[test]
    fn hybrid_and_bm25_scoring_respects_diversity_and_exclusions() {
        let empty = RagDiskIndex::default();
        let empty_res = score_chunks_hybrid(&empty, "rischio trading", None, 6, &HashSet::new());
        assert!(empty_res.hits.is_empty());

        let idx = RagDiskIndex {
            version: 1,
            embedding_model: Some("nomic-embed-text".into()),
            files: HashMap::new(),
            last_indexed_at_ms: 1,
            chunks: vec![
                RagChunkRecord {
                    id: "1".into(),
                    path: "chapters/01.md".into(),
                    start_line: 1,
                    end_line: 10,
                    content: "Gestione del rischio e stop loss nel trading online.".into(),
                    embedding: vec![0.95, 0.05],
                    mtime_ms: 0,
                },
                RagChunkRecord {
                    id: "2".into(),
                    path: "chapters/01.md".into(),
                    start_line: 11,
                    end_line: 20,
                    content: "Altre note sul trading intraday e leva.".into(),
                    embedding: vec![0.90, 0.10],
                    mtime_ms: 0,
                },
                RagChunkRecord {
                    id: "3".into(),
                    path: "chapters/01.md".into(),
                    start_line: 21,
                    end_line: 30,
                    content: "Terzo blocco dello stesso file sul rischio.".into(),
                    embedding: vec![0.88, 0.12],
                    mtime_ms: 0,
                },
                RagChunkRecord {
                    id: "4".into(),
                    path: "chapters/02.md".into(),
                    start_line: 1,
                    end_line: 15,
                    content: "Analisi tecnica e gestione rischio avanzata.".into(),
                    embedding: vec![0.80, 0.20],
                    mtime_ms: 0,
                },
            ],
        };

        let res_sem =
            score_chunks_hybrid(&idx, "rischio trading", Some(&[1.0, 0.0]), 6, &HashSet::new());
        assert!(res_sem.used_semantic);
        let ch1_count = res_sem.hits.iter().filter(|h| h.path == "chapters/01.md").count();
        assert!(ch1_count <= 2, "at most 2 chunks per file");
        assert!(res_sem.hits.iter().any(|h| h.path == "chapters/02.md"));

        let mut excl = HashSet::new();
        excl.insert("chapters/01.md".to_string());
        let res_bm25 = score_chunks_hybrid(&idx, "rischio", None, 6, &excl);
        assert!(!res_bm25.used_semantic);
        assert!(res_bm25.hits.iter().all(|h| h.path != "chapters/01.md"));
        assert!(res_bm25
            .hits
            .iter()
            .all(|h| h.matched_by == "bm25" && h.score.is_finite()));
    }

    #[test]
    fn rrf_and_temporal_boost_favor_dual_list_and_recent_chunks() {
        let bm25_list = vec![10usize, 20usize];
        let sem_list = vec![20usize, 30usize];
        let fused = reciprocal_rank_fusion(&[bm25_list, sem_list], 60.0);
        // Chunk 20 appears in both lists (rank 2 + rank 1) and must outrank single-list rank 1 (chunk 10)
        assert!(fused[&20] > fused[&10]);
        assert!((fused[&10] - (1.0 / 61.0)).abs() < 1e-12);
        assert!((fused[&20] - (1.0 / 62.0 + 1.0 / 61.0)).abs() < 1e-12);

        let now_ms = 1_750_000_000_000u64;
        let recent_ms = now_ms - 86_400_000; // 1 day old
        let old_ms = now_ms - 90 * 86_400_000; // 90 days old
        let b_recent = temporal_boost_factor(recent_ms, now_ms, 14.0, 0.75);
        let b_old = temporal_boost_factor(old_ms, now_ms, 14.0, 0.75);
        assert!(b_recent > b_old);
        assert!((b_old - 0.75).abs() < 1e-12);
        assert!((temporal_boost_factor(0, now_ms, 14.0, 0.75) - 1.0).abs() < 1e-12);

        let idx = RagDiskIndex {
            version: 1,
            embedding_model: Some("nomic-embed-text".into()),
            files: HashMap::new(),
            last_indexed_at_ms: now_ms,
            chunks: vec![
                RagChunkRecord {
                    id: "old".into(),
                    path: "legacy.ts".into(),
                    start_line: 1,
                    end_line: 10,
                    content: "router auth session token validation".into(),
                    embedding: vec![0.95, 0.05],
                    mtime_ms: old_ms,
                },
                RagChunkRecord {
                    id: "new".into(),
                    path: "recent.ts".into(),
                    start_line: 1,
                    end_line: 10,
                    content: "router auth session token validation".into(),
                    embedding: vec![0.95, 0.05],
                    mtime_ms: recent_ms,
                },
            ],
        };

        let res = score_chunks_hybrid_at(
            &idx,
            "router auth session",
            Some(&[1.0, 0.0]),
            4,
            &HashSet::new(),
            now_ms,
        );
        assert_eq!(res.hits.len(), 2);
        assert_eq!(res.hits[0].path, "recent.ts");
        assert!(res.hits[0].score >= res.hits[1].score);
    }
}
