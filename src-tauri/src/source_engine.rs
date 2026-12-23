use crate::local_parser::{clean_paragraphs, decode_bytes_auto, split_txt_chapters, ParsedChapter};
use crate::models::{
    AggregateSearchResponse, BookSource, ChapterItem, SearchResult, SourceSearchStatus,
    SourceTestResult,
};
use encoding_rs::GB18030;
use futures::future::join_all;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, USER_AGENT};
use reqwest::Client;
use scraper::{ElementRef, Html, Selector};
use serde_json::Value;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use url::Url;

const DEFAULT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(18))
        .connect_timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::limited(6))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {}", e))
}

fn build_headers(headers_json: &str) -> HeaderMap {
    let mut map = HeaderMap::new();
    map.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));

    if !headers_json.trim().is_empty() {
        if let Ok(parsed) = serde_json::from_str::<HashMap<String, String>>(headers_json) {
            for (k, v) in parsed {
                if let (Ok(name), Ok(val)) = (
                    HeaderName::from_bytes(k.as_bytes()),
                    HeaderValue::from_str(&v),
                ) {
                    map.insert(name, val);
                }
            }
        }
    }
    map
}

fn encode_keyword(keyword: &str, charset: &str) -> String {
    let lower = charset.to_lowercase();
    if lower == "gbk" || lower == "gb2312" || lower == "gb18030" {
        let (encoded, _, _) = GB18030.encode(keyword);
        let mut out = String::new();
        for &b in encoded.iter() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{:02X}", b));
            }
        }
        out
    } else {
        urlencoding::encode(keyword).into_owned()
    }
}

fn decode_http_bytes(bytes: &[u8], content_type: &str, charset_hint: &str) -> String {
    let hint = charset_hint.to_lowercase();
    if hint == "gbk" || hint == "gb2312" || hint == "gb18030" {
        let (cow, _, _) = GB18030.decode(bytes);
        return cow.into_owned();
    }
    if hint == "utf-8" || hint == "utf8" {
        return String::from_utf8_lossy(bytes).into_owned();
    }

    let ct_lower = content_type.to_lowercase();
    if ct_lower.contains("gbk") || ct_lower.contains("gb2312") || ct_lower.contains("gb18030") {
        let (cow, _, _) = GB18030.decode(bytes);
        return cow.into_owned();
    }

    // Check HTML meta charset in first 2KB
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]).to_lowercase();
    if head.contains("charset=gbk")
        || head.contains("charset=\"gbk")
        || head.contains("charset=gb2312")
        || head.contains("charset=\"gb2312")
        || head.contains("charset=gb18030")
    {
        let (cow, _, _) = GB18030.decode(bytes);
        return cow.into_owned();
    }

    decode_bytes_auto(bytes)
}

async fn fetch_text(
    client: &Client,
    url: &str,
    method: &str,
    body: Option<&str>,
    headers_json: &str,
    charset: &str,
) -> Result<String, String> {
    let headers = build_headers(headers_json);
    let req = if method.eq_ignore_ascii_case("POST") {
        let mut builder = client.post(url).headers(headers);
        if let Some(b) = body {
            if b.trim_start().starts_with('{') {
                builder = builder
                    .header("Content-Type", "application/json; charset=utf-8")
                    .body(b.to_string());
            } else {
                builder = builder
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .body(b.to_string());
            }
        }
        builder
    } else {
        client.get(url).headers(headers)
    };

    let resp = req
        .send()
        .await
        .map_err(|e| format!("网络请求失败 ({}): {}", url, e))?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP 状态错误 {}", status.as_u16()));
    }

    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取响应体失败: {}", e))?;

    Ok(decode_http_bytes(&bytes, &content_type, charset))
}

fn resolve_url(base: &str, href: &str) -> String {
    let trimmed = href.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    if trimmed.starts_with("//") {
        return format!("https:{}", trimmed);
    }
    if let Ok(base_url) = Url::parse(base) {
        if let Ok(joined) = base_url.join(trimmed) {
            return joined.to_string();
        }
    }
    trimmed.to_string()
}

// =========================================================================
// Public API: Aggregate Search & Test Source
// =========================================================================

