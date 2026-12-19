use futures_util::future::join_all;
use reqwest::header::{ACCEPT, CONTENT_TYPE, USER_AGENT};
use reqwest::{redirect, Client, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_EXTERNAL_URLS: usize = 4;
const MAX_DOWNLOAD_BYTES: usize = 512 * 1024;
const MAX_CONTENT_CHARS: usize = 24_000;
const LINK_REQUEST_TIMEOUT_SECS: u64 = 15;
const EXTERNAL_LINK_CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_EXTERNAL_CACHE_ENTRIES: usize = 128;
const LINK_USER_AGENT: &str = "SyndicateAI-LinkReader/1.0 (+https://github.com/willmartAQE/SyndicateAI)";

static EXTERNAL_LINK_CACHE: OnceLock<Mutex<HashMap<String, (ExternalLinkContent, Instant)>>> =
    OnceLock::new();
static SHARED_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn external_link_cache() -> &'static Mutex<HashMap<String, (ExternalLinkContent, Instant)>> {
    EXTERNAL_LINK_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_shared_http_client() -> Result<Client, String> {
    if let Some(client) = SHARED_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = build_external_http_client()?;
    Ok(SHARED_HTTP_CLIENT.get_or_init(|| built).clone())
}

pub(crate) fn get_cached_external_link_at(
    cache: &mut HashMap<String, (ExternalLinkContent, Instant)>,
    key: &str,
    now: Instant,
) -> Option<ExternalLinkContent> {
    cache.retain(|_, (_, inserted_at)| now.saturating_duration_since(*inserted_at) <= EXTERNAL_LINK_CACHE_TTL);
    cache.get(key).map(|(item, _)| item.clone())
}

pub(crate) fn put_cached_external_link_at(
    cache: &mut HashMap<String, (ExternalLinkContent, Instant)>,
    key: &str,
    item: ExternalLinkContent,
    now: Instant,
) {
    if !item.ok {
        return;
    }
    cache.retain(|_, (_, inserted_at)| now.saturating_duration_since(*inserted_at) <= EXTERNAL_LINK_CACHE_TTL);
    if cache.len() >= MAX_EXTERNAL_CACHE_ENTRIES {
        if let Some(oldest_key) = cache
            .iter()
            .min_by_key(|(_, (_, ts))| *ts)
            .map(|(k, _)| k.clone())
        {
            cache.remove(&oldest_key);
        }
    }
    cache.insert(key.to_string(), (item, now));
}

fn get_cached_external_link(key: &str) -> Option<ExternalLinkContent> {
    let mut guard = external_link_cache().lock().ok()?;
    get_cached_external_link_at(&mut guard, key, Instant::now())
}

fn put_cached_external_link(key: &str, item: ExternalLinkContent) {
    if let Ok(mut guard) = external_link_cache().lock() {
        put_cached_external_link_at(&mut guard, key, item, Instant::now());
    }
}

pub(crate) fn format_github_api_error(
    status: reqwest::StatusCode,
    remaining: Option<&str>,
    reset_epoch_s: Option<&str>,
) -> String {
    let is_rate_limit = status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || (status == reqwest::StatusCode::FORBIDDEN && remaining.map(str::trim) == Some("0"));
    if is_rate_limit {
        let reset_hint = reset_epoch_s
            .and_then(|s| s.trim().parse::<u64>().ok())
            .and_then(|reset_ts| {
                let now_s = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                if reset_ts > now_s {
                    let mins = (reset_ts - now_s).div_ceil(60);
                    Some(format!(" (reset tra ~{} min)", mins))
                } else {
                    None
                }
            })
            .unwrap_or_default();
        return format!(
            "GitHub API rate limit non autenticato superato (60 req/ora){}",
            reset_hint
        );
    }
    format!("GitHub API HTTP {}", status)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalLinkContent {
    pub url: String,
    pub resolved_url: String,
    pub kind: String,
    pub title: String,
    pub content: String,
    pub truncated: bool,
    pub ok: bool,
    pub error: Option<String>,
    #[serde(default)]
    pub total_bytes: usize,
    #[serde(default)]
    pub indexed_chunks: usize,
}

fn ok_link(
    url: impl Into<String>,
    resolved_url: impl Into<String>,
    kind: impl Into<String>,
    title: impl Into<String>,
    raw_content: &str,
) -> ExternalLinkContent {
    let clean = raw_content.trim();
    let total_bytes = clean.len();
    let (content, truncated) = truncate_chars(clean, MAX_CONTENT_CHARS);
    ExternalLinkContent {
        url: url.into(),
        resolved_url: resolved_url.into(),
        kind: kind.into(),
        title: title.into(),
        content,
        truncated,
        ok: true,
        error: None,
        total_bytes,
        indexed_chunks: 0,
    }
}

fn apply_context_indexing_to_links(
    root: Option<&std::path::Path>,
    mut items: Vec<ExternalLinkContent>,
) -> Vec<ExternalLinkContent> {
    for item in &mut items {
        if !item.ok || item.content.is_empty() {
            continue;
        }
        let raw_len = item.content.len().max(item.total_bytes);
        item.total_bytes = raw_len;
        if item.content.len() >= crate::context_index::DEFAULT_COMPRESSION_THRESHOLD_BYTES {
            let comp = crate::context_index::compress_and_index_output(
                root,
                &item.content,
                &item.url,
                "external-web",
                &item.kind,
                crate::context_index::DEFAULT_COMPRESSION_THRESHOLD_BYTES,
            );
            item.indexed_chunks = comp.indexed_chunks;
            if comp.compressed && item.content.len() > 8192 {
                item.content = comp.summary;
                item.truncated = true;
            }
        }
    }
    items
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum GitHubTarget {
    Repo { owner: String, repo: String },
    Blob { owner: String, repo: String, tail: String },
    Tree { owner: String, repo: String, ref_and_path: Vec<String> },
    IssueOrPr { owner: String, repo: String, number: String },
    Gist { gist_id: String },
}

fn is_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        // CGNAT 100.64.0.0/10
        || (octets[0] == 100 && (octets[1] & 0b1100_0000) == 64)
}

fn is_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_disallowed_ipv4(v4);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // Unique local fc00::/7
        || (seg0 & 0xfe00) == 0xfc00
        // Link-local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
}

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_disallowed_ipv4(v4),
        IpAddr::V6(v6) => is_disallowed_ipv6(v6),
    }
}

/// Verifica che l'URL sia HTTP/HTTPS pubblico valido (blocca localhost, IP privati e credenziali inline).
pub fn validate_external_url(raw_url: &str) -> Result<Url, String> {
    let trimmed = raw_url.trim();
    let url = Url::parse(trimmed).map_err(|e| format!("URL non valido: {}", e))?;

    match url.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!("Schema URL non supportato ({}).", other));
        }
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err("URL con credenziali incorporate non consentito.".to_string());
    }

    let host = url
        .host_str()
        .map(|h| h.trim().trim_end_matches('.').to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "Host mancante nell'URL.".to_string())?;

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "metadata.google.internal"
    {
        return Err(format!("Host locale/privato non consentito ({}).", host));
    }

    let host_unbracketed = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err(format!("Indirizzo IP privato/locale non consentito ({}).", host));
        }
    }

    Ok(url)
}

fn truncate_chars(text: &str, max_chars: usize) -> (String, bool) {
    if text.chars().count() <= max_chars {
        return (text.to_string(), false);
    }
    let end_byte = text
        .char_indices()
        .nth(max_chars)
        .map(|(idx, _)| idx)
        .unwrap_or(text.len());
    (format!("{}\n... [contenuto troncato]", &text[..end_byte]), true)
}

