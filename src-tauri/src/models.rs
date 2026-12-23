use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSource {
    pub id: String,
    pub name: String,
    /// "shuqi" | "wikisource" | "gutendex" | "opds" | "html" | "json_api"
    pub source_type: String,
    pub base_url: String,
    pub enabled: bool,
    pub group_name: String,
    /// "auto" | "utf-8" | "gbk"
    pub charset: String,
    /// Search URL template, e.g. "https://example.com/search?q={{key}}"
    pub search_url: String,
    /// "GET" | "POST"
    pub search_method: String,
    /// Optional POST body template with {{key}}
    pub search_body: String,
    /// CSS selector or JSON dot-path for search result list
    pub rule_search_list: String,
    pub rule_search_name: String,
    pub rule_search_author: String,
    pub rule_search_url: String,
    pub rule_search_cover: String,
    pub rule_search_intro: String,
    pub rule_search_latest: String,
    /// Optional TOC URL selector on book detail page
    pub rule_toc_url: String,
    pub rule_toc_list: String,
    pub rule_toc_title: String,
    pub rule_toc_link: String,
    /// Chapter content selector / JSON path
    pub rule_content: String,
    /// Optional newline-separated regex patterns to strip from content
    pub rule_content_replace: String,
    pub headers_json: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub author: String,
    pub book_url: String,
    pub cover_url: String,
    pub intro: String,
    pub latest_chapter: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSearchStatus {
    pub source_id: String,
    pub source_name: String,
    pub count: usize,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregateSearchResponse {
    pub results: Vec<SearchResult>,
    pub statuses: Vec<SourceSearchStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfBook {
    pub id: String,
    pub title: String,
    pub author: String,
    pub cover_url: String,
    pub intro: String,
    /// "online" | "local"
    pub book_type: String,
    pub source_id: String,
    pub source_name: String,
    pub book_url: String,
    pub local_path: String,
    pub current_chapter_index: i64,
    pub current_chapter_title: String,
    pub total_chapters: i64,
    pub scroll_progress: f64,
    pub last_read_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterItem {
    pub index: i64,
    pub title: String,
    pub url: String,
    pub vip: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterContent {
    pub index: i64,
    pub title: String,
    pub content: String,
    pub total_chapters: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderSettings {
    /// "paper" | "light" | "green" | "dark"
    pub theme: String,
    /// "sans" | "serif" | "kaiti"
    pub font_family: String,
    pub font_size: i64,
    pub line_height: f64,
    pub max_width: i64,
    pub paragraph_spacing: i64,
    pub boss_key: String,
    pub stealth_opacity: f64,
    pub auto_preload: bool,
}

impl Default for ReaderSettings {
    fn default() -> Self {
        Self {
            theme: "paper".to_string(),
            font_family: "serif".to_string(),
            font_size: 19,
            line_height: 1.9,
            max_width: 780,
            paragraph_spacing: 16,
            boss_key: "CommandOrControl+Shift+H".to_string(),
            stealth_opacity: 0.92,
            auto_preload: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceTestResult {
    pub ok: bool,
    pub elapsed_ms: u64,
    pub count: usize,
    pub sample_results: Vec<SearchResult>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSourcesSummary {
    pub imported: usize,
    pub skipped: usize,
    pub message: String,
}