pub async fn aggregate_search(
    sources: Vec<BookSource>,
    keyword: String,
) -> AggregateSearchResponse {
    let enabled_sources: Vec<BookSource> = sources.into_iter().filter(|s| s.enabled).collect();
    let client = match build_http_client() {
        Ok(c) => c,
        Err(e) => {
            return AggregateSearchResponse {
                results: vec![],
                statuses: vec![SourceSearchStatus {
                    source_id: "client".to_string(),
                    source_name: "网络客户端".to_string(),
                    count: 0,
                    elapsed_ms: 0,
                    error: Some(e),
                }],
            };
        }
    };

    let tasks = enabled_sources.into_iter().map(|source| {
        let client_clone = client.clone();
        let kw = keyword.clone();
        async move {
            let start = Instant::now();
            let res = search_single_source(&client_clone, &source, &kw).await;
            let elapsed = start.elapsed().as_millis() as u64;
            match res {
                Ok(items) => {
                    let count = items.len();
                    (
                        items,
                        SourceSearchStatus {
                            source_id: source.id,
                            source_name: source.name,
                            count,
                            elapsed_ms: elapsed,
                            error: None,
                        },
                    )
                }
                Err(err) => (
                    vec![],
                    SourceSearchStatus {
                        source_id: source.id,
                        source_name: source.name,
                        count: 0,
                        elapsed_ms: elapsed,
                        error: Some(err),
                    },
                ),
            }
        }
    });

    let all = join_all(tasks).await;
    let mut results = Vec::new();
    let mut statuses = Vec::new();
    for (items, status) in all {
        results.extend(items);
        statuses.push(status);
    }

    AggregateSearchResponse { results, statuses }
}

pub async fn test_single_source(source: &BookSource, keyword: &str) -> SourceTestResult {
    let client = match build_http_client() {
        Ok(c) => c,
        Err(e) => {
            return SourceTestResult {
                ok: false,
                elapsed_ms: 0,
                count: 0,
                sample_results: vec![],
                message: e,
            };
        }
    };

    let start = Instant::now();
    match search_single_source(&client, source, keyword).await {
        Ok(items) => {
            let count = items.len();
            let sample_results: Vec<SearchResult> = items.into_iter().take(6).collect();
            SourceTestResult {
                ok: count > 0,
                elapsed_ms: start.elapsed().as_millis() as u64,
                count,
                sample_results,
                message: if count > 0 {
                    format!("测试成功！共匹配到 {} 本书", count)
                } else {
                    "请求成功但未匹配到任何书籍，请检查关键词或列表选择器".to_string()
                },
            }
        }
        Err(e) => SourceTestResult {
            ok: false,
            elapsed_ms: start.elapsed().as_millis() as u64,
            count: 0,
            sample_results: vec![],
            message: format!("测试失败: {}", e),
        },
    }
}

async fn search_single_source(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    match source.source_type.as_str() {
        "shuqi" => crate::shuqi::search(client, source, keyword).await,
        "wikisource" => search_wikisource(client, source, keyword).await,
        "gutendex" => search_gutendex(client, source, keyword).await,
        "opds" => search_opds(client, source, keyword).await,
        "json_api" => search_json_api(client, source, keyword).await,
        _ => search_html_source(client, source, keyword).await,
    }
}

// =========================================================================
// 1. Chinese Wikisource (MediaWiki Official Public API)
// =========================================================================

async fn search_wikisource(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    let encoded = urlencoding::encode(keyword);
    let url = if source.search_url.contains("{{key}}") {
        source.search_url.replace("{{key}}", &encoded)
    } else {
        format!(
            "https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch={}&srnamespace=0&srlimit=15&format=json",
            encoded
        )
    };

    let body = fetch_text(client, &url, "GET", None, &source.headers_json, "utf-8").await?;
    let json: Value = serde_json::from_str(&body).map_err(|e| format!("解析维基文库响应失败: {}", e))?;

    let arr = json
        .pointer("/query/search")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    // Prefer root work titles (without "/" subpage) first, deduplicating
    let mut results = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for item in arr {
        let raw_title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
        if raw_title.is_empty() {
            continue;
        }
        // Group subpages like "紅樓夢/第001回" to root title "紅樓夢"
        let root_title = raw_title.split('/').next().unwrap_or(raw_title).trim();
        if !seen.insert(root_title.to_string()) {
            continue;
        }

        let snippet_html = item.get("snippet").and_then(|v| v.as_str()).unwrap_or("");
        let snippet = strip_html_quick(snippet_html);
        let page_url = format!(
            "{}/wiki/{}",
            source.base_url.trim_end_matches('/'),
            urlencoding::encode(root_title)
        );

        results.push(SearchResult {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title: root_title.to_string(),
            author: "维基文库收录".to_string(),
            book_url: format!("wikisource://{}", root_title),
            cover_url: String::new(),
            intro: if snippet.is_empty() {
                format!("来源: {}", page_url)
            } else {
                snippet
            },
            latest_chapter: "公版典籍 · 免费在线阅读".to_string(),
        });
    }

    Ok(results)
}