fn parse_github_target(url: &Url) -> Option<GitHubTarget> {
    let host = url.host_str()?.to_ascii_lowercase();
    let segments: Vec<String> = url
        .path_segments()?
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();

    if host == "gist.github.com" {
        if segments.len() >= 2 {
            return Some(GitHubTarget::Gist {
                gist_id: segments[1].clone(),
            });
        }
        if segments.len() == 1 {
            return Some(GitHubTarget::Gist {
                gist_id: segments[0].clone(),
            });
        }
        return None;
    }

    if host != "github.com" && host != "www.github.com" {
        return None;
    }

    if segments.len() < 2 {
        return None;
    }

    let owner = segments[0].clone();
    // Ignora rotte speciali GitHub non-repo
    const NON_REPO_PREFIXES: &[&str] = &[
        "topics",
        "search",
        "explore",
        "marketplace",
        "sponsors",
        "settings",
        "orgs",
        "features",
        "pricing",
        "about",
        "login",
        "signup",
        "notifications",
    ];
    if NON_REPO_PREFIXES.contains(&owner.to_ascii_lowercase().as_str()) {
        return None;
    }

    let repo = segments[1].trim_end_matches(".git").to_string();
    if repo.is_empty() {
        return None;
    }

    if segments.len() == 2 {
        return Some(GitHubTarget::Repo { owner, repo });
    }

    match segments[2].as_str() {
        "blob" if segments.len() >= 5 => Some(GitHubTarget::Blob {
            owner,
            repo,
            tail: segments[3..].join("/"),
        }),
        "tree" if segments.len() >= 4 => Some(GitHubTarget::Tree {
            owner,
            repo,
            ref_and_path: segments[3..].to_vec(),
        }),
        "issues" | "pull" if segments.len() >= 4 => Some(GitHubTarget::IssueOrPr {
            owner,
            repo,
            number: segments[3].clone(),
        }),
        _ => Some(GitHubTarget::Repo { owner, repo }),
    }
}

