use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::agent::get_active_project_root;
use crate::AppState;

pub const DEFAULT_COMPRESSION_THRESHOLD_BYTES: usize = 6144;
const CONTEXT_INDEX_VERSION: u32 = 1;
const CHUNK_SOFT_CHARS: usize = 1200;
const CHUNK_HARD_CHARS: usize = 1800;
const CHUNK_OVERLAP_CHARS: usize = 160;
const MAX_CHUNKS_STORED: usize = 600;
const MAX_ENTRIES_STORED: usize = 120;
const MAX_SNIPPET_CHARS: usize = 900;

static CTX_STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static GLOBAL_FALLBACK_INDEX: OnceLock<Mutex<ContextDiskIndex>> = OnceLock::new();

fn ctx_store_lock() -> &'static Mutex<()> {
    CTX_STORE_LOCK.get_or_init(|| Mutex::new(()))
}

fn global_fallback_index() -> &'static Mutex<ContextDiskIndex> {
    GLOBAL_FALLBACK_INDEX.get_or_init(|| Mutex::new(ContextDiskIndex::default()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressedOutput {
    pub compressed: bool,
    pub summary: String,
    pub pointer: String,
    pub total_bytes: usize,
    pub shown_bytes: usize,
    pub indexed_chunks: usize,
    pub source: String,
    pub session_id: String,
    pub indexed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSearchHit {
    pub chunk_id: String,
    pub source: String,
    pub session_id: String,
    pub category: String,
    pub start_line: usize,
    pub end_line: usize,
    pub snippet: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextStats {
    pub total_indexed_bytes: usize,
    pub chunk_count: usize,
    pub entry_count: usize,
    pub index_disk_bytes: u64,
    pub index_path: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContextEntryMeta {
    entry_hash: String,
    source: String,
    session_id: String,
    category: String,
    total_bytes: usize,
    chunk_count: usize,
    created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContextChunkRecord {
    chunk_id: String,
    entry_hash: String,
    source: String,
    session_id: String,
    category: String,
    start_line: usize,
    end_line: usize,
    content: String,
    created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ContextDiskIndex {
    version: u32,
    entries: Vec<ContextEntryMeta>,
    chunks: Vec<ContextChunkRecord>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn fnv1a_128_hex(input: &str) -> String {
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

pub fn truncate_utf8_prefix(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut cut = max_bytes;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    &s[..cut]
}

fn truncate_utf8_suffix(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut start = s.len().saturating_sub(max_bytes);
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    &s[start..]
}

pub fn tokenize_terms(text: &str) -> Vec<String> {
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

fn context_index_file_path(root: &Path) -> PathBuf {
    root.join(".syndai").join("context-index.json")
}

fn load_index_from_path(path: &Path) -> ContextDiskIndex {
    let Ok(raw) = fs::read_to_string(path) else {
        return ContextDiskIndex {
            version: CONTEXT_INDEX_VERSION,
            entries: Vec::new(),
            chunks: Vec::new(),
        };
    };
    match serde_json::from_str::<ContextDiskIndex>(&raw) {
        Ok(idx) if idx.version == CONTEXT_INDEX_VERSION => idx,
        _ => ContextDiskIndex {
            version: CONTEXT_INDEX_VERSION,
            entries: Vec::new(),
            chunks: Vec::new(),
        },
    }
}

fn save_index_to_path(path: &Path, index: &ContextDiskIndex) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Impossibile creare {}: {}", parent.display(), e))?;
    }
    let json = serde_json::to_string(index)
        .map_err(|e| format!("Errore serializzazione context-index: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &json).map_err(|e| format!("Errore scrittura context-index: {}", e))?;
    fs::rename(&tmp, path).map_err(|e| format!("Errore commit context-index: {}", e))?;
    Ok(())
}

fn is_natural_boundary(line: &str) -> bool {
    let t = line.trim_start();
    t.is_empty()
        || t.starts_with('#')
        || t.starts_with("```")
        || t.starts_with("fn ")
        || t.starts_with("pub ")
        || t.starts_with("export ")
        || t.starts_with("function ")
        || t.starts_with("class ")
        || t.starts_with("def ")
        || t.starts_with("FAIL ")
        || t.starts_with("error")
}

fn chunk_context_lines(content: &str) -> Vec<(usize, usize, String)> {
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
                truncate_utf8_prefix(raw_line, CHUNK_HARD_CHARS)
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

        let mut overlap = 0usize;
        let mut next_idx = end_idx;
        while next_idx > start_idx + 1 {
            let line_len = lines[next_idx - 1].len() + 1;
            if overlap + line_len > CHUNK_OVERLAP_CHARS && next_idx < end_idx {
                break;
            }
            overlap += line_len;
            next_idx -= 1;
            if overlap >= CHUNK_OVERLAP_CHARS {
                break;
            }
        }
        idx = next_idx.max(start_idx + 1);
    }

    chunks
}

/// Classifica la gravità di una riga di log:
/// 2 = errore/crash reale (priorità massima), 1 = riferimento di riga (`line <n>`), 0 = normale.
fn error_line_severity(line: &str) -> u8 {
    let lower = line.to_ascii_lowercase();
    if lower.contains("failed")
        || lower.contains("panic")
        || lower.contains("syntaxerror")
        || lower.contains("exception")
        || lower.contains("traceback")
        || lower.contains("error:")
        || lower.contains("error[")
        || lower.starts_with("err!")
        || lower.starts_with("fail ")
        || lower
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|tok| tok == "error")
    {
        return 2;
    }

    let bytes = lower.as_bytes();
    for (idx, _) in lower.match_indices("line ") {
        if let Some(&next) = bytes.get(idx + 5) {
            if next.is_ascii_digit() {
                return 1;
            }
        }
    }
    0
}

fn extract_error_context_block(
    lines: &[&str],
    head: &str,
    tail: &str,
    max_bytes: usize,
) -> String {
    if lines.is_empty() || max_bytes < 80 {
        return String::new();
    }

    let mut severities = vec![0u8; lines.len()];
    let mut has_critical = false;
    let mut has_any = false;
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || head.contains(trimmed) || tail.contains(trimmed) {
            continue;
        }
        let sev = error_line_severity(trimmed);
        if sev > 0 {
            severities[idx] = sev;
            has_any = true;
            if sev == 2 {
                has_critical = true;
            }
        }
    }
    if !has_any {
        return String::new();
    }

    // Se esistono veri errori (sev == 2), seleziona prima quelli con ±2 righe di contesto
    // così semplici riferimenti numerici ("line 42") non saturano mai il budget del blocco errori.
    let min_sev = if has_critical { 2 } else { 1 };
    let mut include = vec![false; lines.len()];
    for (idx, &sev) in severities.iter().enumerate() {
        if sev >= min_sev {
            let start = idx.saturating_sub(2);
            let end = (idx + 2).min(lines.len() - 1);
            for flag in &mut include[start..=end] {
                *flag = true;
            }
        }
    }

    let mut out = String::from("... [Error Matches]\n");
    let mut prev_included = false;
    let mut added_hunk_line = false;

    for (idx, &raw_line) in lines.iter().enumerate() {
        if !include[idx] {
            prev_included = false;
            continue;
        }
        let line_clean = truncate_utf8_prefix(raw_line.trim_end(), 220);
        if line_clean.trim().is_empty() {
            prev_included = true;
            continue;
        }
        if added_hunk_line && !prev_included {
            if out.len() + 4 > max_bytes {
                break;
            }
            out.push_str("---\n");
        }
        let formatted = format!("L{}: {}\n", idx + 1, line_clean);
        if out.len() + formatted.len() > max_bytes {
            break;
        }
        out.push_str(&formatted);
        prev_included = true;
        added_hunk_line = true;
    }

    if !added_hunk_line {
        String::new()
    } else {
        out.trim_end().to_string()
    }
}

fn build_head_error_tail_excerpt(output: &str, _category: &str, max_bytes: usize) -> String {
    const TARGET_HEAD_BYTES: usize = 800;
    const TARGET_TAIL_BYTES: usize = 2200;
    const TARGET_ERROR_BYTES: usize = 1200;
    const SEP: &str = "\n\n";

    let lines: Vec<&str> = output.lines().collect();
    let mut head_budget = TARGET_HEAD_BYTES.min(max_bytes / 3).max(200.min(max_bytes));
    let mut tail_budget = TARGET_TAIL_BYTES.min(max_bytes);

    let compose = |h_bytes: usize, t_bytes: usize, err_budget: usize| -> String {
        let head = truncate_utf8_prefix(output, h_bytes).trim_end();
        let tail = truncate_utf8_suffix(output, t_bytes).trim_start();
        let middle = extract_error_context_block(&lines, head, tail, err_budget);

        let mut sections = Vec::new();
        if !head.is_empty() {
            sections.push(head.to_string());
        }
        if !middle.is_empty() {
            sections.push(middle);
        } else {
            sections.push("... [output centrale indicizzato] ...".to_string());
        }
        if !tail.is_empty() && tail != head {
            sections.push(tail.to_string());
        }
        sections.join(SEP)
    };

    // Prima prova completa: ~800 head + error matches (±2 righe) + ~2200 tail
    let mut excerpt = compose(head_budget, tail_budget, TARGET_ERROR_BYTES);
    if excerpt.len() <= max_bytes {
        return excerpt;
    }

    // Se supera il tetto (4096 inclusivo del puntatore), riduce prima Tail, poi Head, infine il blocco errori
    let over = excerpt.len().saturating_sub(max_bytes);
    if tail_budget > 900 {
        let reduce_tail = over.min(tail_budget - 900);
        tail_budget -= reduce_tail;
        excerpt = compose(head_budget, tail_budget, TARGET_ERROR_BYTES);
    }
    if excerpt.len() > max_bytes && head_budget > 350 {
        let over_h = excerpt.len().saturating_sub(max_bytes);
        head_budget -= over_h.min(head_budget - 350);
        excerpt = compose(head_budget, tail_budget, TARGET_ERROR_BYTES);
    }
    if excerpt.len() > max_bytes {
        let over_m = excerpt.len().saturating_sub(max_bytes);
        let err_budget = TARGET_ERROR_BYTES.saturating_sub(over_m + 32);
        excerpt = compose(head_budget, tail_budget, err_budget);
    }
    if excerpt.len() > max_bytes {
        truncate_utf8_prefix(&excerpt, max_bytes).trim_end().to_string()
    } else {
        excerpt
    }
}

fn upsert_into_index(
    index: &mut ContextDiskIndex,
    output: &str,
    source: &str,
    session_id: &str,
    category: &str,
) -> usize {
    index.version = CONTEXT_INDEX_VERSION;
    let entry_hash = fnv1a_128_hex(&format!("{}\n{}\n{}", source, session_id, output));
    if let Some(existing) = index.entries.iter().find(|e| e.entry_hash == entry_hash) {
        return existing.chunk_count;
    }

    let sliced = chunk_context_lines(output);
    let now = now_epoch_ms();
    let chunk_count = sliced.len();
    let short_hash = &entry_hash[..10.min(entry_hash.len())];

    for (i, (start_line, end_line, text)) in sliced.into_iter().enumerate() {
        index.chunks.push(ContextChunkRecord {
            chunk_id: format!("ctx-{}-{}", short_hash, i + 1),
            entry_hash: entry_hash.clone(),
            source: source.to_string(),
            session_id: session_id.to_string(),
            category: category.to_string(),
            start_line,
            end_line,
            content: text,
            created_at_ms: now,
        });
    }

    index.entries.push(ContextEntryMeta {
        entry_hash,
        source: source.to_string(),
        session_id: session_id.to_string(),
        category: category.to_string(),
        total_bytes: output.len(),
        chunk_count,
        created_at_ms: now,
    });

    while index.entries.len() > MAX_ENTRIES_STORED {
        let removed = index.entries.remove(0);
        index.chunks.retain(|c| c.entry_hash != removed.entry_hash);
    }
    while index.chunks.len() > MAX_CHUNKS_STORED {
        if let Some(first) = index.entries.first().map(|e| e.entry_hash.clone()) {
            index.entries.remove(0);
            index.chunks.retain(|c| c.entry_hash != first);
        } else {
            index.chunks.remove(0);
        }
    }

    chunk_count
}

fn char_trigrams(s: &str) -> HashSet<String> {
    let chars: Vec<char> = s.to_lowercase().chars().collect();
    let mut set = HashSet::new();
    if chars.len() < 3 {
        if !chars.is_empty() {
            set.insert(chars.into_iter().collect());
        }
        return set;
    }
    for win in chars.windows(3) {
        set.insert(win.iter().collect());
    }
    set
}

fn search_in_memory_index(
    index: &ContextDiskIndex,
    query: &str,
    scope: &str,
    session_id: Option<&str>,
    limit: usize,
) -> Vec<ContextSearchHit> {
    let effective_limit = limit.clamp(1, 20);
    let clean_query = query.trim();
    if clean_query.is_empty() || index.chunks.is_empty() {
        return Vec::new();
    }

    let filter_session = matches!(scope, "session" | "current_session")
        .then_some(session_id)
        .flatten()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let candidates: Vec<&ContextChunkRecord> = index
        .chunks
        .iter()
        .filter(|c| match filter_session {
            Some(sid) => c.session_id == sid,
            None => true,
        })
        .collect();

    if candidates.is_empty() {
        return Vec::new();
    }

    let query_terms = tokenize_terms(clean_query);
    let query_term_set: HashSet<String> = query_terms.iter().cloned().collect();
    let query_lower = clean_query.to_ascii_lowercase();

    let mut doc_term_freqs: Vec<(usize, HashMap<String, usize>, usize)> = Vec::new();
    let mut df: HashMap<String, usize> = HashMap::new();
    let mut total_doc_len = 0usize;

    for (idx, chunk) in candidates.iter().enumerate() {
        let tokens = tokenize_terms(&format!("{}\n{}", chunk.source, chunk.content));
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

    let n_docs = doc_term_freqs.len() as f64;
    let avg_dl = (total_doc_len as f64 / n_docs).max(1.0);
    let k1 = 1.2f64;
    let b = 0.75f64;

    let mut scored: Vec<(usize, f64)> = Vec::new();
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
        if candidates[*idx].content.to_ascii_lowercase().contains(&query_lower) {
            score += 2.0;
        }
        if score > 0.0 {
            scored.push((*idx, score));
        }
    }

    // Fallback fuzzy basato su trigrammi e prefissi se BM25 esatto restituisce 0 risultati
    if scored.is_empty() && !query_terms.is_empty() {
        let query_trigrams: Vec<HashSet<String>> =
            query_terms.iter().map(|t| char_trigrams(t)).collect();
        for (idx, tf, _) in &doc_term_freqs {
            let mut fuzzy_score = 0.0f64;
            for (qt, q_tri) in query_terms.iter().zip(query_trigrams.iter()) {
                let mut best_term_sim = 0.0f64;
                for doc_tok in tf.keys() {
                    if doc_tok.contains(qt.as_str()) || qt.contains(doc_tok.as_str()) {
                        best_term_sim = best_term_sim.max(0.75);
                    } else if !q_tri.is_empty() {
                        let d_tri = char_trigrams(doc_tok);
                        let inter = q_tri.intersection(&d_tri).count() as f64;
                        let union = q_tri.union(&d_tri).count().max(1) as f64;
                        let jaccard = inter / union;
                        if jaccard >= 0.35 {
                            best_term_sim = best_term_sim.max(jaccard);
                        }
                    }
                }
                fuzzy_score += best_term_sim;
            }
            if fuzzy_score >= 0.35 {
                scored.push((*idx, fuzzy_score));
            }
        }
    }

    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    scored
        .into_iter()
        .take(effective_limit)
        .map(|(idx, score)| {
            let ch = candidates[idx];
            let snippet = if ch.content.len() > MAX_SNIPPET_CHARS {
                format!("{}...", truncate_utf8_prefix(&ch.content, MAX_SNIPPET_CHARS))
            } else {
                ch.content.clone()
            };
            ContextSearchHit {
                chunk_id: ch.chunk_id.clone(),
                source: ch.source.clone(),
                session_id: ch.session_id.clone(),
                category: ch.category.clone(),
                start_line: ch.start_line,
                end_line: ch.end_line,
                snippet,
                score: (score * 1000.0).round() / 1000.0,
            }
        })
        .collect()
}

pub fn compress_and_index_output(
    root: Option<&Path>,
    output: &str,
    source: &str,
    session_id: &str,
    category: &str,
    threshold_bytes: usize,
) -> CompressedOutput {
    let total_bytes = output.len();
    let effective_threshold = threshold_bytes.max(1024);
    if total_bytes < effective_threshold {
        return CompressedOutput {
            compressed: false,
            summary: output.to_string(),
            pointer: String::new(),
            total_bytes,
            shown_bytes: total_bytes,
            indexed_chunks: 0,
            source: source.to_string(),
            session_id: session_id.to_string(),
            indexed: false,
        };
    }

    let index_res: Result<usize, String> = (|| {
        let _guard = ctx_store_lock()
            .lock()
            .map_err(|_| "Lock context_index non disponibile.".to_string())?;
        if let Some(project_root) = root {
            let idx_path = context_index_file_path(project_root);
            let mut idx = load_index_from_path(&idx_path);
            let count = upsert_into_index(&mut idx, output, source, session_id, category);
            save_index_to_path(&idx_path, &idx)?;
            Ok(count)
        } else {
            let mut idx = global_fallback_index()
                .lock()
                .map_err(|_| "Lock fallback context_index non disponibile.".to_string())?;
            Ok(upsert_into_index(&mut idx, output, source, session_id, category))
        }
    })();

    let (indexed, indexed_chunks) = match index_res {
        Ok(c) => (true, c),
        Err(_) => (false, 0),
    };

    let kb_str = format!("{:.1}", (total_bytes as f64) / 1024.0);
    let pointer = format!(
        "[Indicizzati {} KB ({} chunk) da `{}`. Usa `<<<SYND_CTX_SEARCH query=\"<parole chiave>\" />>>` o `/ctx-search <query>` per cercare dettagli.]",
        kb_str, indexed_chunks, source
    );
    let max_excerpt_bytes = 4096usize.saturating_sub(pointer.len() + 2);
    let excerpt = build_head_error_tail_excerpt(output, category, max_excerpt_bytes);
    let mut summary = if excerpt.is_empty() {
        pointer.clone()
    } else {
        format!("{}\n\n{}", excerpt, pointer)
    };
    if summary.len() > 4096 {
        let budget = 4096usize.saturating_sub(pointer.len() + 2);
        let trimmed_excerpt = truncate_utf8_prefix(&excerpt, budget).trim_end();
        summary = if trimmed_excerpt.is_empty() {
            truncate_utf8_prefix(&pointer, 4096).to_string()
        } else {
            format!("{}\n\n{}", trimmed_excerpt, pointer)
        };
    }
    let shown_bytes = summary.len();

    CompressedOutput {
        compressed: true,
        summary,
        pointer,
        total_bytes,
        shown_bytes,
        indexed_chunks,
        source: source.to_string(),
        session_id: session_id.to_string(),
        indexed,
    }
}

pub fn search_context_index(
    root: Option<&Path>,
    query: &str,
    scope: &str,
    session_id: Option<&str>,
    limit: usize,
) -> Result<Vec<ContextSearchHit>, String> {
    let _guard = ctx_store_lock()
        .lock()
        .map_err(|_| "Lock context_index non disponibile.".to_string())?;
    if let Some(project_root) = root {
        let idx_path = context_index_file_path(project_root);
        let idx = load_index_from_path(&idx_path);
        Ok(search_in_memory_index(&idx, query, scope, session_id, limit))
    } else {
        let idx = global_fallback_index()
            .lock()
            .map_err(|_| "Lock fallback context_index non disponibile.".to_string())?;
        Ok(search_in_memory_index(&idx, query, scope, session_id, limit))
    }
}

pub fn get_context_stats(root: Option<&Path>) -> Result<ContextStats, String> {
    let _guard = ctx_store_lock()
        .lock()
        .map_err(|_| "Lock context_index non disponibile.".to_string())?;
    if let Some(project_root) = root {
        let idx_path = context_index_file_path(project_root);
        let idx = load_index_from_path(&idx_path);
        let disk_bytes = fs::metadata(&idx_path).map(|m| m.len()).unwrap_or(0);
        let total_indexed_bytes = idx.entries.iter().map(|e| e.total_bytes).sum();
        let mut sources = Vec::new();
        for e in &idx.entries {
            if !sources.contains(&e.source) {
                sources.push(e.source.clone());
            }
        }
        Ok(ContextStats {
            total_indexed_bytes,
            chunk_count: idx.chunks.len(),
            entry_count: idx.entries.len(),
            index_disk_bytes: disk_bytes,
            index_path: idx_path.to_string_lossy().to_string(),
            sources,
        })
    } else {
        let idx = global_fallback_index()
            .lock()
            .map_err(|_| "Lock fallback context_index non disponibile.".to_string())?;
        let total_indexed_bytes = idx.entries.iter().map(|e| e.total_bytes).sum();
        let mut sources = Vec::new();
        for e in &idx.entries {
            if !sources.contains(&e.source) {
                sources.push(e.source.clone());
            }
        }
        Ok(ContextStats {
            total_indexed_bytes,
            chunk_count: idx.chunks.len(),
            entry_count: idx.entries.len(),
            index_disk_bytes: 0,
            index_path: "in-memory".to_string(),
            sources,
        })
    }
}

pub fn clear_context_index(root: Option<&Path>) -> Result<(), String> {
    let _guard = ctx_store_lock()
        .lock()
        .map_err(|_| "Lock context_index non disponibile.".to_string())?;
    if let Some(project_root) = root {
        let idx_path = context_index_file_path(project_root);
        if idx_path.exists() {
            fs::remove_file(&idx_path)
                .map_err(|e| format!("Impossibile rimuovere {}: {}", idx_path.display(), e))?;
        }
    } else if let Ok(mut idx) = global_fallback_index().lock() {
        *idx = ContextDiskIndex::default();
    }
    Ok(())
}

#[tauri::command]
pub fn ctx_search(
    state: State<'_, AppState>,
    query: String,
    scope: Option<String>,
    session_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ContextSearchHit>, String> {
    let root = get_active_project_root(&state).ok();
    search_context_index(
        root.as_deref(),
        &query,
        scope.as_deref().unwrap_or("project"),
        session_id.as_deref(),
        limit.unwrap_or(6),
    )
}

#[tauri::command]
pub fn ctx_stats(state: State<'_, AppState>) -> Result<ContextStats, String> {
    let root = get_active_project_root(&state).ok();
    get_context_stats(root.as_deref())
}

#[tauri::command]
pub fn ctx_clear(state: State<'_, AppState>) -> Result<(), String> {
    let root = get_active_project_root(&state).ok();
    clear_context_index(root.as_deref())
}

#[tauri::command]
pub fn ctx_index_text(
    state: State<'_, AppState>,
    content: String,
    source: String,
    session_id: Option<String>,
    category: Option<String>,
    threshold_bytes: Option<usize>,
) -> Result<CompressedOutput, String> {
    let root = get_active_project_root(&state).ok();
    Ok(compress_and_index_output(
        root.as_deref(),
        &content,
        &source,
        session_id.as_deref().unwrap_or("default"),
        category.as_deref().unwrap_or("tool"),
        threshold_bytes.unwrap_or(DEFAULT_COMPRESSION_THRESHOLD_BYTES),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_project_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "syndai-ctx-test-{}-{}",
            label,
            now_epoch_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn compresses_above_threshold_and_skips_below_threshold() {
        let root = temp_project_dir("threshold");
        let small = "hello small output\nall ok";
        let small_res = compress_and_index_output(
            Some(&root),
            small,
            "npm test",
            "sess-1",
            "terminal",
            DEFAULT_COMPRESSION_THRESHOLD_BYTES,
        );
        assert!(!small_res.compressed);
        assert!(!small_res.indexed);
        assert_eq!(small_res.summary, small);

        let mut large = String::from("=== START TEST RUN ===\n");
        for i in 0..220 {
            if i == 110 {
                large.push_str("error: assertion_failed_token_mismatch at auth_guard.ts:88\n");
            } else {
                large.push_str(&format!(
                    "PASS tests/module_{}.spec.ts - execution log line {}\n",
                    i, i
                ));
            }
        }
        large.push_str("=== END SUMMARY: 1 failed, 219 passed ===\n");

        let large_res = compress_and_index_output(
            Some(&root),
            &large,
            "npm test",
            "sess-1",
            "terminal",
            DEFAULT_COMPRESSION_THRESHOLD_BYTES,
        );
        assert!(large_res.compressed);
        assert!(large_res.indexed);
        assert!(large_res.indexed_chunks >= 3);
        assert!(large_res.shown_bytes < large_res.total_bytes / 2);
        assert!(large_res.summary.contains("START TEST RUN"));
        assert!(large_res.summary.contains("assertion_failed_token_mismatch"));
        assert!(large_res.summary.contains("1 failed, 219 passed"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn indexes_large_output_and_finds_exact_and_fuzzy_matches() {
        let root = temp_project_dir("search");
        let mut doc = String::new();
        for i in 0..800 {
            if i == 420 {
                doc.push_str(
                    "CRITICAL: RateLimitExceededException during checkout settlement pipeline\n",
                );
            } else {
                doc.push_str(&format!(
                    "INFO step {} processing ledger record block ok\n",
                    i
                ));
            }
        }

        let res = compress_and_index_output(
            Some(&root),
            &doc,
            "cargo test",
            "sess-alpha",
            "terminal",
            4096,
        );
        assert!(res.indexed);

        let hits = search_context_index(
            Some(&root),
            "RateLimitExceededException checkout",
            "project",
            None,
            5,
        )
        .expect("search hits");
        assert!(!hits.is_empty());
        assert!(hits[0].snippet.contains("RateLimitExceededException"));

        // Fuzzy typo fallback
        let fuzzy_hits = search_context_index(
            Some(&root),
            "RateLimitExceedd settlment",
            "project",
            None,
            5,
        )
        .expect("fuzzy search hits");
        assert!(!fuzzy_hits.is_empty());

        // Session isolation filter
        let empty_other_session = search_context_index(
            Some(&root),
            "RateLimitExceededException",
            "session",
            Some("sess-other"),
            5,
        )
        .expect("session filtered");
        assert!(empty_other_session.is_empty());

        let stats = get_context_stats(Some(&root)).expect("stats");
        assert_eq!(stats.entry_count, 1);
        assert_eq!(stats.total_indexed_bytes, doc.len());
        assert!(stats.index_disk_bytes > 0);

        clear_context_index(Some(&root)).expect("clear");
        let after = get_context_stats(Some(&root)).expect("stats after clear");
        assert_eq!(after.chunk_count, 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn builds_under_4096_summary_with_error_context_for_50kb_build_failure() {
        let root = temp_project_dir("50kb_build");
        let mut build_log = String::from("> synd-ai@0.1.53 build\n> vite build\n\n");
        for i in 0..950 {
            if i == 450 {
                build_log.push_str("transforming src/components/CheckoutPanel.tsx\n");
                build_log.push_str("line 42 parsing template literal\n");
                build_log.push_str("SyntaxError: Unexpected token '}' in CheckoutPanel.tsx\n");
                build_log.push_str("  at renderOrderRow (src/components/CheckoutPanel.tsx:44:12)\n");
                build_log.push_str("build pipeline halted cleanly\n");
            } else {
                build_log.push_str(&format!(
                    "transforming ({}) node_modules/pkg_{}/dist/index.mjs ok\n",
                    i + 1,
                    i
                ));
            }
        }
        build_log.push_str("ERR! Build aborted with exit code 1.\n");
        assert!(build_log.len() >= 50_000);

        let res = compress_and_index_output(
            Some(&root),
            &build_log,
            "npm run build",
            "sess-build",
            "terminal",
            DEFAULT_COMPRESSION_THRESHOLD_BYTES,
        );
        assert!(res.compressed);
        assert!(res.indexed);
        assert!(res.summary.len() <= 4096);
        assert!(res.summary.contains("vite build"));
        assert!(res.summary.contains("CheckoutPanel.tsx"));
        assert!(res.summary.contains("SyntaxError: Unexpected token"));
        assert!(res.summary.contains("renderOrderRow"));
        assert!(res.summary.contains("ERR! Build aborted"));
        assert!(res.summary.contains("SYND_CTX_SEARCH"));

        let hits = search_context_index(
            Some(&root),
            "renderOrderRow CheckoutPanel",
            "project",
            None,
            5,
        )
        .expect("search 50kb log");
        assert!(!hits.is_empty());
        assert!(hits[0].snippet.contains("SyntaxError"));

        let _ = fs::remove_dir_all(&root);
    }
}