async fn fetch_wikisource_chapters(
    client: &Client,
    source: &BookSource,
    book_url: &str,
) -> Result<Vec<ChapterItem>, String> {
    let title = book_url.strip_prefix("wikisource://").unwrap_or(book_url);
    let prefix = format!("{}/", title);
    let api_base = format!("{}/w/api.php", source.base_url.trim_end_matches('/'));

    // Fetch subpages of this work (e.g. 红楼梦/第一回, 红楼梦/第二回...)
    let list_url = format!(
        "{}?action=query&list=allpages&apprefix={}&apnamespace=0&aplimit=200&format=json",
        api_base,
        urlencoding::encode(&prefix)
    );

    let body = fetch_text(client, &list_url, "GET", None, &source.headers_json, "utf-8").await?;
    let json: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let pages = json
        .pointer("/query/allpages")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut chapters = Vec::new();
    for page in pages {
        if let Some(pt) = page.get("title").and_then(|v| v.as_str()) {
            let short = pt.strip_prefix(&prefix).unwrap_or(pt).trim().to_string();
            chapters.push(ChapterItem {
                vip: false,
                index: chapters.len() as i64,
                title: if short.is_empty() { pt.to_string() } else { short },
                url: format!("wikisource-page://{}", pt),
            });
        }
    }

    // If no subpages, parse the root page itself for internal links or read as single chapter
    if chapters.is_empty() {
        let parse_url = format!(
            "{}?action=parse&page={}&prop=links&format=json",
            api_base,
            urlencoding::encode(title)
        );
        if let Ok(resp) = fetch_text(client, &parse_url, "GET", None, &source.headers_json, "utf-8").await {
            if let Ok(v) = serde_json::from_str::<Value>(&resp) {
                if let Some(links) = v.pointer("/parse/links").and_then(|x| x.as_array()) {
                    for l in links {
                        let ns = l.get("ns").and_then(|x| x.as_i64()).unwrap_or(-1);
                        let exists = l.get("exists").is_some();
                        if ns == 0 && exists {
                            if let Some(link_title) = l.get("*").and_then(|x| x.as_str()) {
                                if link_title.starts_with(&prefix) {
                                    let short = link_title.strip_prefix(&prefix).unwrap_or(link_title);
                                    chapters.push(ChapterItem {
                                        vip: false,
                                        index: chapters.len() as i64,
                                        title: short.to_string(),
                                        url: format!("wikisource-page://{}", link_title),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if chapters.is_empty() {
        chapters.push(ChapterItem {
            vip: false,
            index: 0,
            title: title.to_string(),
            url: format!("wikisource-page://{}", title),
        });
    }

    Ok(chapters)
}

async fn fetch_wikisource_content(
    client: &Client,
    source: &BookSource,
    chapter_url: &str,
) -> Result<String, String> {
    let page_title = chapter_url
        .strip_prefix("wikisource-page://")
        .or_else(|| chapter_url.strip_prefix("wikisource://"))
        .unwrap_or(chapter_url);

    let url = format!(
        "{}/w/api.php?action=parse&page={}&prop=text&disableeditsection=1&format=json",
        source.base_url.trim_end_matches('/'),
        urlencoding::encode(page_title)
    );
    let body = fetch_text(client, &url, "GET", None, &source.headers_json, "utf-8").await?;
    let json: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let html = json
        .pointer("/parse/text/*")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "未能获取维基文库页面正文".to_string())?;

    Ok(extract_wikisource_clean_text(html))
}

fn extract_wikisource_clean_text(html_str: &str) -> String {
    let doc = Html::parse_fragment(html_str);
    let mut lines = Vec::new();
    if let Ok(sel) = Selector::parse("p, dd, li, h2, h3, .poem") {
        for el in doc.select(&sel) {
            // Skip navboxes / headers / metadata tables
            let mut skip = false;
            for ancestor in el.ancestors() {
                if let Some(a_el) = ElementRef::wrap(ancestor) {
                    let cls = a_el.value().attr("class").unwrap_or("");
                    if cls.contains("headertemplate")
                        || cls.contains("navbox")
                        || cls.contains("toc")
                        || cls.contains("sisterproject")
                        || cls.contains("licenseContainer")
                        || cls.contains("mw-editsection")
                    {
                        skip = true;
                        break;
                    }
                }
            }
            if skip {
                continue;
            }
            let text = el.text().collect::<Vec<_>>().join("").trim().to_string();
            if !text.is_empty() && text.chars().count() > 1 {
                lines.push(text);
            }
        }
    }

    if lines.is_empty() {
        let fallback = doc.root_element().text().collect::<Vec<_>>().join("\n");
        return clean_paragraphs(&fallback);
    }
    lines.join("\n\n")
}

// =========================================================================
// 2. Project Gutenberg (Gutendex Official Free API)
// =========================================================================

async fn search_gutendex(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    let encoded = urlencoding::encode(keyword);
    let url = if source.search_url.contains("{{key}}") {
        source.search_url.replace("{{key}}", &encoded)
    } else {
        format!("https://gutendex.com/books?search={}", encoded)
    };

    let body = fetch_text(client, &url, "GET", None, &source.headers_json, "utf-8").await?;
    let json: Value = serde_json::from_str(&body).map_err(|e| format!("解析 Gutendex 响应失败: {}", e))?;

    let arr = json
        .get("results")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    for item in arr.into_iter().take(15) {
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
        if title.is_empty() {
            continue;
        }
        let author = item
            .get("authors")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|a| a.get("name"))
            .and_then(|n| n.as_str())
            .unwrap_or("公版作者")
            .to_string();

        let formats = item.get("formats").and_then(|v| v.as_object());
        let txt_url = formats.and_then(|m| {
            m.get("text/plain; charset=utf-8")
                .or_else(|| m.get("text/plain; charset=us-ascii"))
                .or_else(|| m.get("text/plain"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        });

        let Some(txt_url) = txt_url else {
            continue;
        };

        let cover_url = formats
            .and_then(|m| m.get("image/jpeg"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let subjects = item
            .get("subjects")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str())
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(" · ")
            })
            .unwrap_or_default();

        results.push(SearchResult {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title: title.to_string(),
            author,
            book_url: txt_url,
            cover_url,
            intro: subjects,
            latest_chapter: "全本纯文本 · 自动分章".to_string(),
        });
    }

    Ok(results)
}

pub async fn download_and_split_full_text(
    source: &BookSource,
    book_url: &str,
) -> Result<Vec<ParsedChapter>, String> {
    let client = build_http_client()?;
    let raw = fetch_text(&client, book_url, "GET", None, &source.headers_json, "auto").await?;
    Ok(split_txt_chapters(&raw))
}

// =========================================================================
// 3. OPDS Atom Standard Catalog
// =========================================================================

async fn search_opds(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    let encoded = encode_keyword(keyword, &source.charset);
    let url = source.search_url.replace("{{key}}", &encoded);
    let xml = fetch_text(client, &url, "GET", None, &source.headers_json, &source.charset).await?;
    Ok(parse_opds_entries(&xml, source))
}

fn parse_opds_entries(xml: &str, source: &BookSource) -> Vec<SearchResult> {
    let doc = Html::parse_document(xml);
    let entry_sel = match Selector::parse("entry") {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    let mut results = Vec::new();
    for entry in doc.select(&entry_sel).take(25) {
        let title = extract_first_text(&entry, "title");
        if title.is_empty() {
            continue;
        }
        let author = extract_first_text(&entry, "author name");
        let intro = extract_first_text(&entry, "summary, content");
        let mut book_url = String::new();
        let mut cover_url = String::new();
        if let Ok(link_sel) = Selector::parse("link") {
            for link in entry.select(&link_sel) {
                let rel = link.value().attr("rel").unwrap_or("");
                let href = link.value().attr("href").unwrap_or("");
                let typ = link.value().attr("type").unwrap_or("");
                if rel.contains("image") || rel.contains("thumbnail") {
                    if cover_url.is_empty() {
                        cover_url = resolve_url(&source.base_url, href);
                    }
                } else if typ.contains("text/plain") || rel.contains("acquisition") || book_url.is_empty() {
                    book_url = resolve_url(&source.base_url, href);
                }
            }
        }
        if !book_url.is_empty() {
            results.push(SearchResult {
                source_id: source.id.clone(),
                source_name: source.name.clone(),
                title,
                author: if author.is_empty() { "OPDS 书库".to_string() } else { author },
                book_url,
                cover_url,
                intro,
                latest_chapter: "OPDS 书库".to_string(),
            });
        }
    }
    results
}

fn extract_first_text(el: &ElementRef, selector_str: &str) -> String {
    if let Ok(sel) = Selector::parse(selector_str) {
        if let Some(found) = el.select(&sel).next() {
            return found.text().collect::<Vec<_>>().join("").trim().to_string();
        }
    }
    String::new()
}

// =========================================================================
// 4. Generic Custom HTML Book Source Engine (CSS Selectors + GBK/UTF-8)
// =========================================================================

async fn search_html_source(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    if source.search_url.trim().is_empty() {
        return Err("书源未配置搜索地址 (searchUrl)".to_string());
    }
    let encoded = encode_keyword(keyword, &source.charset);
    let url = source.search_url.replace("{{key}}", &encoded);
    let body_owned = if source.search_method.eq_ignore_ascii_case("POST") {
        Some(source.search_body.replace("{{key}}", &encoded))
    } else {
        None
    };

    let html = fetch_text(
        client,
        &url,
        &source.search_method,
        body_owned.as_deref(),
        &source.headers_json,
        &source.charset,
    )
    .await?;

    parse_html_search_results(&html, &url, source)
}

fn parse_html_search_results(
    html_str: &str,
    page_url: &str,
    source: &BookSource,
) -> Result<Vec<SearchResult>, String> {
    let doc = Html::parse_document(html_str);
    let list_sel = Selector::parse(source.rule_search_list.trim())
        .map_err(|_| format!("无效的搜索列表选择器: {}", source.rule_search_list))?;

    let mut results = Vec::new();
    for item in doc.select(&list_sel).take(30) {
        let title = eval_rule(&item, &source.rule_search_name);
        let raw_book_url = eval_rule(&item, &source.rule_search_url);
        if title.is_empty() || raw_book_url.is_empty() {
            continue;
        }
        let author = eval_rule(&item, &source.rule_search_author);
        let raw_cover = eval_rule(&item, &source.rule_search_cover);
        let intro = eval_rule(&item, &source.rule_search_intro);
        let latest = eval_rule(&item, &source.rule_search_latest);

        let base = if source.base_url.trim().is_empty() {
            page_url
        } else {
            &source.base_url
        };

        results.push(SearchResult {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title,
            author: if author.is_empty() { "未知作者".to_string() } else { author },
            book_url: resolve_url(base, &raw_book_url),
            cover_url: resolve_url(base, &raw_cover),
            intro,
            latest_chapter: latest,
        });
    }

    Ok(results)
}

// =========================================================================
// 5. Generic Custom JSON API Book Source Engine
// =========================================================================

async fn search_json_api(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    let encoded = encode_keyword(keyword, &source.charset);
    let url = source.search_url.replace("{{key}}", &encoded);
    let body_owned = if source.search_method.eq_ignore_ascii_case("POST") {
        Some(source.search_body.replace("{{key}}", &encoded))
    } else {
        None
    };

    let text = fetch_text(
        client,
        &url,
        &source.search_method,
        body_owned.as_deref(),
        &source.headers_json,
        &source.charset,
    )
    .await?;

    let json: Value = serde_json::from_str(&text).map_err(|e| format!("响应不是有效 JSON: {}", e))?;
    let list_val = get_json_path(&json, &source.rule_search_list)
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    for item in list_val.into_iter().take(30) {
        let title = get_json_string(&item, &source.rule_search_name);
        let raw_url = get_json_string(&item, &source.rule_search_url);
        if title.is_empty() || raw_url.is_empty() {
            continue;
        }
        results.push(SearchResult {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title,
            author: get_json_string(&item, &source.rule_search_author),
            book_url: resolve_url(&source.base_url, &raw_url),
            cover_url: resolve_url(&source.base_url, &get_json_string(&item, &source.rule_search_cover)),
            intro: get_json_string(&item, &source.rule_search_intro),
            latest_chapter: get_json_string(&item, &source.rule_search_latest),
        });
    }
    Ok(results)
}

fn get_json_path<'a>(val: &'a Value, path: &str) -> Option<&'a Value> {
    let trimmed = path.trim().trim_start_matches("$.").trim_start_matches('.');
    if trimmed.is_empty() {
        return Some(val);
    }
    let mut cur = val;
    for seg in trimmed.split('.') {
        if let Ok(idx) = seg.parse::<usize>() {
            cur = cur.get(idx)?;
        } else {
            cur = cur.get(seg)?;
        }
    }
    Some(cur)
}

fn get_json_string(val: &Value, path: &str) -> String {
    match get_json_path(val, path) {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

// =========================================================================
// TOC & Chapter Content Fetching
// =========================================================================

pub async fn fetch_online_chapters(
    source: &BookSource,
    book_url: &str,
) -> Result<Vec<ChapterItem>, String> {
    let client = build_http_client()?;
    match source.source_type.as_str() {
        "shuqi" => crate::shuqi::chapters(&client, book_url).await,
        "wikisource" => fetch_wikisource_chapters(&client, source, book_url).await,
        "json_api" => {
            let text = fetch_text(&client, book_url, "GET", None, &source.headers_json, &source.charset).await?;
            let json: Value = serde_json::from_str(&text).map_err(|e| format!("目录 JSON 解析失败: {}", e))?;
            let list = get_json_path(&json, &source.rule_toc_list)
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut chapters = Vec::new();
            for item in list {
                let title = get_json_string(&item, &source.rule_toc_title);
                let link = resolve_url(book_url, &get_json_string(&item, &source.rule_toc_link));
                if !title.is_empty() && !link.is_empty() {
                    chapters.push(ChapterItem {
                        vip: false,
                        index: chapters.len() as i64,
                        title,
                        url: link,
                    });
                }
            }
            Ok(chapters)
        }
        _ => {
            let mut toc_page_url = book_url.to_string();
            let first_html = fetch_text(
                &client,
                &toc_page_url,
                "GET",
                None,
                &source.headers_json,
                &source.charset,
            )
            .await?;

            let html_for_toc = if !source.rule_toc_url.trim().is_empty() {
                if let Some(next_href) = extract_toc_redirect_url(&first_html, &source.rule_toc_url) {
                    let resolved = resolve_url(&toc_page_url, &next_href);
                    if !resolved.is_empty() && resolved != toc_page_url {
                        toc_page_url = resolved;
                        fetch_text(
                            &client,
                            &toc_page_url,
                            "GET",
                            None,
                            &source.headers_json,
                            &source.charset,
                        )
                        .await?
                    } else {
                        first_html
                    }
                } else {
                    first_html
                }
            } else {
                first_html
            };

            parse_html_toc(&html_for_toc, &toc_page_url, source)
        }
    }
}

fn extract_toc_redirect_url(html_str: &str, rule: &str) -> Option<String> {
    let doc = Html::parse_document(html_str);
    let root = doc.root_element();
    let v = eval_rule(&root, rule);
    if v.is_empty() { None } else { Some(v) }
}

fn parse_html_toc(
    html_str: &str,
    page_url: &str,
    source: &BookSource,
) -> Result<Vec<ChapterItem>, String> {
    let doc = Html::parse_document(html_str);
    let list_sel = Selector::parse(source.rule_toc_list.trim())
        .map_err(|_| format!("无效的目录列表选择器: {}", source.rule_toc_list))?;

    let mut chapters = Vec::new();
    for el in doc.select(&list_sel) {
        let title = if source.rule_toc_title.trim().is_empty() {
            el.text().collect::<Vec<_>>().join("").trim().to_string()
        } else {
            eval_rule(&el, &source.rule_toc_title)
        };
        let raw_link = if source.rule_toc_link.trim().is_empty() {
            el.value().attr("href").unwrap_or("").trim().to_string()
        } else {
            eval_rule(&el, &source.rule_toc_link)
        };
        if title.is_empty() || raw_link.is_empty() {
            continue;
        }
        chapters.push(ChapterItem {
            vip: false,
            index: chapters.len() as i64,
            title,
            url: resolve_url(page_url, &raw_link),
        });
    }
    Ok(chapters)
}

pub async fn fetch_online_chapter_content(
    source: &BookSource,
    chapter_url: &str,
) -> Result<String, String> {
    let client = build_http_client()?;
    match source.source_type.as_str() {
        "wikisource" => fetch_wikisource_content(&client, source, chapter_url).await,
        "json_api" => {
            let text = fetch_text(&client, chapter_url, "GET", None, &source.headers_json, &source.charset).await?;
            let json: Value = serde_json::from_str(&text).map_err(|e| format!("正文 JSON 解析失败: {}", e))?;
            let raw = get_json_string(&json, &source.rule_content);
            Ok(apply_content_replacements(&clean_paragraphs(&raw), &source.rule_content_replace))
        }
        _ => {
            let html = fetch_text(
                &client,
                chapter_url,
                "GET",
                None,
                &source.headers_json,
                &source.charset,
            )
            .await?;
            parse_html_content(&html, source)
        }
    }
}

fn parse_html_content(html_str: &str, source: &BookSource) -> Result<String, String> {
    let doc = Html::parse_document(html_str);
    let rule = source.rule_content.trim();
    let selector_part = rule.split('@').next().unwrap_or(rule).trim();
    let sel = Selector::parse(selector_part)
        .map_err(|_| format!("无效的正文选择器: {}", selector_part))?;

    let mut chunks = Vec::new();
    for el in doc.select(&sel) {
        let inner = el.inner_html();
        chunks.push(html_to_clean_text(&inner));
    }

    let combined = chunks.join("\n\n");
    if combined.trim().is_empty() {
        return Err("未能按当前正文选择器提取到文字内容".to_string());
    }

    Ok(apply_content_replacements(&combined, &source.rule_content_replace))
}

fn html_to_clean_text(inner_html: &str) -> String {
    // Strip <script> and <style> blocks
    let script_re = Regex::new(r"(?is)<(script|style)[^>]*>.*?</(script|style)>").unwrap();
    let no_script = script_re.replace_all(inner_html, "");

    // Convert block/line-break tags into newlines
    let br_re = Regex::new(r"(?i)<br\s*/?>|</p>|</div>|</li>|</h[1-6]>").unwrap();
    let with_breaks = br_re.replace_all(&no_script, "\n");

    let doc = Html::parse_fragment(&with_breaks);
    let raw_text = doc.root_element().text().collect::<Vec<_>>().join("");
    let decoded = raw_text
        .replace('\u{00A0}', " ")
        .replace("&nbsp;", " ");

    clean_paragraphs(&decoded)
}

fn apply_content_replacements(content: &str, replace_rules: &str) -> String {
    let mut out = content.to_string();
    for line in replace_rules.lines() {
        let pat = line.trim();
        if pat.is_empty() {
            continue;
        }
        if let Ok(re) = Regex::new(pat) {
            out = re.replace_all(&out, "").to_string();
        }
    }
    clean_paragraphs(&out)
}

fn strip_html_quick(html_str: &str) -> String {
    let doc = Html::parse_fragment(html_str);
    doc.root_element()
        .text()
        .collect::<Vec<_>>()
        .join("")
        .trim()
        .to_string()
}

/// Evaluates rules supporting fallback `||` and `css_selector@attr` (e.g. `img@data-src||img@src`, `h3 a@href`, `@text`).
pub(crate) fn eval_rule(scope: &ElementRef, rule: &str) -> String {
    let trimmed = rule.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    for candidate in trimmed.split("||") {
        let c = candidate.trim();
        if c.is_empty() {
            continue;
        }
        let val = eval_single_rule(scope, c);
        if !val.is_empty() {
            return val;
        }
    }
    String::new()
}

fn eval_single_rule(scope: &ElementRef, rule: &str) -> String {
    let (sel_part, attr_part) = match rule.rsplit_once('@') {
        Some((s, a)) => (s.trim(), a.trim()),
        None => (rule.trim(), "text"),
    };

    let target_el = if sel_part.is_empty() {
        Some(*scope)
    } else {
        Selector::parse(sel_part)
            .ok()
            .and_then(|s| scope.select(&s).next())
    };

    let Some(el) = target_el else {
        return String::new();
    };

    match attr_part {
        "" | "text" => el.text().collect::<Vec<_>>().join("").trim().to_string(),
        "html" => el.inner_html().trim().to_string(),
        attr => el.value().attr(attr).unwrap_or("").trim().to_string(),
    }
}