async fn read_limited_text(resp: reqwest::Response) -> Result<String, String> {
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();

    while let Some(chunk_res) = futures_util::StreamExt::next(&mut stream).await {
        let chunk = chunk_res.map_err(|e| format!("Errore lettura risposta HTTP: {}", e))?;
        let remaining = MAX_DOWNLOAD_BYTES.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= MAX_DOWNLOAD_BYTES {
            break;
        }
    }

    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn fetch_github_json(client: &Client, api_url: &str) -> Result<serde_json::Value, String> {
    let resp = client
        .get(api_url)
        .header(USER_AGENT, LINK_USER_AGENT)
        .header(ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Richiesta GitHub API fallita: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let remaining = resp
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let reset = resp
            .headers()
            .get("x-ratelimit-reset")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        return Err(format_github_api_error(
            status,
            remaining.as_deref(),
            reset.as_deref(),
        ));
    }

    let text = read_limited_text(resp).await?;
    serde_json::from_str(&text).map_err(|e| format!("JSON GitHub API non valido: {}", e))
}

async fn fetch_raw_text(client: &Client, url: &str) -> Result<String, String> {
    let resp = client
        .get(url)
        .header(USER_AGENT, LINK_USER_AGENT)
        .header(ACCEPT, "text/plain, text/markdown, */*;q=0.5")
        .send()
        .await
        .map_err(|e| format!("Download file fallito: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let text = read_limited_text(resp).await?;
    Ok(text)
}

fn extract_html_gallery_labels(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = line;
    while let Some(b_start) = rest.find("<b>") {
        let after = &rest[b_start + 3..];
        let Some(b_end) = after.find("</b>") else {
            break;
        };
        let label = after[..b_end].trim();
        if !label.is_empty() && label.len() <= 50 && !out.contains(&label.to_string()) {
            out.push(label.to_string());
        }
        rest = &after[b_end + 4..];
    }
    if !out.is_empty() {
        return out;
    }
    for marker in ["alt=\"", "alt='"] {
        let mut search = line;
        while let Some(idx) = search.find(marker) {
            let quote = marker.as_bytes()[marker.len() - 1] as char;
            let after = &search[idx + marker.len()..];
            let Some(end) = after.find(quote) else {
                break;
            };
            let label = after[..end].trim();
            if !label.is_empty()
                && label.len() <= 50
                && !label.eq_ignore_ascii_case("image")
                && !label.eq_ignore_ascii_case("screenshot")
                && !out.contains(&label.to_string())
            {
                out.push(label.to_string());
            }
            search = &after[end + 1..];
        }
    }
    out
}

fn clean_github_readme_markdown(raw: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut in_leading_promo = true;
    let mut skipping_promo_block = false;
    let mut in_html_gallery_table = false;
    let mut gallery_labels: Vec<String> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();

        if lower.starts_with("<table") && !lower.contains("plan") {
            in_html_gallery_table = true;
            gallery_labels.clear();
            continue;
        }
        if in_html_gallery_table {
            for label in extract_html_gallery_labels(trimmed) {
                if !gallery_labels.contains(&label) {
                    gallery_labels.push(label);
                }
            }
            if lower.contains("</table>") {
                in_html_gallery_table = false;
                if !gallery_labels.is_empty() {
                    lines.push(format!(
                        "- **Visual modules / views showcased**: {}",
                        gallery_labels.join(", ")
                    ));
                }
                gallery_labels.clear();
            }
            continue;
        }

        if in_leading_promo {
            if skipping_promo_block {
                if trimmed.starts_with('>') || trimmed.is_empty() {
                    continue;
                }
                skipping_promo_block = false;
            }
            if trimmed.starts_with("> [!") {
                skipping_promo_block = true;
                continue;
            }
            if trimmed.starts_with('#') && !trimmed.starts_with("## 🔒") {
                in_leading_promo = false;
            } else if lower.contains("img.shields.io")
                || lower.contains("hits.sh")
                || lower.contains("trendshift.io")
                || lower.starts_with("[![")
                || lower.starts_with("<a ")
                || lower.starts_with("<img ")
                || lower.starts_with("<div")
                || lower.starts_with("</div")
                || lower.starts_with("<sub")
                || lower.starts_with("| plan |")
                || lower.starts_with("|:--")
                || lower.contains("/enterprise/")
                || lower.contains("/pricing")
            {
                continue;
            }
        }

        if lower.contains("img.shields.io")
            || lower.contains("trendshift.io")
            || lower.contains("hits.sh")
            || lower.starts_with("<div")
            || lower.starts_with("</div")
            || (lower.starts_with("<a ") && lower.contains("<img "))
            || (lower.starts_with("[![") && trimmed.ends_with(')') && !lower.contains("demo"))
        {
            continue;
        }
        if trimmed.is_empty() && lines.last().map(|l| l.is_empty()).unwrap_or(true) {
            continue;
        }
        lines.push(line.to_string());
    }

    lines.join("\n").trim().to_string()
}

fn score_repo_file_for_context(path: &str) -> i32 {
    let lower = path.to_ascii_lowercase();
    let excluded_prefixes = [
        "node_modules/",
        "dist/",
        "build/",
        ".git/",
        "target/",
        "vendor/",
        "coverage/",
    ];
    if excluded_prefixes.iter().any(|p| lower.starts_with(p) || lower.contains(&format!("/{}", p))) {
        return -1;
    }
    if lower.ends_with(".lock")
        || lower.ends_with("-lock.json")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".gif")
        || lower.ends_with(".webp")
        || lower.ends_with(".ico")
        || lower.ends_with(".woff")
        || lower.ends_with(".woff2")
        || lower.ends_with(".ttf")
        || lower.ends_with(".map")
        || lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
    {
        return -1;
    }
    if lower == "readme.md" || lower == "package.json" {
        return 10; // gia' letti separatamente
    }

    let mut score = 0;
    if lower.ends_with(".css") || lower.ends_with(".scss") {
        score += 90;
    } else if lower.ends_with("skill.md") || lower.contains("/skills/") || lower.contains("/commands/") {
        score += 85;
    } else if lower.ends_with(".md") {
        score += 45;
    } else if lower.ends_with(".html")
        || lower.ends_with(".ts")
        || lower.ends_with(".tsx")
        || lower.ends_with(".js")
        || lower.ends_with(".jsx")
        || lower.ends_with(".json")
    {
        score += 55;
    }

    for kw in ["theme", "token", "style", "design", "color", "variable", "palette", "ui", "prompt", "guide", "api", "nasdaq", "stock", "quote"] {
        if lower.contains(kw) {
            score += 35;
        }
    }
    score
}

async fn fetch_github_target(
    client: &Client,
    original_url: &str,
    target: GitHubTarget,
) -> Result<ExternalLinkContent, String> {
    match target {
        GitHubTarget::Blob { owner, repo, tail } => {
            let raw_url = format!("https://raw.githubusercontent.com/{}/{}/{}", owner, repo, tail);
            let raw_text = fetch_raw_text(client, &raw_url).await?;
            Ok(ok_link(
                original_url,
                raw_url,
                "github-file",
                format!("{}/{} — {}", owner, repo, tail),
                &raw_text,
            ))
        }

        GitHubTarget::Gist { gist_id } => {
            let api_url = format!("https://api.github.com/gists/{}", gist_id);
            let json = fetch_github_json(client, &api_url).await?;
            let desc = json
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            let mut parts = Vec::new();
            if !desc.is_empty() {
                parts.push(format!("Description: {}", desc));
            }
            if let Some(files) = json.get("files").and_then(|v| v.as_object()) {
                for (fname, fobj) in files {
                    let body = fobj.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    parts.push(format!("--- File: {} ---\n{}", fname, body));
                }
            }
            Ok(ok_link(
                original_url,
                api_url,
                "github-gist",
                format!("GitHub Gist {}", gist_id),
                &parts.join("\n\n"),
            ))
        }

        GitHubTarget::IssueOrPr {
            owner,
            repo,
            number,
        } => {
            let api_url = format!(
                "https://api.github.com/repos/{}/{}/issues/{}",
                owner, repo, number
            );
            let json = fetch_github_json(client, &api_url).await?;
            let issue_title = json
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Issue / PR");
            let state = json
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let body = json
                .get("body")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let combined = format!("Title: {} [{}]\n\n{}", issue_title, state, body);
            Ok(ok_link(
                original_url,
                api_url,
                "github-issue",
                format!("{}/{} #{}: {}", owner, repo, number, issue_title),
                &combined,
            ))
        }

        GitHubTarget::Tree {
            owner,
            repo,
            ref_and_path,
        } => {
            let branch = ref_and_path
                .first()
                .cloned()
                .unwrap_or_else(|| "HEAD".to_string());
            let sub_path = if ref_and_path.len() > 1 {
                ref_and_path[1..].join("/")
            } else {
                String::new()
            };
            let api_url = if sub_path.is_empty() {
                format!(
                    "https://api.github.com/repos/{}/{}/contents?ref={}",
                    owner, repo, branch
                )
            } else {
                format!(
                    "https://api.github.com/repos/{}/{}/contents/{}?ref={}",
                    owner, repo, sub_path, branch
                )
            };

            let items = fetch_github_json(client, &api_url).await?;
            let mut entries = Vec::new();
            if let Some(arr) = items.as_array() {
                for item in arr.iter().take(60) {
                    let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("file");
                    let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let icon = if kind == "dir" { "[dir]" } else { "[file]" };
                    entries.push(format!("{} {}", icon, path));
                }
            }

            // Se nella directory c'e' un README, proviamo a leggerlo
            let readme_path = if sub_path.is_empty() {
                "README.md".to_string()
            } else {
                format!("{}/README.md", sub_path)
            };
            let raw_readme_url = format!(
                "https://raw.githubusercontent.com/{}/{}/{}/{}",
                owner, repo, branch, readme_path
            );
            let mut sections = vec![format!(
                "Directory `{}` (branch `{}`):\n{}",
                if sub_path.is_empty() { "/" } else { &sub_path },
                branch,
                entries.join("\n")
            )];
            if let Ok(readme) = fetch_raw_text(client, &raw_readme_url).await {
                if !readme.trim().is_empty() {
                    sections.push(format!("--- {} ---\n{}", readme_path, readme.trim()));
                }
            }

            Ok(ok_link(
                original_url,
                api_url,
                "github-tree",
                format!(
                    "{}/{} ({})",
                    owner,
                    repo,
                    if sub_path.is_empty() { &branch } else { &sub_path }
                ),
                &sections.join("\n\n"),
            ))
        }

        GitHubTarget::Repo { owner, repo } => {
            let repo_api = format!("https://api.github.com/repos/{}/{}", owner, repo);
            let contents_api = format!("https://api.github.com/repos/{}/{}/contents", owner, repo);
            let readme_api = format!("https://api.github.com/repos/{}/{}/readme", owner, repo);

            let (meta_res, contents_res, readme_res) = tokio::join!(
                fetch_github_json(client, &repo_api),
                fetch_github_json(client, &contents_api),
                async {
                    let resp = client
                        .get(&readme_api)
                        .header(USER_AGENT, LINK_USER_AGENT)
                        .header(ACCEPT, "application/vnd.github.raw+json")
                        .send()
                        .await
                        .map_err(|e| format!("README fetch failed: {}", e))?;
                    if !resp.status().is_success() {
                        return Err(format!("README HTTP {}", resp.status()));
                    }
                    read_limited_text(resp).await
                }
            );

            let mut sections = Vec::new();
            let mut default_branch = "main".to_string();
            let mut title = format!("{}/{}", owner, repo);

            if let Ok(meta) = meta_res {
                let full_name = meta
                    .get("full_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&title)
                    .to_string();
                let desc = meta
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let lang = meta
                    .get("language")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown");
                let stars = meta
                    .get("stargazers_count")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                if let Some(br) = meta.get("default_branch").and_then(|v| v.as_str()) {
                    if !br.trim().is_empty() {
                        default_branch = br.trim().to_string();
                    }
                }
                title = full_name.clone();
                sections.push(format!(
                    "Repository: {}\nDescription: {}\nPrimary Language: {} | Default Branch: {} | Stars: {}",
                    full_name,
                    if desc.is_empty() { "-" } else { desc },
                    lang,
                    default_branch,
                    stars
                ));
            }

            let mut root_files = Vec::new();
            let mut manifest_names = Vec::new();
            if let Ok(contents) = contents_res {
                if let Some(arr) = contents.as_array() {
                    for item in arr.iter().take(60) {
                        let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("file");
                        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let icon = if kind == "dir" { "[dir]" } else { "[file]" };
                        root_files.push(format!("{} {}", icon, name));
                        if kind == "file"
                            && matches!(
                                name,
                                "package.json"
                                    | "Cargo.toml"
                                    | "pyproject.toml"
                                    | "requirements.txt"
                                    | "composer.json"
                                    | "go.mod"
                            )
                        {
                            manifest_names.push(name.to_string());
                        }
                    }
                }
            }

            // Put cleaned README FIRST after repo header so overview, visual modules, and architecture never get crowded out by 90 file paths.
            match readme_res {
                Ok(readme) if !readme.trim().is_empty() => {
                    let cleaned = clean_github_readme_markdown(&readme);
                    let source = if cleaned.is_empty() { readme.trim() } else { cleaned.as_str() };
                    let (trimmed_readme, _) = truncate_chars(source, 4800);
                    sections.push(format!("--- README ---\n{}", trimmed_readme));
                }
                _ => {
                    let fallback_readme = format!(
                        "https://raw.githubusercontent.com/{}/{}/{}/README.md",
                        owner, repo, default_branch
                    );
                    if let Ok(readme) = fetch_raw_text(client, &fallback_readme).await {
                        if !readme.trim().is_empty() {
                            let cleaned = clean_github_readme_markdown(&readme);
                            let source = if cleaned.is_empty() { readme.trim() } else { cleaned.as_str() };
                            let (trimmed_readme, _) = truncate_chars(source, 4800);
                            sections.push(format!("--- README.md ---\n{}", trimmed_readme));
                        }
                    }
                }
            }

            // Recupera l'albero ricorsivo (max 1 chiamata) per leggere file di stile, temi, skill e sorgenti nelle sottocartelle
            let tree_api = format!(
                "https://api.github.com/repos/{}/{}/git/trees/{}?recursive=1",
                owner, repo, default_branch
            );
            let mut ranked_subfiles: Vec<(i32, String)> = Vec::new();
            if let Ok(tree_json) = fetch_github_json(client, &tree_api).await {
                if let Some(tree_arr) = tree_json.get("tree").and_then(|v| v.as_array()) {
                    let mut tree_preview = Vec::new();
                    for node in tree_arr {
                        let node_type = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        let path = node.get("path").and_then(|v| v.as_str()).unwrap_or("");
                        if path.is_empty() {
                            continue;
                        }
                        if node_type == "blob" {
                            let sc = score_repo_file_for_context(path);
                            if sc >= 0 && tree_preview.len() < 60 {
                                tree_preview.push(path.to_string());
                            }
                            if sc > 15 {
                                ranked_subfiles.push((sc, path.to_string()));
                            }
                        }
                    }
                    if !tree_preview.is_empty() {
                        sections.push(format!("Repository Files (recursive):\n{}", tree_preview.join("\n")));
                    }
                }
            } else if !root_files.is_empty() {
                sections.push(format!("Root Files:\n{}", root_files.join("\n")));
            }

            if let Some(manifest) = manifest_names.first() {
                let raw_manifest = format!(
                    "https://raw.githubusercontent.com/{}/{}/{}/{}",
                    owner, repo, default_branch, manifest
                );
                if let Ok(manifest_text) = fetch_raw_text(client, &raw_manifest).await {
                    let (trimmed_manifest, _) = truncate_chars(manifest_text.trim(), 1600);
                    sections.push(format!("--- {} ---\n{}", manifest, trimmed_manifest));
                }
            }

            ranked_subfiles.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
            let picked_paths: Vec<String> = ranked_subfiles
                .into_iter()
                .map(|(_, p)| p)
                .take(3)
                .collect();
            if !picked_paths.is_empty() {
                let file_fetches = picked_paths.iter().map(|rel| {
                    let raw_url = format!(
                        "https://raw.githubusercontent.com/{}/{}/{}/{}",
                        owner, repo, default_branch, rel
                    );
                    async move { (rel.clone(), fetch_raw_text(client, &raw_url).await) }
                });
                let fetched_files = join_all(file_fetches).await;
                for (rel, res) in fetched_files {
                    if let Ok(body) = res {
                        if !body.trim().is_empty() {
                            let (snippet, _) = truncate_chars(body.trim(), 1600);
                            sections.push(format!("--- {} ---\n{}", rel, snippet));
                        }
                    }
                }
            }

            if sections.is_empty() {
                return Err(format!(
                    "Impossibile leggere il repository GitHub {}/{}.",
                    owner, repo
                ));
            }

            Ok(ok_link(
                original_url,
                repo_api,
                "github-repo",
                title,
                &sections.join("\n\n"),
            ))
        }
    }
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp_idx) = rest.find('&') {
        out.push_str(&rest[..amp_idx]);
        let after_amp = &rest[amp_idx..];
        if let Some(semi_idx) = after_amp[..after_amp.len().min(12)].find(';') {
            let entity = &after_amp[..=semi_idx];
            let replacement = match entity {
                "&amp;" => Some("&".to_string()),
                "&lt;" => Some("<".to_string()),
                "&gt;" => Some(">".to_string()),
                "&quot;" => Some("\"".to_string()),
                "&#39;" | "&apos;" => Some("'".to_string()),
                "&nbsp;" => Some(" ".to_string()),
                _ if entity.starts_with("&#x") || entity.starts_with("&#X") => {
                    let hex = &entity[3..entity.len() - 1];
                    u32::from_str_radix(hex, 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with("&#") => {
                    let dec = &entity[2..entity.len() - 1];
                    dec.parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ => None,
            };
            if let Some(rep) = replacement {
                out.push_str(&rep);
                rest = &after_amp[semi_idx + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &rest[amp_idx + 1..];
    }
    out.push_str(rest);
    out
}

fn strip_tag_blocks_ci(html: &str, tag_name: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{}", tag_name);
    let close_pat = format!("</{}>", tag_name);
    let mut result = String::with_capacity(html.len());
    let mut cursor = 0;

    while cursor < html.len() {
        if let Some(rel_start) = lower[cursor..].find(&open_pat) {
            let start = cursor + rel_start;
            let next_char = lower.as_bytes().get(start + open_pat.len()).copied();
            let valid_tag_boundary = matches!(
                next_char,
                Some(b' ') | Some(b'>') | Some(b'\n') | Some(b'\r') | Some(b'\t')
            );
            if !valid_tag_boundary {
                result.push_str(&html[cursor..start + open_pat.len()]);
                cursor = start + open_pat.len();
                continue;
            }
            result.push_str(&html[cursor..start]);
            if let Some(rel_end) = lower[start..].find(&close_pat) {
                cursor = start + rel_end + close_pat.len();
            } else {
                break;
            }
        } else {
            result.push_str(&html[cursor..]);
            break;
        }
    }

    result
}

fn strip_html_comments(html: &str) -> String {
    let mut result = String::with_capacity(html.len());
    let mut cursor = 0;
    while cursor < html.len() {
        if let Some(rel_start) = html[cursor..].find("<!--") {
            let start = cursor + rel_start;
            result.push_str(&html[cursor..start]);
            if let Some(rel_end) = html[start + 4..].find("-->") {
                cursor = start + 4 + rel_end + 3;
            } else {
                break;
            }
        } else {
            result.push_str(&html[cursor..]);
            break;
        }
    }
    result
}

fn extract_attr_ci(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = format!("{}=", attr_name.to_ascii_lowercase());
    let mut offset = 0;
    while let Some(pos) = lower[offset..].find(&needle) {
        let abs = offset + pos;
        let boundary_ok = abs == 0
            || lower[..abs]
                .chars()
                .next_back()
                .map(|c| c.is_whitespace())
                .unwrap_or(false);
        let value_start = abs + needle.len();
        if boundary_ok && value_start < tag.len() {
            let rest = &tag[value_start..];
            let mut chars = rest.chars();
            if let Some(quote) = chars.next() {
                if quote == '"' || quote == '\'' {
                    if let Some(end_idx) = rest[1..].find(quote) {
                        let val = decode_html_entities(rest[1..1 + end_idx].trim());
                        if !val.is_empty() {
                            return Some(val);
                        }
                    }
                } else {
                    let val: String = rest.split_whitespace().next().unwrap_or("").to_string();
                    let val = decode_html_entities(val.trim_end_matches('/'));
                    if !val.is_empty() {
                        return Some(val);
                    }
                }
            }
        }
        offset = value_start;
    }
    None
}

fn extract_html_meta_summary(html: &str) -> (Option<String>, Vec<String>) {
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;
    let mut og_title: Option<String> = None;
    let mut site_name: Option<String> = None;
    let mut descriptions: Vec<String> = Vec::new();
    let mut keywords: Option<String> = None;

    while let Some(rel) = lower[cursor..].find("<meta") {
        let start = cursor + rel;
        let after = start + 5;
        let boundary_ok = lower[after..]
            .chars()
            .next()
            .map(|c| c.is_whitespace())
            .unwrap_or(false);
        let Some(rel_end) = html[after..].find('>') else {
            break;
        };
        let end = after + rel_end;
        cursor = end + 1;
        if !boundary_ok {
            continue;
        }
        let tag = &html[start..end];
        let key = extract_attr_ci(tag, "name")
            .or_else(|| extract_attr_ci(tag, "property"))
            .map(|s| s.to_ascii_lowercase());
        let Some(key) = key else {
            continue;
        };
        let Some(content) = extract_attr_ci(tag, "content") else {
            continue;
        };
        let clean = content.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            continue;
        }
        match key.as_str() {
            "description" | "og:description" | "twitter:description" => {
                if !descriptions.iter().any(|d| d.eq_ignore_ascii_case(&clean)) {
                    descriptions.push(clean);
                }
            }
            "og:title" | "twitter:title" => {
                if og_title.is_none() {
                    og_title = Some(clean);
                }
            }
            "og:site_name" => {
                if site_name.is_none() {
                    site_name = Some(clean);
                }
            }
            "keywords" => {
                if keywords.is_none() {
                    keywords = Some(clean);
                }
            }
            _ => {}
        }
    }

    let mut lines = Vec::new();
    if let Some(site) = site_name {
        lines.push(format!("Sito: {}", site));
    }
    if let Some(desc) = descriptions.into_iter().next() {
        lines.push(format!("Descrizione (meta): {}", desc));
    }
    if let Some(kw) = keywords {
        lines.push(format!("Keywords: {}", kw));
    }
    (og_title, lines)
}

fn extract_tag_inner_ci<'a>(html: &'a str, tag_name: &str) -> Option<&'a str> {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{}", tag_name.to_ascii_lowercase());
    let close_pat = format!("</{}>", tag_name.to_ascii_lowercase());

    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(&open_pat) {
        let start = search_from + rel;
        let after_name = start + open_pat.len();
        let next_ch = lower[after_name..].chars().next();
        let boundary_ok = matches!(next_ch, Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r'));
        if !boundary_ok {
            search_from = after_name;
            continue;
        }
        let Some(rel_gt) = html[after_name..].find('>') else {
            return None;
        };
        let content_start = after_name + rel_gt + 1;
        let mut depth = 1usize;
        let mut cursor = content_start;
        while cursor < html.len() {
            let next_open = lower[cursor..].find(&open_pat).map(|p| cursor + p);
            let next_close = lower[cursor..].find(&close_pat).map(|p| cursor + p);
            match (next_open, next_close) {
                (_, None) => return Some(&html[content_start..]),
                (Some(op), Some(cl)) if op < cl => {
                    let after_op = op + open_pat.len();
                    let ok = matches!(
                        lower[after_op..].chars().next(),
                        Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r')
                    );
                    if ok {
                        depth += 1;
                    }
                    cursor = after_op;
                }
                (_, Some(cl)) => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return Some(&html[content_start..cl]);
                    }
                    cursor = cl + close_pat.len();
                }
            }
        }
        return Some(&html[content_start..]);
    }
    None
}

fn is_navigable_markdown_href(href: &str) -> bool {
    let h = href.trim();
    if h.is_empty() || h.starts_with('#') || h.len() > 240 {
        return false;
    }
    let low = h.to_ascii_lowercase();
    if low.starts_with("javascript:") || low.starts_with("mailto:") || low.starts_with("tel:") || low.starts_with("data:") {
        return false;
    }
    low.starts_with("http://")
        || low.starts_with("https://")
        || h.starts_with('/')
        || h.starts_with("./")
}

fn render_html_fragment_to_markdown(html_fragment: &str) -> Vec<String> {
    let mut text = String::with_capacity(html_fragment.len() / 2);
    let mut in_tag = false;
    let mut tag_buf = String::new();
    let mut in_pre = false;
    let mut active_link: Option<(usize, String)> = None;

    for ch in html_fragment.chars() {
        if ch == '<' {
            in_tag = true;
            tag_buf.clear();
            continue;
        }
        if ch == '>' && in_tag {
            in_tag = false;
            let raw_tag = tag_buf.trim();
            let is_closing = raw_tag.starts_with('/');
            let tag_lower = raw_tag
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();

            if is_closing {
                match tag_lower.as_str() {
                    "a" => {
                        if let Some((start_idx, href)) = active_link.take() {
                            if start_idx <= text.len() && text.is_char_boundary(start_idx) {
                                let label_raw = text[start_idx..].to_string();
                                let label = decode_html_entities(&label_raw)
                                    .split_whitespace()
                                    .collect::<Vec<_>>()
                                    .join(" ");
                                if !label.is_empty()
                                    && label.chars().count() >= 2
                                    && label.chars().count() <= 100
                                    && label != href
                                {
                                    text.truncate(start_idx);
                                    text.push_str(&format!("[{}]({})", label, href));
                                }
                            }
                        }
                    }
                    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "p" | "div" | "section"
                    | "article" | "tr" | "blockquote" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                    }
                    "pre" => {
                        in_pre = false;
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("```\n");
                    }
                    "code" if !in_pre => {
                        text.push('`');
                    }
                    _ => {}
                }
            } else {
                match tag_lower.as_str() {
                    "a" => {
                        if let Some(href) = extract_attr_ci(raw_tag, "href") {
                            if is_navigable_markdown_href(&href) {
                                active_link = Some((text.len(), href));
                            }
                        }
                    }
                    "h1" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("# ");
                    }
                    "h2" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("## ");
                    }
                    "h3" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("### ");
                    }
                    "h4" | "h5" | "h6" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("#### ");
                    }
                    "li" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("- ");
                    }
                    "pre" => {
                        in_pre = true;
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        text.push_str("```\n");
                    }
                    "code" if !in_pre => {
                        text.push('`');
                    }
                    "p" | "div" | "section" | "article" | "br" | "tr" | "blockquote" => {
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                    }
                    "td" | "th" => {
                        if !text.ends_with(' ') {
                            text.push(' ');
                        }
                    }
                    _ => {}
                }
            }
            continue;
        }
        if in_tag {
            if tag_buf.len() < 512 {
                tag_buf.push(ch);
            }
        } else {
            text.push(ch);
        }
    }

    let decoded = decode_html_entities(&text);
    let mut seen_short: HashMap<String, usize> = HashMap::new();
    let mut lines = Vec::new();
    let mut in_code_fence = false;

    for raw_line in decoded.lines() {
        let clean = raw_line.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            continue;
        }
        if clean.starts_with("```") {
            in_code_fence = !in_code_fence;
            lines.push(clean);
            continue;
        }
        if lines.last() == Some(&clean) {
            continue;
        }
        if !in_code_fence && clean.len() < 36 && !clean.starts_with('#') && !clean.starts_with("- ") {
            let count = seen_short.entry(clean.clone()).or_insert(0);
            *count += 1;
            if *count > 2 {
                continue;
            }
        }
        lines.push(clean);
    }
    lines
}

