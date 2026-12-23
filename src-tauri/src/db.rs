use crate::models::{BookSource, ChapterItem, ImportSourcesSummary, ReaderSettings, ShelfBook};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;
use uuid::Uuid;

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn init(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {}", e))?;
        }
        let conn = Connection::open(db_path).map_err(|e| format!("打开数据库失败: {}", e))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                author TEXT NOT NULL DEFAULT '',
                cover_url TEXT NOT NULL DEFAULT '',
                intro TEXT NOT NULL DEFAULT '',
                book_type TEXT NOT NULL DEFAULT 'online',
                source_id TEXT NOT NULL DEFAULT '',
                source_name TEXT NOT NULL DEFAULT '',
                book_url TEXT NOT NULL DEFAULT '',
                local_path TEXT NOT NULL DEFAULT '',
                current_chapter_index INTEGER NOT NULL DEFAULT 0,
                current_chapter_title TEXT NOT NULL DEFAULT '',
                total_chapters INTEGER NOT NULL DEFAULT 0,
                scroll_progress REAL NOT NULL DEFAULT 0.0,
                last_read_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS book_chapters (
                book_id TEXT NOT NULL,
                chapter_index INTEGER NOT NULL,
                title TEXT NOT NULL,
                url TEXT NOT NULL DEFAULT '',
                content TEXT,
                PRIMARY KEY (book_id, chapter_index),
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS book_sources (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'html',
                base_url TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                group_name TEXT NOT NULL DEFAULT '默认分组',
                charset TEXT NOT NULL DEFAULT 'auto',
                search_url TEXT NOT NULL DEFAULT '',
                search_method TEXT NOT NULL DEFAULT 'GET',
                search_body TEXT NOT NULL DEFAULT '',
                rule_search_list TEXT NOT NULL DEFAULT '',
                rule_search_name TEXT NOT NULL DEFAULT '',
                rule_search_author TEXT NOT NULL DEFAULT '',
                rule_search_url TEXT NOT NULL DEFAULT '',
                rule_search_cover TEXT NOT NULL DEFAULT '',
                rule_search_intro TEXT NOT NULL DEFAULT '',
                rule_search_latest TEXT NOT NULL DEFAULT '',
                rule_toc_url TEXT NOT NULL DEFAULT '',
                rule_toc_list TEXT NOT NULL DEFAULT '',
                rule_toc_title TEXT NOT NULL DEFAULT '',
                rule_toc_link TEXT NOT NULL DEFAULT '',
                rule_content TEXT NOT NULL DEFAULT '',
                rule_content_replace TEXT NOT NULL DEFAULT '',
                headers_json TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("初始化数据表失败: {}", e))?;

        let db = Self {
            conn: Mutex::new(conn),
        };
        db.seed_default_sources_if_empty()?;
        db.migrate_shuqi()?;
        Ok(db)
    }

    pub fn default_sources() -> Vec<BookSource> {
        let now = Utc::now().timestamp();
        vec![
            crate::shuqi::source(now - 1),
            BookSource {
                id: "builtin-wikisource-zh".to_string(),
                name: "中文维基文库（公版名著/古籍）".to_string(),
                source_type: "wikisource".to_string(),
                base_url: "https://zh.wikisource.org".to_string(),
                enabled: true,
                group_name: "内置公开书库".to_string(),
                charset: "utf-8".to_string(),
                search_url: "https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch={{key}}&srnamespace=0&srlimit=15&format=json".to_string(),
                search_method: "GET".to_string(),
                search_body: String::new(),
                rule_search_list: String::new(),
                rule_search_name: String::new(),
                rule_search_author: String::new(),
                rule_search_url: String::new(),
                rule_search_cover: String::new(),
                rule_search_intro: String::new(),
                rule_search_latest: String::new(),
                rule_toc_url: String::new(),
                rule_toc_list: String::new(),
                rule_toc_title: String::new(),
                rule_toc_link: String::new(),
                rule_content: String::new(),
                rule_content_replace: String::new(),
                headers_json: String::new(),
                created_at: now,
            },
            BookSource {
                id: "builtin-gutendex".to_string(),
                name: "古登堡计划（中英文经典公版）".to_string(),
                source_type: "gutendex".to_string(),
                base_url: "https://gutendex.com".to_string(),
                enabled: true,
                group_name: "内置公开书库".to_string(),
                charset: "utf-8".to_string(),
                search_url: "https://gutendex.com/books?search={{key}}".to_string(),
                search_method: "GET".to_string(),
                search_body: String::new(),
                rule_search_list: String::new(),
                rule_search_name: String::new(),
                rule_search_author: String::new(),
                rule_search_url: String::new(),
                rule_search_cover: String::new(),
                rule_search_intro: String::new(),
                rule_search_latest: String::new(),
                rule_toc_url: String::new(),
                rule_toc_list: String::new(),
                rule_toc_title: String::new(),
                rule_toc_link: String::new(),
                rule_content: String::new(),
                rule_content_replace: String::new(),
                headers_json: String::new(),
                created_at: now + 1,
            },
            BookSource {
                id: "template-custom-html".to_string(),
                name: "自定义网页书源（示例模板）".to_string(),
                source_type: "html".to_string(),
                base_url: "https://example.com".to_string(),
                enabled: false,
                group_name: "规则模板".to_string(),
                charset: "auto".to_string(),
                search_url: "https://example.com/search?keyword={{key}}".to_string(),
                search_method: "GET".to_string(),
                search_body: String::new(),
                rule_search_list: ".book-list .book-item".to_string(),
                rule_search_name: "h3 a@text".to_string(),
                rule_search_author: ".author@text".to_string(),
                rule_search_url: "h3 a@href".to_string(),
                rule_search_cover: "img@data-src||img@src".to_string(),
                rule_search_intro: ".intro@text".to_string(),
                rule_search_latest: ".latest@text".to_string(),
                rule_toc_url: String::new(),
                rule_toc_list: "#chapter-list dd a".to_string(),
                rule_toc_title: "@text".to_string(),
                rule_toc_link: "@href".to_string(),
                rule_content: "#content".to_string(),
                rule_content_replace: "请收藏本站.*\n笔趣阁.*".to_string(),
                headers_json: String::new(),
                created_at: now + 2,
            },
        ]
    }

    fn seed_default_sources_if_empty(&self) -> Result<(), String> {
        let count: i64 = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row("SELECT COUNT(*) FROM book_sources", [], |row| row.get(0))
                .map_err(|e| e.to_string())?
        };
        if count == 0 {
            for src in Self::default_sources() {
                self.upsert_source(&src)?;
            }
        }
        Ok(())
    }

    // 一次性给旧书库补充书旗。用户停用或删除后，后续启动不再重置。
    fn migrate_shuqi(&self) -> Result<(), String> {
        let version: i64 = self.conn.lock().map_err(|e| e.to_string())?
            .query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if version < 1 {
            if self.get_source(crate::shuqi::ID)?.is_none() {
                self.upsert_source(&crate::shuqi::source(Utc::now().timestamp()))?;
            }
            self.conn.lock().map_err(|e| e.to_string())?.execute_batch(
                "BEGIN IMMEDIATE;
                 ALTER TABLE book_chapters ADD COLUMN vip INTEGER NOT NULL DEFAULT 0;
                 PRAGMA user_version = 1;
                 COMMIT;"
            ).map_err(|e| format!("更新书旗目录失败，{e}"))?;
        }
        Ok(())
    }

    pub fn reset_default_sources(&self) -> Result<Vec<BookSource>, String> {
        for src in Self::default_sources() {
            self.upsert_source(&src)?;
        }
        self.list_sources()
    }

    // ===================== Book Sources =====================

    pub fn list_sources(&self) -> Result<Vec<BookSource>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, source_type, base_url, enabled, group_name, charset,
                        search_url, search_method, search_body,
                        rule_search_list, rule_search_name, rule_search_author, rule_search_url,
                        rule_search_cover, rule_search_intro, rule_search_latest,
                        rule_toc_url, rule_toc_list, rule_toc_title, rule_toc_link,
                        rule_content, rule_content_replace, headers_json, created_at
                 FROM book_sources ORDER BY enabled DESC, (source_type = 'shuqi') DESC, created_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |r| {
                Ok(BookSource {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    source_type: r.get(2)?,
                    base_url: r.get(3)?,
                    enabled: r.get::<_, i64>(4)? != 0,
                    group_name: r.get(5)?,
                    charset: r.get(6)?,
                    search_url: r.get(7)?,
                    search_method: r.get(8)?,
                    search_body: r.get(9)?,
                    rule_search_list: r.get(10)?,
                    rule_search_name: r.get(11)?,
                    rule_search_author: r.get(12)?,
                    rule_search_url: r.get(13)?,
                    rule_search_cover: r.get(14)?,
                    rule_search_intro: r.get(15)?,
                    rule_search_latest: r.get(16)?,
                    rule_toc_url: r.get(17)?,
                    rule_toc_list: r.get(18)?,
                    rule_toc_title: r.get(19)?,
                    rule_toc_link: r.get(20)?,
                    rule_content: r.get(21)?,
                    rule_content_replace: r.get(22)?,
                    headers_json: r.get(23)?,
                    created_at: r.get(24)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_source(&self, id: &str) -> Result<Option<BookSource>, String> {
        let all = self.list_sources()?;
        Ok(all.into_iter().find(|s| s.id == id))
    }

    pub fn upsert_source(&self, source: &BookSource) -> Result<BookSource, String> {
        let mut s = source.clone();
        if s.id.trim().is_empty() {
            s.id = format!("src-{}", Uuid::new_v4());
        }
        if s.created_at == 0 {
            s.created_at = Utc::now().timestamp();
        }
        if s.charset.trim().is_empty() {
            s.charset = "auto".to_string();
        }
        if s.search_method.trim().is_empty() {
            s.search_method = "GET".to_string();
        }
        if s.group_name.trim().is_empty() {
            s.group_name = "自定义书源".to_string();
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO book_sources (
                id, name, source_type, base_url, enabled, group_name, charset,
                search_url, search_method, search_body,
                rule_search_list, rule_search_name, rule_search_author, rule_search_url,
                rule_search_cover, rule_search_intro, rule_search_latest,
                rule_toc_url, rule_toc_list, rule_toc_title, rule_toc_link,
                rule_content, rule_content_replace, headers_json, created_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10,
                ?11, ?12, ?13, ?14,
                ?15, ?16, ?17,
                ?18, ?19, ?20, ?21,
                ?22, ?23, ?24, ?25
            )",
            params![
                s.id,
                s.name,
                s.source_type,
                s.base_url,
                if s.enabled { 1 } else { 0 },
                s.group_name,
                s.charset,
                s.search_url,
                s.search_method,
                s.search_body,
                s.rule_search_list,
                s.rule_search_name,
                s.rule_search_author,
                s.rule_search_url,
                s.rule_search_cover,
                s.rule_search_intro,
                s.rule_search_latest,
                s.rule_toc_url,
                s.rule_toc_list,
                s.rule_toc_title,
                s.rule_toc_link,
                s.rule_content,
                s.rule_content_replace,
                s.headers_json,
                s.created_at
            ],
        )
        .map_err(|e| format!("保存书源失败: {}", e))?;

        Ok(s)
    }

    pub fn toggle_source(&self, id: &str, enabled: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE book_sources SET enabled = ?1 WHERE id = ?2",
            params![if enabled { 1 } else { 0 }, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_source(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM book_sources WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Supports importing both native BookSource JSON (array or single object)
    /// and Legado-compatible JSON book source arrays!
    pub fn import_sources_json(&self, raw_json: &str) -> Result<ImportSourcesSummary, String> {
        let parsed: Value =
            serde_json::from_str(raw_json).map_err(|e| format!("JSON 格式错误: {}", e))?;

        let items: Vec<Value> = match parsed {
            Value::Array(arr) => arr,
            Value::Object(_) => vec![parsed],
            _ => return Err("请提供 JSON 对象或书源数组".to_string()),
        };

        let mut imported = 0usize;
        let mut skipped = 0usize;

        for item in items {
            // Try native format first
            if let Ok(mut native) = serde_json::from_value::<BookSource>(item.clone()) {
                if !native.name.trim().is_empty() {
                    if native.id.trim().is_empty() {
                        native.id = format!("src-{}", Uuid::new_v4());
                    }
                    self.upsert_source(&native)?;
                    imported += 1;
                    continue;
                }
            }

            // Try Legado-compatible format conversion
            if let Some(converted) = convert_legado_source(&item) {
                self.upsert_source(&converted)?;
                imported += 1;
            } else {
                skipped += 1;
            }
        }

        Ok(ImportSourcesSummary {
            imported,
            skipped,
            message: format!("成功导入 {} 个书源，跳过 {} 个无法识别条目", imported, skipped),
        })
    }

    // ===================== Bookshelf =====================

    pub fn list_books(&self) -> Result<Vec<ShelfBook>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, title, author, cover_url, intro, book_type,
                        source_id, source_name, book_url, local_path,
                        current_chapter_index, current_chapter_title, total_chapters,
                        scroll_progress, last_read_at, created_at
                 FROM books ORDER BY last_read_at DESC, created_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |r| {
                Ok(ShelfBook {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    author: r.get(2)?,
                    cover_url: r.get(3)?,
                    intro: r.get(4)?,
                    book_type: r.get(5)?,
                    source_id: r.get(6)?,
                    source_name: r.get(7)?,
                    book_url: r.get(8)?,
                    local_path: r.get(9)?,
                    current_chapter_index: r.get(10)?,
                    current_chapter_title: r.get(11)?,
                    total_chapters: r.get(12)?,
                    scroll_progress: r.get(13)?,
                    last_read_at: r.get(14)?,
                    created_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_book(&self, book_id: &str) -> Result<Option<ShelfBook>, String> {
        let list = self.list_books()?;
        Ok(list.into_iter().find(|b| b.id == book_id))
    }

    pub fn find_online_book(&self, source_id: &str, book_url: &str) -> Result<Option<ShelfBook>, String> {
        let list = self.list_books()?;
        Ok(list
            .into_iter()
            .find(|b| b.book_type == "online" && b.source_id == source_id && b.book_url == book_url))
    }

    pub fn upsert_book(&self, book: &ShelfBook) -> Result<ShelfBook, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO books (
                id, title, author, cover_url, intro, book_type,
                source_id, source_name, book_url, local_path,
                current_chapter_index, current_chapter_title, total_chapters,
                scroll_progress, last_read_at, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                book.id,
                book.title,
                book.author,
                book.cover_url,
                book.intro,
                book.book_type,
                book.source_id,
                book.source_name,
                book.book_url,
                book.local_path,
                book.current_chapter_index,
                book.current_chapter_title,
                book.total_chapters,
                book.scroll_progress,
                book.last_read_at,
                book.created_at
            ],
        )
        .map_err(|e| format!("保存书籍失败: {}", e))?;
        Ok(book.clone())
    }

    pub fn remove_book(&self, book_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM book_chapters WHERE book_id = ?1", params![book_id])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM books WHERE id = ?1", params![book_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_reading_progress(
        &self,
        book_id: &str,
        chapter_index: i64,
        chapter_title: &str,
        scroll_progress: f64,
    ) -> Result<(), String> {
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE books
             SET current_chapter_index = ?1,
                 current_chapter_title = ?2,
                 scroll_progress = ?3,
                 last_read_at = ?4
             WHERE id = ?5",
            params![chapter_index, chapter_title, scroll_progress, now, book_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ===================== Chapters & Cache =====================

    pub fn save_chapters_metadata(
        &self,
        book_id: &str,
        chapters: &[ChapterItem],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for ch in chapters {
            tx.execute(
                "INSERT INTO book_chapters (book_id, chapter_index, title, url, content, vip)
                 VALUES (?1, ?2, ?3, ?4, NULL, ?5)
                 ON CONFLICT(book_id, chapter_index) DO UPDATE SET
                   title = excluded.title,
                   content = CASE WHEN url = excluded.url AND excluded.vip = 0 THEN content END,
                   url = excluded.url,
                   vip = excluded.vip",
                params![book_id, ch.index, ch.title, ch.url, ch.vip],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "DELETE FROM book_chapters WHERE book_id = ?1 AND chapter_index >= ?2",
            params![book_id, chapters.len() as i64],
        ).map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE books SET total_chapters = ?1 WHERE id = ?2",
            params![chapters.len() as i64, book_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_full_chapters(
        &self,
        book_id: &str,
        chapters: &[(String, String, String)], // (title, url, content)
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM book_chapters WHERE book_id = ?1", params![book_id])
            .map_err(|e| e.to_string())?;
        for (idx, (title, url, content)) in chapters.iter().enumerate() {
            tx.execute(
                "INSERT INTO book_chapters (book_id, chapter_index, title, url, content)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![book_id, idx as i64, title, url, content],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE books SET total_chapters = ?1 WHERE id = ?2",
            params![chapters.len() as i64, book_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_cached_chapters(&self, book_id: &str) -> Result<Vec<ChapterItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT chapter_index, title, url, vip FROM book_chapters
                 WHERE book_id = ?1 ORDER BY chapter_index ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![book_id], |r| {
                Ok(ChapterItem {
                    index: r.get(0)?,
                    title: r.get(1)?,
                    url: r.get(2)?,
                    vip: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_cached_chapter_content(
        &self,
        book_id: &str,
        chapter_index: i64,
    ) -> Result<Option<(String, String, Option<String>, bool)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT title, url, content, vip FROM book_chapters
             WHERE book_id = ?1 AND chapter_index = ?2",
            params![book_id, chapter_index],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn save_chapter_content(
        &self,
        book_id: &str,
        chapter_index: i64,
        url: &str,
        content: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE book_chapters SET content = ?1 WHERE book_id = ?2 AND chapter_index = ?3 AND url = ?4 AND vip = 0",
            params![content, book_id, chapter_index, url],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ===================== Settings =====================

    pub fn get_settings(&self) -> Result<ReaderSettings, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let val: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'reader_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        match val {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(ReaderSettings::default()),
        }
    }

    pub fn save_settings(&self, settings: &ReaderSettings) -> Result<ReaderSettings, String> {
        let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('reader_settings', ?1)",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(settings.clone())
    }
}

/// Best-effort converter from Legado JSON book source format to our clean CSS-selector BookSource.
fn convert_legado_source(val: &Value) -> Option<BookSource> {
    let name = val.get("bookSourceName")?.as_str()?.trim().to_string();
    let base_url = val
        .get("bookSourceUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() || base_url.is_empty() {
        return None;
    }

    let raw_search_url = val
        .get("searchUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    // Parse Legado searchUrl syntax like "/search.php?q={{key}}" or "/s,{\"method\":\"POST\",\"body\":\"k={{key}}\"}"
    let mut search_url = raw_search_url.clone();
    let mut search_method = "GET".to_string();
    let mut search_body = String::new();
    let mut charset = "auto".to_string();

    if let Some((u, opts)) = raw_search_url.split_once(",{") {
        search_url = u.trim().to_string();
        let opt_json_str = format!("{{{}", opts);
        if let Ok(opt_val) = serde_json::from_str::<Value>(&opt_json_str) {
            if let Some(m) = opt_val.get("method").and_then(|v| v.as_str()) {
                search_method = m.to_uppercase();
            }
            if let Some(b) = opt_val.get("body").and_then(|v| v.as_str()) {
                search_body = b.to_string();
            }
            if let Some(c) = opt_val.get("charset").and_then(|v| v.as_str()) {
                charset = c.to_lowercase();
            }
        }
    }

    if !search_url.starts_with("http://") && !search_url.starts_with("https://") && !search_url.is_empty() {
        search_url = format!(
            "{}/{}",
            base_url.trim_end_matches('/'),
            search_url.trim_start_matches('/')
        );
    }

    let rs = val.get("ruleSearch");
    let rt = val.get("ruleToc");
    let rc = val.get("ruleContent");
    let rbi = val.get("ruleBookInfo");

    let get_rule = |obj: Option<&Value>, key: &str| -> String {
        obj.and_then(|o| o.get(key))
            .and_then(|v| v.as_str())
            .map(translate_legado_rule)
            .unwrap_or_default()
    };

    Some(BookSource {
        id: format!("legado-{}", Uuid::new_v4()),
        name,
        source_type: "html".to_string(),
        base_url,
        enabled: val.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
        group_name: val
            .get("bookSourceGroup")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("导入书源")
            .to_string(),
        charset,
        search_url,
        search_method,
        search_body,
        rule_search_list: get_rule(rs, "bookList"),
        rule_search_name: get_rule(rs, "name"),
        rule_search_author: get_rule(rs, "author"),
        rule_search_url: get_rule(rs, "bookUrl"),
        rule_search_cover: get_rule(rs, "coverUrl"),
        rule_search_intro: get_rule(rs, "intro"),
        rule_search_latest: get_rule(rs, "lastChapter"),
        rule_toc_url: get_rule(rbi, "tocUrl"),
        rule_toc_list: get_rule(rt, "chapterList"),
        rule_toc_title: get_rule(rt, "chapterName"),
        rule_toc_link: get_rule(rt, "chapterUrl"),
        rule_content: get_rule(rc, "content"),
        rule_content_replace: get_rule(rc, "replaceRegex"),
        headers_json: val
            .get("header")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        created_at: Utc::now().timestamp(),
    })
}

/// Converts simple Legado selector shorthand (e.g. `class.item@tag.a.0@href`, `id.content@textNodes`)
/// into standard CSS selector syntax (`selector@attr`).
fn translate_legado_rule(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    // Strip regex suffix `##...` if simple
    let without_regex = trimmed.split("##").next().unwrap_or(trimmed).trim();

    if !without_regex.contains("class.")
        && !without_regex.contains("id.")
        && !without_regex.contains("tag.")
    {
        return without_regex.to_string();
    }

    let parts: Vec<&str> = without_regex.split('@').collect();
    let mut css_parts: Vec<String> = Vec::new();
    let mut attr: Option<String> = None;

    for (idx, part) in parts.iter().enumerate() {
        let p = part.trim();
        let is_last = idx == parts.len() - 1;
        if is_last && matches!(p, "text" | "textNodes" | "ownText" | "html" | "href" | "src" | "data-src" | "data-original" | "title" | "alt") {
            attr = Some(if p == "textNodes" || p == "ownText" {
                "text".to_string()
            } else {
                p.to_string()
            });
            continue;
        }
        if let Some(rest) = p.strip_prefix("class.") {
            let cls = rest.split('.').next().unwrap_or(rest).trim();
            if !cls.is_empty() {
                css_parts.push(format!(".{}", cls.replace(' ', ".")));
            }
        } else if let Some(rest) = p.strip_prefix("id.") {
            let id_name = rest.split('.').next().unwrap_or(rest).trim();
            if !id_name.is_empty() {
                css_parts.push(format!("#{}", id_name));
            }
        } else if let Some(rest) = p.strip_prefix("tag.") {
            let tag = rest.split('.').next().unwrap_or(rest).trim();
            if !tag.is_empty() {
                css_parts.push(tag.to_string());
            }
        } else if !p.is_empty() {
            css_parts.push(p.to_string());
        }
    }

    let selector = css_parts.join(" ");
    match attr {
        Some(a) => format!("{}@{}", selector, a),
        None => selector,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_preserves_existing_library_and_user_choices() -> Result<(), String> {
        let db = Database::init(Path::new(":memory:"))?;
        db.conn.lock().unwrap().execute_batch(
            "DELETE FROM book_sources WHERE id = 'builtin-shuqi';
             UPDATE book_sources SET enabled = 0 WHERE id = 'builtin-gutendex';
             INSERT INTO book_sources (id, name) VALUES ('custom', '自定义书库');
             INSERT INTO books (id, title, book_type, scroll_progress) VALUES ('b', '本地书', 'local', 0.35);
             INSERT INTO book_chapters (book_id, chapter_index, title, content) VALUES ('b', 0, '第一章', '保留此段');
             ALTER TABLE book_chapters DROP COLUMN vip;
             PRAGMA user_version = 0;"
        ).unwrap();
        db.migrate_shuqi()?;
        assert!(db.get_source(crate::shuqi::ID)?.unwrap().enabled);
        assert!(!db.get_source("builtin-gutendex")?.unwrap().enabled);
        assert!(db.get_source("custom")?.is_some());
        assert_eq!(db.get_book("b")?.unwrap().scroll_progress, 0.35);
        let (_, _, content, vip) = db.get_cached_chapter_content("b", 0)?.unwrap();
        assert_eq!(content.as_deref(), Some("保留此段"));
        assert!(!vip);
        db.toggle_source(crate::shuqi::ID, false)?;
        db.migrate_shuqi()?;
        assert!(!db.get_source(crate::shuqi::ID)?.unwrap().enabled);
        db.delete_source(crate::shuqi::ID)?;
        db.migrate_shuqi()?;
        assert!(db.get_source(crate::shuqi::ID)?.is_none());
        Ok(())
    }

    #[test]
    fn toc_refresh_cannot_reuse_old_content_or_leave_stale_rows() -> Result<(), String> {
        let db = Database::init(Path::new(":memory:"))?;
        db.conn.lock().unwrap().execute(
            "INSERT INTO books (id, title) VALUES ('b', '书')", []
        ).unwrap();
        let mut list = vec![
            ChapterItem { index: 0, title: "甲".into(), url: "first".into(), vip: false },
            ChapterItem { index: 1, title: "乙".into(), url: "second".into(), vip: true },
        ];
        db.save_chapters_metadata("b", &list)?;
        db.save_chapter_content("b", 0, "first", "正文")?;
        db.save_chapters_metadata("b", &list)?;
        assert_eq!(db.get_cached_chapter_content("b", 0)?.unwrap().2.as_deref(), Some("正文"));
        assert!(db.get_cached_chapters("b")?[1].vip);
        list.truncate(1);
        list[0].url = "new".into();
        db.save_chapters_metadata("b", &list)?;
        db.save_chapter_content("b", 0, "first", "旧请求")?;
        assert!(db.get_cached_chapter_content("b", 0)?.unwrap().2.is_none());
        assert_eq!(db.get_cached_chapters("b")?.len(), 1);
        db.save_chapter_content("b", 0, "new", "正文")?;
        list[0].vip = true;
        db.save_chapters_metadata("b", &list)?;
        assert!(db.get_cached_chapter_content("b", 0)?.unwrap().2.is_none());
        Ok(())
    }
}
