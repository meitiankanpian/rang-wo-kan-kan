mod db;
mod local_parser;
mod models;
mod source_engine;
mod shuqi;

use chrono::Utc;
use db::Database;
use models::{
    AggregateSearchResponse, BookSource, ChapterContent, ChapterItem, ImportSourcesSummary,
    ReaderSettings, SearchResult, ShelfBook, SourceTestResult,
};
use std::sync::Arc;
use tauri::{Manager, State};
use uuid::Uuid;

struct AppState {
    db: Arc<Database>,
}

// =========================================================================
// Bookshelf Commands
// =========================================================================

#[tauri::command]
fn get_bookshelf(state: State<AppState>) -> Result<Vec<ShelfBook>, String> {
    state.db.list_books()
}

#[tauri::command]
fn add_online_book(state: State<AppState>, item: SearchResult) -> Result<ShelfBook, String> {
    if let Some(existing) = state.db.find_online_book(&item.source_id, &item.book_url)? {
        return Ok(existing);
    }

    let now = Utc::now().timestamp();
    let book = ShelfBook {
        id: format!("book-{}", Uuid::new_v4()),
        title: item.title,
        author: item.author,
        cover_url: item.cover_url,
        intro: item.intro,
        book_type: "online".to_string(),
        source_id: item.source_id,
        source_name: item.source_name,
        book_url: item.book_url,
        local_path: String::new(),
        current_chapter_index: 0,
        current_chapter_title: item.latest_chapter,
        total_chapters: 0,
        scroll_progress: 0.0,
        last_read_at: now,
        created_at: now,
    };

    state.db.upsert_book(&book)
}

#[tauri::command]
fn import_local_book(state: State<AppState>, file_path: String) -> Result<ShelfBook, String> {
    let parsed = local_parser::parse_local_file(&file_path)?;
    let now = Utc::now().timestamp();
    let book_id = format!("local-{}", Uuid::new_v4());
    let total = parsed.chapters.len() as i64;
    let first_title = parsed
        .chapters
        .first()
        .map(|c| c.title.clone())
        .unwrap_or_default();

    let book = ShelfBook {
        id: book_id.clone(),
        title: parsed.title,
        author: parsed.author,
        cover_url: String::new(),
        intro: parsed.intro,
        book_type: "local".to_string(),
        source_id: "local".to_string(),
        source_name: "本地导入".to_string(),
        book_url: String::new(),
        local_path: file_path,
        current_chapter_index: 0,
        current_chapter_title: first_title,
        total_chapters: total,
        scroll_progress: 0.0,
        last_read_at: now,
        created_at: now,
    };

    state.db.upsert_book(&book)?;

    let chapter_tuples: Vec<(String, String, String)> = parsed
        .chapters
        .into_iter()
        .map(|c| (c.title, String::new(), c.content))
        .collect();
    state.db.save_full_chapters(&book_id, &chapter_tuples)?;

    Ok(book)
}

#[tauri::command]
fn remove_book(state: State<AppState>, book_id: String) -> Result<(), String> {
    state.db.remove_book(&book_id)
}

#[tauri::command]
fn update_reading_progress(
    state: State<AppState>,
    book_id: String,
    chapter_index: i64,
    chapter_title: String,
    scroll_progress: f64,
) -> Result<(), String> {
    state
        .db
        .update_reading_progress(&book_id, chapter_index, &chapter_title, scroll_progress)
}

// =========================================================================
// Search & Reader Commands
// =========================================================================

#[tauri::command]
async fn shuqi_recommendations(state: State<'_, AppState>) -> Result<Vec<SearchResult>, String> {
    let source = state.db.get_source(shuqi::ID)?
        .filter(|s| s.enabled && s.source_type == "shuqi")
        .ok_or("书旗书源未启用")?;
    shuqi::recommendations(&source).await
}

#[tauri::command]
async fn search_books(
    state: State<'_, AppState>,
    keyword: String,
    source_id: Option<String>,
) -> Result<AggregateSearchResponse, String> {
    let trimmed = keyword.trim().to_string();
    if trimmed.is_empty() {
        return Ok(AggregateSearchResponse {
            results: vec![],
            statuses: vec![],
        });
    }
    let mut sources = state.db.list_sources()?;
    if let Some(id) = source_id {
        sources.retain(|s| s.id == id);
    }
    Ok(source_engine::aggregate_search(sources, trimmed).await)
}

#[tauri::command]
async fn get_book_chapters(
    state: State<'_, AppState>,
    book_id: String,
    force_refresh: Option<bool>,
) -> Result<Vec<ChapterItem>, String> {
    let book = state
        .db
        .get_book(&book_id)?
        .ok_or_else(|| "找不到该书籍".to_string())?;

    let cached = state.db.get_cached_chapters(&book_id)?;
    let should_refresh = force_refresh.unwrap_or(false);

    if book.book_type == "local" || (!cached.is_empty() && !should_refresh) {
        return Ok(cached);
    }

    let source = state
        .db
        .get_source(&book.source_id)?
        .ok_or_else(|| format!("找不到该书对应的书源 ({})", book.source_name))?;

    // Gutendex & OPDS plain text books download full text and auto-split into chapters
    if source.source_type == "gutendex" || source.source_type == "opds" {
        let parsed_chapters = source_engine::download_and_split_full_text(&source, &book.book_url).await?;
        let tuples: Vec<(String, String, String)> = parsed_chapters
            .into_iter()
            .map(|c| (c.title, String::new(), c.content))
            .collect();
        state.db.save_full_chapters(&book_id, &tuples)?;
        return state.db.get_cached_chapters(&book_id);
    }

    let online_chapters = source_engine::fetch_online_chapters(&source, &book.book_url).await?;
    if online_chapters.is_empty() {
        return Err("未能获取到该书的章节目录，请检查书源目录规则".to_string());
    }
    state.db.save_chapters_metadata(&book_id, &online_chapters)?;
    Ok(online_chapters)
}