/// Estrae titolo e testo leggibile in Markdown compatto rimuovendo chrome (nav/header/footer/form/script),
/// isolando `<main>`/`<article>` quando presenti e conservando link navigabili `[label](href)`.
pub fn extract_readable_html(html: &str) -> (String, String) {
    let without_comments = strip_html_comments(html);
    let (meta_title, meta_lines) = extract_html_meta_summary(&without_comments);
    let mut cleaned = strip_tag_blocks_ci(&without_comments, "script");
    for tag in ["style", "noscript", "svg"] {
        cleaned = strip_tag_blocks_ci(&cleaned, tag);
    }

    let lower = cleaned.to_ascii_lowercase();
    let title = if let (Some(t_open), Some(t_close)) = (lower.find("<title"), lower.find("</title>")) {
        if let Some(gt) = cleaned[t_open..].find('>') {
            let start = t_open + gt + 1;
            if start <= t_close {
                decode_html_entities(cleaned[start..t_close].trim())
            } else {
                String::new()
            }
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    let effective_title = if !title.trim().is_empty() {
        title
    } else {
        meta_title.unwrap_or_default()
    };

    // Rimuove blocchi rumorosi dopo aver estratto <title> e <meta>
    for tag in ["nav", "footer", "aside", "form", "dialog", "iframe"] {
        cleaned = strip_tag_blocks_ci(&cleaned, tag);
    }

    // Priorità al contenuto principale (<main> poi <article>); se assente o troppo scarno, usa body pulito senza <header>
    let main_lines = extract_tag_inner_ci(&cleaned, "main")
        .or_else(|| extract_tag_inner_ci(&cleaned, "article"))
        .map(render_html_fragment_to_markdown)
        .filter(|lines| lines.iter().map(|l| l.len()).sum::<usize>() >= 80);

    let normalized_lines = match main_lines {
        Some(lines) => lines,
        None => {
            let without_header = strip_tag_blocks_ci(&cleaned, "header");
            render_html_fragment_to_markdown(&without_header)
        }
    };

    let mut final_lines: Vec<String> = Vec::new();
    let body_char_count: usize = normalized_lines.iter().map(|l| l.len()).sum();
    let looks_like_spa_shell = body_char_count < 80
        && (without_comments.contains("id=\"root\"")
            || without_comments.contains("id='root'")
            || without_comments.contains("id=\"app\"")
            || without_comments.contains("id='app'")
            || without_comments.contains("__NEXT_DATA__")
            || without_comments.to_ascii_lowercase().contains("type=\"module\""));

    if !meta_lines.is_empty() {
        final_lines.extend(meta_lines);
    }
    final_lines.extend(normalized_lines);
    if looks_like_spa_shell {
        final_lines.push(
            "[Nota: pagina Client-Side SPA rilevata (contenuto body generato via JavaScript nel browser; qui sopra sono presenti solo metadati/testo statico HTML).]"
                .to_string(),
        );
    }

    (
        effective_title.split_whitespace().collect::<Vec<_>>().join(" "),
        final_lines.join("\n"),
    )
}

async fn fetch_generic_url(client: &Client, url: &Url) -> Result<ExternalLinkContent, String> {
    let url_str = url.as_str().to_string();
    let resp = client
        .get(url.clone())
        .header(USER_AGENT, LINK_USER_AGENT)
        .header(
            ACCEPT,
            "text/markdown, text/plain, application/json, text/html;q=0.9, */*;q=0.2",
        )
        .send()
        .await
        .map_err(|e| format!("Richiesta HTTP fallita: {}", e))?;

    let final_url = resp.url().to_string();
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let is_binary = content_type.starts_with("image/")
        || content_type.starts_with("video/")
        || content_type.starts_with("audio/")
        || content_type.contains("application/pdf")
        || content_type.contains("application/zip")
        || content_type.contains("application/octet-stream");
    if is_binary {
        return Err(format!("Contenuto binario non testuale ({}).", content_type));
    }

    let body = read_limited_text(resp).await?;

    if content_type.contains("application/json") || content_type.contains("+json") {
        let formatted = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| serde_json::to_string_pretty(&v).ok())
            .unwrap_or(body);
        return Ok(ok_link(
            url_str,
            final_url,
            "json",
            url.host_str().unwrap_or("JSON API"),
            &formatted,
        ));
    }

    let looks_like_html = content_type.contains("text/html")
        || content_type.contains("application/xhtml")
        || body.trim_start().starts_with("<!DOCTYPE")
        || body.trim_start().to_ascii_lowercase().starts_with("<html");

    if looks_like_html {
        let (title, extracted) = extract_readable_html(&body);
        let page_title = if title.is_empty() {
            url.host_str().unwrap_or("Webpage").to_string()
        } else {
            title
        };
        return Ok(ok_link(url_str, final_url, "webpage", page_title, &extracted));
    }

    let kind = if url.path().to_ascii_lowercase().ends_with(".md")
        || content_type.contains("text/markdown")
    {
        "markdown"
    } else {
        "text"
    };
    let doc_title = url
        .path_segments()
        .and_then(|s| s.last())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| url.host_str().unwrap_or("Document"))
        .to_string();
    Ok(ok_link(url_str, final_url, kind, doc_title, &body))
}

async fn fetch_single_external_link(client: &Client, raw_url: &str) -> ExternalLinkContent {
    let parsed_url = match validate_external_url(raw_url) {
        Ok(u) => u,
        Err(err) => {
            return ExternalLinkContent {
                url: raw_url.to_string(),
                resolved_url: raw_url.to_string(),
                kind: "invalid".to_string(),
                title: raw_url.to_string(),
                content: String::new(),
                truncated: false,
                ok: false,
                error: Some(err),
                total_bytes: 0,
                indexed_chunks: 0,
            };
        }
    };

    let cache_key = parsed_url.as_str().to_string();
    if let Some(mut cached) = get_cached_external_link(&cache_key) {
        cached.url = raw_url.to_string();
        return cached;
    }

    let result = if let Some(gh_target) = parse_github_target(&parsed_url) {
        match fetch_github_target(client, raw_url, gh_target).await {
            Ok(ok_res) => Ok(ok_res),
            // Fallback alla lettura HTML/testo generica se la GitHub API rate-limita o non risponde,
            // ma preserva l'errore GitHub rate limit se il fallback fallisce.
            Err(gh_err) => match fetch_generic_url(client, &parsed_url).await {
                Ok(fallback_res) => Ok(fallback_res),
                Err(fallback_err) => {
                    if gh_err.contains("rate limit") {
                        Err(gh_err)
                    } else {
                        Err(fallback_err)
                    }
                }
            },
        }
    } else {
        fetch_generic_url(client, &parsed_url).await
    };

    match result {
        Ok(res) => {
            put_cached_external_link(&cache_key, res.clone());
            res
        }
        Err(err) => ExternalLinkContent {
            url: raw_url.to_string(),
            resolved_url: raw_url.to_string(),
            kind: "error".to_string(),
            title: raw_url.to_string(),
            content: String::new(),
            truncated: false,
            ok: false,
            error: Some(err),
            total_bytes: 0,
            indexed_chunks: 0,
        },
    }
}