#[tauri::command]
async fn get_chapter_content(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: i64,
    force_refresh: Option<bool>,
) -> Result<ChapterContent, String> {
    let book = state
        .db
        .get_book(&book_id)?
        .ok_or_else(|| "找不到该书籍".to_string())?;

    let total = book.total_chapters;
    let should_refresh = force_refresh.unwrap_or(false);

    let (title, url, cached_content, vip) = state
        .db
        .get_cached_chapter_content(&book_id, chapter_index)?
        .ok_or_else(|| format!("找不到第 {} 章", chapter_index + 1))?;

    if vip {
        return Err("本章为 VIP 章节，请到书旗登录后阅读。".into());
    }
    if !should_refresh || book.book_type == "local" {
        if let Some(content) = cached_content {
            if !content.trim().is_empty() {
                return Ok(ChapterContent {
                    index: chapter_index,
                    title,
                    content,
                    total_chapters: total,
                });
            }
        }
    }

    if book.book_type == "local" {
        return Ok(ChapterContent {
            index: chapter_index,
            title,
            content: "（本章节暂无内容）".to_string(),
            total_chapters: total,
        });
    }

    let source = state
        .db
        .get_source(&book.source_id)?
        .ok_or_else(|| format!("找不到对应书源 ({})", book.source_name))?;

    let fetched = if source.source_type == "shuqi" {
        shuqi::read(&app, &url, &title).await?
    } else {
        source_engine::fetch_online_chapter_content(&source, &url).await?
    };
    state.db.save_chapter_content(&book_id, chapter_index, &url, &fetched)?;

    Ok(ChapterContent {
        index: chapter_index,
        title,
        content: fetched,
        total_chapters: total,
    })
}

// =========================================================================
// Book Source Management Commands
// =========================================================================

#[tauri::command]
fn open_shuqi(link: String) -> Result<(), String> {
    let url = shuqi::official_url(&link)?;
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("cmd")
        .args(["/C", "start", "", url.as_str()])
        .status()
        .map_err(|e| e.to_string())?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    return Err(format!("请直接在浏览器打开：{}", url.as_str()));
    #[cfg(all(
        not(target_os = "macos"),
        not(target_os = "windows"),
        not(target_os = "android"),
        not(target_os = "ios")
    ))]
    let status = std::process::Command::new("xdg-open")
        .arg(url.as_str())
        .status()
        .map_err(|e| e.to_string())?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if status.success() { Ok(()) } else { Err("无法打开书旗网页".into()) }
}

#[tauri::command]
fn get_sources(state: State<AppState>) -> Result<Vec<BookSource>, String> {
    state.db.list_sources()
}

#[tauri::command]
fn save_source(state: State<AppState>, source: BookSource) -> Result<BookSource, String> {
    state.db.upsert_source(&source)
}

#[tauri::command]
fn toggle_source(state: State<AppState>, id: String, enabled: bool) -> Result<(), String> {
    state.db.toggle_source(&id, enabled)
}

#[tauri::command]
fn delete_source(state: State<AppState>, id: String) -> Result<(), String> {
    state.db.delete_source(&id)
}

#[tauri::command]
fn import_sources_json(
    state: State<AppState>,
    raw_json: String,
) -> Result<ImportSourcesSummary, String> {
    state.db.import_sources_json(&raw_json)
}

#[tauri::command]
fn export_sources_json(state: State<AppState>) -> Result<String, String> {
    let sources = state.db.list_sources()?;
    serde_json::to_string_pretty(&sources).map_err(|e| e.to_string())
}

#[tauri::command]
async fn test_book_source(source: BookSource, keyword: String) -> Result<SourceTestResult, String> {
    let kw = if keyword.trim().is_empty() {
        "红楼梦".to_string()
    } else {
        keyword.trim().to_string()
    };
    Ok(source_engine::test_single_source(&source, &kw).await)
}

#[tauri::command]
fn reset_default_sources(state: State<AppState>) -> Result<Vec<BookSource>, String> {
    state.db.reset_default_sources()
}

// =========================================================================
// Settings Commands
// =========================================================================

#[tauri::command]
fn get_settings(state: State<AppState>) -> Result<ReaderSettings, String> {
    state.db.get_settings()
}

#[tauri::command]
fn save_settings(
    state: State<AppState>,
    settings: ReaderSettings,
) -> Result<ReaderSettings, String> {
    state.db.save_settings(&settings)
}

// =========================================================================
// App Entrypoint
// =========================================================================

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let app_data = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法获取应用数据目录: {}", e))?;
            let db_path = app_data.join("rang_wo_kan_kan.db");
            let db = Database::init(&db_path)?;
            app.manage(AppState { db: Arc::new(db) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_bookshelf,
            add_online_book,
            import_local_book,
            remove_book,
            update_reading_progress,
            search_books,
            shuqi_recommendations,
            get_book_chapters,
            get_chapter_content,
            open_shuqi,
            get_sources,
            save_source,
            toggle_source,
            delete_source,
            import_sources_json,
            export_sources_json,
            test_book_source,
            reset_default_sources,
            get_settings,
            save_settings,
        ])
        .run(tauri::generate_context!())
        .expect("启动 让我看看 失败");
}