/// Legge in parallelo fino a 4 link esterni (GitHub repo/blob/tree/gist/issue, JSON, Markdown o HTML),
/// indicizzando automaticamente nel Context Index i contenuti lunghi (>= 6 KB).
///
/// `root` è la radice del progetto attivo (opzionale): serve solo per l'indicizzazione
/// nel Context Index; se assente i link vengono restituiti senza indicizzazione.
pub async fn fetch_external_links(
    root: Option<&std::path::Path>,
    urls: Vec<String>,
) -> Result<Vec<ExternalLinkContent>, String> {
    let mut unique_urls = Vec::new();
    for raw in urls {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && !unique_urls.contains(&trimmed) {
            unique_urls.push(trimmed);
            if unique_urls.len() >= MAX_EXTERNAL_URLS {
                break;
            }
        }
    }

    if unique_urls.is_empty() {
        return Ok(Vec::new());
    }

    let client = get_shared_http_client()?;
    let futures = unique_urls
        .iter()
        .map(|u| fetch_single_external_link(&client, u));
    let items = join_all(futures).await;
    Ok(apply_context_indexing_to_links(root, items))
}

pub fn extract_search_result_urls_from_ddg_html(html: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut cursor = 0;
    while cursor < html.len() && urls.len() < 4 {
        let Some(rel_href) = html[cursor..].find("href=\"") else {
            break;
        };
        let val_start = cursor + rel_href + 6;
        let Some(rel_end) = html[val_start..].find('"') else {
            break;
        };
        let raw_href = &html[val_start..val_start + rel_end];
        cursor = val_start + rel_end + 1;

        let decoded_href = decode_html_entities(raw_href);
        let candidate = if let Some(idx) = decoded_href.find("uddg=") {
            let enc = decoded_href[idx + 5..]
                .split('&')
                .next()
                .unwrap_or("");
            percent_decode_str(enc)
        } else {
            decoded_href
        };

        let lower = candidate.to_ascii_lowercase();
        if (!lower.starts_with("https://") && !lower.starts_with("http://"))
            || lower.contains("duckduckgo.com")
        {
            continue;
        }
        if validate_external_url(&candidate).is_ok() && !urls.contains(&candidate) {
            urls.push(candidate);
        }
    }
    urls
}

fn percent_decode_str(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn build_external_http_client() -> Result<Client, String> {
    let policy = redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("Troppi redirect HTTP");
        }
        if let Err(err) = validate_external_url(attempt.url().as_str()) {
            return attempt.error(err);
        }
        attempt.follow()
    });

    Client::builder()
        .timeout(Duration::from_secs(LINK_REQUEST_TIMEOUT_SECS))
        .redirect(policy)
        .build()
        .map_err(|e| format!("Inizializzazione client HTTP link esterni fallita: {}", e))
}

/// Cerca documentazione API, librerie o repository GitHub pubblici e legge automaticamente i contenuti migliori.
pub async fn search_external_context(
    root: Option<&std::path::Path>,
    queries: Vec<String>,
    include_github: Option<bool>,
) -> Result<Vec<ExternalLinkContent>, String> {
    let clean_queries: Vec<String> = queries
        .into_iter()
        .map(|q| q.trim().to_string())
        .filter(|q| !q.is_empty())
        .take(3)
        .collect();
    if clean_queries.is_empty() {
        return Ok(Vec::new());
    }

    let client = get_shared_http_client()?;
    let search_github = include_github.unwrap_or(true);
    let mut target_urls: Vec<String> = Vec::new();

    for query in &clean_queries {
        if search_github {
            let mut gh_url = Url::parse("https://api.github.com/search/repositories")
                .map_err(|e| e.to_string())?;
            gh_url
                .query_pairs_mut()
                .append_pair("q", query)
                .append_pair("sort", "stars")
                .append_pair("order", "desc")
                .append_pair("per_page", "2");
            if let Ok(gh_json) = fetch_github_json(&client, gh_url.as_str()).await {
                if let Some(items) = gh_json.get("items").and_then(|v| v.as_array()) {
                    if let Some(top_html_url) = items
                        .first()
                        .and_then(|item| item.get("html_url"))
                        .and_then(|v| v.as_str())
                    {
                        let s = top_html_url.to_string();
                        if !target_urls.contains(&s) {
                            target_urls.push(s);
                        }
                    }
                }
            }
        }

        let mut ddg_url =
            Url::parse("https://html.duckduckgo.com/html/").map_err(|e| e.to_string())?;
        ddg_url.query_pairs_mut().append_pair("q", query);
        if let Ok(ddg_html) = fetch_raw_text(&client, ddg_url.as_str()).await {
            for found_url in extract_search_result_urls_from_ddg_html(&ddg_html)
                .into_iter()
                .take(2)
            {
                if !target_urls.contains(&found_url) {
                    target_urls.push(found_url);
                }
                if target_urls.len() >= MAX_EXTERNAL_URLS {
                    break;
                }
            }
        }
        if target_urls.len() >= MAX_EXTERNAL_URLS {
            break;
        }
    }

    if target_urls.is_empty() {
        return Ok(Vec::new());
    }

    let futures = target_urls
        .iter()
        .take(MAX_EXTERNAL_URLS)
        .map(|u| fetch_single_external_link(&client, u));
    let items = join_all(futures).await;
    Ok(apply_context_indexing_to_links(root, items))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_local_urls_for_ssrf_safety() {
        assert!(validate_external_url("http://127.0.0.1:8080/test").is_err());
        assert!(validate_external_url("http://localhost:3000").is_err());
        assert!(validate_external_url("http://192.168.1.10/admin").is_err());
        assert!(validate_external_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("https://user:pass@github.com/a/b").is_err());
        assert!(validate_external_url("https://github.com/willmartAQE/SyndicateAI").is_ok());
    }

    #[test]
    fn parses_github_repo_blob_and_tree_urls() {
        let repo = validate_external_url("https://github.com/vercel/next.js").unwrap();
        assert_eq!(
            parse_github_target(&repo),
            Some(GitHubTarget::Repo {
                owner: "vercel".into(),
                repo: "next.js".into(),
            })
        );

        let blob = validate_external_url(
            "https://github.com/vercel/next.js/blob/canary/packages/next/package.json",
        )
        .unwrap();
        assert_eq!(
            parse_github_target(&blob),
            Some(GitHubTarget::Blob {
                owner: "vercel".into(),
                repo: "next.js".into(),
                tail: "canary/packages/next/package.json".into(),
            })
        );

        let tree =
            validate_external_url("https://github.com/vercel/next.js/tree/canary/examples")
                .unwrap();
        assert_eq!(
            parse_github_target(&tree),
            Some(GitHubTarget::Tree {
                owner: "vercel".into(),
                repo: "next.js".into(),
                ref_and_path: vec!["canary".into(), "examples".into()],
            })
        );
    }

    #[test]
    fn extracts_clean_text_from_html_stripping_scripts_and_styles() {
        let html = r#"
        <html>
          <head>
            <title>Nasdaq &amp; Docs</title>
            <style>.hidden { display: none; }</style>
            <script>console.log("secret_js");</script>
          </head>
          <body>
            <nav><a href="/">Menu</a></nav>
            <h1>Top 10 Stocks</h1>
            <p>Use <code>GET /api/nasdaq</code> &mdash; fast JSON.</p>
          </body>
        </html>
        "#;
        let (title, body) = extract_readable_html(html);
        assert_eq!(title, "Nasdaq & Docs");
        assert!(body.contains("Top 10 Stocks"));
        assert!(body.contains("GET /api/nasdaq"));
        assert!(!body.contains("secret_js"));
        assert!(!body.contains("display: none"));
        assert!(!body.contains("Menu"));
    }

    #[test]
    fn prioritizes_theme_css_and_skills_inside_github_repos() {
        assert!(
            score_repo_file_for_context("styles/theme-tokens.css")
                > score_repo_file_for_context("docs/changelog.md")
        );
        assert!(
            score_repo_file_for_context("skills/impeccable/SKILL.md")
                > score_repo_file_for_context("assets/preview.png")
        );
        assert_eq!(score_repo_file_for_context("node_modules/pkg/theme.css"), -1);
    }

    #[test]
    fn extracts_duckduckgo_redirect_urls_safely() {
        let ddg = r#"
          <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftwelvedata.com%2Fdocs&rut=abc">TwelveData</a>
          <a class="result__a" href="//duckduckgo.com/l/?uddg=http%3A%2F%2F127.0.0.1%3A8080%2Fsecret">Blocked</a>
        "#;
        let urls = extract_search_result_urls_from_ddg_html(ddg);
        assert_eq!(urls, vec!["https://twelvedata.com/docs".to_string()]);
    }

    #[test]
    fn caches_successful_links_with_5_minute_ttl() {
        let mut cache: HashMap<String, (ExternalLinkContent, Instant)> = HashMap::new();
        let t0 = Instant::now();
        let ok_item = ExternalLinkContent {
            url: "https://example.com/docs".into(),
            resolved_url: "https://example.com/docs".into(),
            kind: "html".into(),
            title: "Docs".into(),
            content: "Hello".into(),
            truncated: false,
            ok: true,
            error: None,
            total_bytes: 5,
            indexed_chunks: 0,
        };
        let err_item = ExternalLinkContent {
            ok: false,
            error: Some("timeout".into()),
            ..ok_item.clone()
        };

        put_cached_external_link_at(&mut cache, "https://example.com/err", err_item, t0);
        assert!(get_cached_external_link_at(&mut cache, "https://example.com/err", t0).is_none());

        put_cached_external_link_at(&mut cache, "https://example.com/docs", ok_item, t0);
        assert!(get_cached_external_link_at(
            &mut cache,
            "https://example.com/docs",
            t0 + Duration::from_secs(60)
        )
        .is_some());
        assert!(get_cached_external_link_at(
            &mut cache,
            "https://example.com/docs",
            t0 + Duration::from_secs(301)
        )
        .is_none());
    }

    #[test]
    fn formats_github_rate_limit_errors_with_reset_info() {
        let rl_403 = format_github_api_error(reqwest::StatusCode::FORBIDDEN, Some("0"), Some("1700000000"));
        assert!(rl_403.to_ascii_lowercase().contains("rate limit"));
        assert!(rl_403.contains("60 req/ora"));

        let rl_429 = format_github_api_error(reqwest::StatusCode::TOO_MANY_REQUESTS, None, None);
        assert!(rl_429.to_ascii_lowercase().contains("rate limit"));

        let not_found = format_github_api_error(reqwest::StatusCode::NOT_FOUND, Some("59"), None);
        assert_eq!(not_found, "GitHub API HTTP 404 Not Found");
    }

    #[test]
    fn extracts_clean_markdown_headings_lists_and_code() {
        let html = r#"
        <html>
          <head><title>API Guide</title></head>
          <body>
            <aside>Sidebar promo</aside>
            <h1>Getting Started</h1>
            <ul><li>First item</li><li>Second item</li></ul>
            <p>Call <code>fetch_url()</code> now.</p>
            <pre><code>let x = 1;</code></pre>
          </body>
        </html>
        "#;
        let (_title, md) = extract_readable_html(html);
        assert!(md.contains("# Getting Started"));
        assert!(md.contains("- First item"));
        assert!(md.contains("- Second item"));
        assert!(md.contains("`fetch_url()`"));
        assert!(md.contains("```"));
        assert!(!md.contains("Sidebar promo"));
    }

    #[test]
    fn extracts_meta_description_and_flags_empty_spa_shell() {
        let html = r#"
        <!DOCTYPE html>
        <html lang="it">
          <head>
            <title>Take'N'go - Ordini Online per Ristoranti</title>
            <meta name="description" content="Take'N'go - La piattaforma SaaS per ricevere ordini online dal tuo ristorante da asporto." />
            <meta property="og:site_name" content="Take'N'Go" />
            <script type="module" src="/assets/index.js"></script>
          </head>
          <body>
            <div id="root"></div>
          </body>
        </html>
        "#;
        let (title, content) = extract_readable_html(html);
        assert_eq!(title, "Take'N'go - Ordini Online per Ristoranti");
        assert!(content.contains("Sito: Take'N'Go"));
        assert!(content.contains("piattaforma SaaS per ricevere ordini online dal tuo ristorante"));
        assert!(content.contains("Client-Side SPA"));
    }

    #[test]
    fn extracts_main_article_links_and_strips_header_form_chrome() {
        let html = r##"
        <html>
          <head><title>SDK Reference</title></head>
          <body>
            <header><a href="/pricing">Pricing Banner</a><form><input placeholder="Search docs" /></form></header>
            <dialog>Accept all cookies</dialog>
            <main>
              <h1>Authentication</h1>
              <p>Pass your bearer token and inspect the <a href="/docs/tokens">Token Guide</a> or <a href="https://example.org/oauth">OAuth Spec</a> for full details.</p>
              <a href="#top">Back to top</a>
            </main>
            <footer>Copyright Acme 2026</footer>
          </body>
        </html>
        "##;
        let (title, md) = extract_readable_html(html);
        assert_eq!(title, "SDK Reference");
        assert!(md.contains("# Authentication"));
        assert!(md.contains("[Token Guide](/docs/tokens)"));
        assert!(md.contains("[OAuth Spec](https://example.org/oauth)"));
        assert!(!md.contains("Pricing Banner"));
        assert!(!md.contains("Accept all cookies"));
        assert!(!md.contains("Copyright Acme"));
        assert!(!md.contains("#top"));
    }

    #[test]
    fn strips_leading_pricing_banners_and_badges_from_github_readme() {
        let noisy = r#"
> [!IMPORTANT]
> ## 🔒 Fincept Enterprise
> | Plan | Price |
> | **Exclusive** | **$15/mo** |

> [!TIP]
> ## Quantcept
> | Free | $0 |

[![Stars](https://img.shields.io/github/stars/foo/bar)](https://github.com/foo/bar)

# Fincept Terminal
<div align="center">
<a href="https://x.com/fincept"><img src="https://img.shields.io/badge/X-000"></a>
</div>
<table>
  <tr>
    <td><a href="https://raw.githubusercontent.com/x/y/Portfolio.png"><img src="https://raw.githubusercontent.com/x/y/Portfolio.png" alt="Portfolio"/></a><br/><sub><b>Portfolio</b></sub></td>
    <td><a href="https://raw.githubusercontent.com/x/y/Screener.png"><img src="https://raw.githubusercontent.com/x/y/Screener.png" alt="Equity Screener"/></a><br/><sub><b>Equity Screener</b></sub></td>
  </tr>
</table>
Open-source financial terminal with Equity Research, Watchlists, and Live Yahoo Finance charts.
"#;
        let cleaned = clean_github_readme_markdown(noisy);
        assert!(!cleaned.contains("$15/mo"));
        assert!(!cleaned.contains("Quantcept"));
        assert!(!cleaned.contains("shields.io"));
        assert!(!cleaned.contains("<table"));
        assert!(!cleaned.contains("<td>"));
        assert!(cleaned.contains("# Fincept Terminal"));
        assert!(cleaned.contains("Visual modules / views showcased**: Portfolio, Equity Screener"));
        assert!(cleaned.contains("Live Yahoo Finance charts"));
    }
}

