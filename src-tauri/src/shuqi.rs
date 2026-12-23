//! 书旗网页版。只收录官网给出的书籍和章节链接，正文由官方阅读页渲染。
use crate::local_parser::clean_paragraphs;
use crate::models::{BookSource, ChapterItem, SearchResult};
use crate::source_engine::eval_rule;
use reqwest::Client;
use scraper::{Html, Selector};
use std::collections::HashSet;
#[cfg(desktop)]
use std::time::Duration;
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(desktop)]
use tokio::time::{sleep, timeout};
use url::Url;

pub const ID: &str = "builtin-shuqi";
const BASE: &str = "https://www.shuqi.com";
const SEARCH: &str = "https://www.shuqi.com/search?keyword={{key}}";
#[cfg(desktop)]
const NO_TEXT: &str = "书旗暂未显示本章正文，可以重试或前往书旗阅读。";

pub fn source(created_at: i64) -> BookSource {
    BookSource {
        id: ID.into(),
        source_type: "shuqi".into(),
        name: "书旗小说".into(),
        group_name: "内置网文".into(),
        base_url: BASE.into(),
        enabled: true,
        charset: "utf-8".into(),
        search_url: SEARCH.into(),
        search_method: "GET".into(),
        created_at,
        ..Default::default()
    }
}

fn is_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
}

fn book_id(link: &str) -> Option<&str> {
    let path = link
        .strip_prefix(BASE)
        .or_else(|| link.strip_prefix("https://t.shuqi.com"))
        .unwrap_or(link);
    let id = path
        .split(['?', '#'])
        .next()?
        .strip_prefix("/book/")?
        .strip_suffix(".html")?;
    is_id(id).then_some(id)
}

fn book_url(id: &str) -> String {
    format!("{BASE}/book/{id}.html")
}

fn chapter_url(book: &str, chapter: &str) -> String {
    format!("https://t.shuqi.com/reader/{book}/?forceChapterId={chapter}")
}

// Only URLs we can reconstruct from numeric IDs may leave the app.
pub fn reader_url(link: &str) -> Result<Url, String> {
    let invalid = "无效的书旗章节地址";
    let (book, chapter) = link
        .strip_prefix("https://t.shuqi.com/reader/")
        .and_then(|s| s.split_once("/?forceChapterId="))
        .ok_or(invalid)?;
    if !is_id(book) || !is_id(chapter) {
        return Err(invalid.into());
    }
    Url::parse(&chapter_url(book, chapter)).map_err(|_| invalid.into())
}

pub fn official_url(link: &str) -> Result<Url, String> {
    match book_id(link) {
        Some(id) => Url::parse(&book_url(id)).map_err(|_| "无效的书旗书籍地址".into()),
        None => reader_url(link),
    }
}

async fn get(client: &Client, url: &str) -> Result<String, String> {
    let response = client
        .get(url)
        .header(
            "User-Agent",
            concat!("RangWoKanKan/", env!("CARGO_PKG_VERSION"), " (macOS)"),
        )
        .send()
        .await
        .map_err(|_| "连接书旗失败，请检查网络后重试。")?;
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("书旗暂时限制了访问频率，请稍后再试。".into());
    }
    if !response.status().is_success() {
        let status = response.status();
        return Err(format!("书旗返回 {status}，请稍后再试。"));
    }
    response
        .text()
        .await
        .map_err(|_| "读取书旗响应失败，请重试。".into())
}

pub async fn search(
    client: &Client,
    source: &BookSource,
    keyword: &str,
) -> Result<Vec<SearchResult>, String> {
    let direct = book_id(keyword);
    let url = match direct {
        Some(id) => book_url(id),
        None => SEARCH.replace("{{key}}", &urlencoding::encode(keyword)),
    };
    parse_search(&get(client, &url).await?, source, direct)
}

pub async fn recommendations(source: &BookSource) -> Result<Vec<SearchResult>, String> {
    let client = crate::source_engine::build_http_client()?;
    let html = get(&client, BASE).await?;
    let books = parse_books(
        &html,
        source,
        ".book-container .book-first-card, .book-container .book-card",
        None,
    );
    if books.is_empty() {
        return Err("暂时无法加载书旗推荐，可以直接搜书。".into());
    }
    Ok(books)
}

fn parse_search(
    html: &str,
    source: &BookSource,
    direct: Option<&str>,
) -> Result<Vec<SearchResult>, String> {
    let rows = if direct.is_some() {
        ".infoarea"
    } else {
        ".matchbook, .searchlist-main > ul > li"
    };
    let results = parse_books(html, source, rows, direct);
    if results.is_empty() && (direct.is_some() || !html.contains("搜索结果")) {
        return Err("书旗未返回可识别的书籍信息，请稍后重试。".into());
    }
    Ok(results)
}

fn parse_books(
    html: &str,
    source: &BookSource,
    selector: &str,
    direct: Option<&str>,
) -> Vec<SearchResult> {
    let rows = Selector::parse(selector).unwrap();
    let doc = Html::parse_document(html);
    let info_selector = Selector::parse(".lastchapter li, .category, .book-class").unwrap();
    let base = Url::parse(BASE).unwrap();
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for row in doc.select(&rows) {
        let link = eval_rule(
            &row,
            "a.bname@href||a.ellipsis@href||a.book-cover@href||a.book-name@href",
        );
        let Some(id) = direct.or_else(|| book_id(&link)) else {
            continue;
        };
        let title = eval_rule(&row, ".bname||a.ellipsis||a.book-name");
        if title.is_empty() || !seen.insert(id.to_owned()) {
            continue;
        }
        let author = eval_rule(&row, ".bauthor a||.bauthor||.book-autor||.author-name");
        let cover = eval_rule(&row, "img.cover@src||.cover img@src||.book-cover img@src||.cover-img img@src||.cover-first-img img@src");
        let cover_url = base
            .join(&cover)
            .ok()
            .filter(|u| {
                u.host_str()
                    .is_some_and(|h| h.ends_with(".11222.cn") || h.ends_with(".shuqi.com"))
                    && matches!(u.scheme(), "https" | "http")
                    && !cover.is_empty()
            })
            .map(|u| u.to_string().replacen("http://", "https://", 1))
            .unwrap_or_default();
        let info = row
            .select(&info_selector)
            .take(3)
            .map(|el| eval_rule(&el, "@text"))
            .collect::<Vec<_>>()
            .join(" · ");
        results.push(SearchResult {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title,
            author: author.trim_start_matches("作者：").trim().to_string(),
            book_url: book_url(id),
            cover_url,
            intro: eval_rule(
                &row,
                ".js-showDesc@data-text||.bookDesc||.book-newc||.book-desc",
            ),
            latest_chapter: info,
        });
    }
    results
}

pub async fn chapters(client: &Client, link: &str) -> Result<Vec<ChapterItem>, String> {
    let book = book_id(link).ok_or("书旗书籍地址不正确")?;
    let html = get(client, &format!("{BASE}/chapter?bid={book}")).await?;
    parse_chapters(&html, book)
}

fn parse_chapters(html: &str, book: &str) -> Result<Vec<ChapterItem>, String> {
    let doc = Html::parse_document(html);
    let links = Selector::parse(".chapterul a[href]").unwrap();
    let vip = Selector::parse(".vip-tag").unwrap();
    let base = Url::parse(BASE).unwrap();
    let mut seen = HashSet::new();
    let mut chapters = Vec::new();
    for el in doc.select(&links) {
        let Ok(link) = base.join(el.attr("href").unwrap_or_default()) else {
            continue;
        };
        if link.origin() != base.origin() || link.path() != "/reader" {
            continue;
        }
        let param = |name| {
            link.query_pairs()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.into_owned())
        };
        if param("bid").as_deref() != Some(book) {
            continue;
        }
        let Some(cid) = param("cid").filter(|c| is_id(c)) else {
            continue;
        };
        let title = el
            .children()
            .filter_map(|node| node.value().as_text())
            .map(|s| &s[..])
            .collect::<String>();
        let title = title.trim();
        let title = title
            .split_once('.')
            .filter(|(n, _)| is_id(n))
            .map_or(title, |(_, name)| name.trim());
        if title.is_empty() || !seen.insert(cid.clone()) {
            continue;
        }
        chapters.push(ChapterItem {
            index: chapters.len() as i64,
            title: title.to_string(),
            url: chapter_url(book, &cid),
            vip: el.select(&vip).next().is_some(),
        });
    }
    if chapters.is_empty() {
        return Err("书旗未提供可用目录，可以在书旗查看这本书。".into());
    }
    Ok(chapters)
}

// 只读取访客在官方阅读页看到的本章文字。章节标题必须与所选目录一致，
// 防止官网跳转到其他章节、登录提示或推荐页后被误存为正文。
fn normalize(title: &str) -> String {
    title.chars().filter(|c| c.is_alphanumeric()).collect()
}

#[derive(serde::Deserialize)]
struct RenderedChapter {
    heading: String,
    text: String,
}

impl RenderedChapter {
    fn content(&self, title: &str) -> Option<String> {
        if normalize(&self.heading) != normalize(title) || self.heading.trim().is_empty() {
            return None;
        }
        let content = clean_paragraphs(&self.text);
        (!content.is_empty()
            && ![
                "请先登录",
                "订阅本章",
                "购买本章",
                "下载书旗小说看全本",
                "加载中...",
            ]
            .iter()
            .any(|msg| content.contains(msg)))
        .then_some(content)
    }
}

#[cfg(desktop)]
async fn wait_for_text(view: &WebviewWindow, title: &str) -> Result<String, String> {
    loop {
        sleep(Duration::from_millis(300)).await;
        let (send, mut recv) = tokio::sync::mpsc::channel(1);
        view.eval_with_callback(include_str!("shuqi_reader.js"), move |result| {
            let _ = send.try_send(result);
        })
        .map_err(|e| e.to_string())?;
        let Ok(Some(result)) = timeout(Duration::from_secs(2), recv.recv()).await else {
            continue;
        };
        if let Ok(chapter) = serde_json::from_str::<RenderedChapter>(&result) {
            if let Some(content) = chapter.content(title) {
                return Ok(content);
            }
        }
    }
}

#[cfg(desktop)]
pub async fn read(app: &AppHandle, link: &str, title: &str) -> Result<String, String> {
    let url = reader_url(link)?;
    let label = format!("shuqi-{}", uuid::Uuid::new_v4());
    let view = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url.clone()))
        .visible(false)
        .focused(false)
        .inner_size(700.0, 840.0)
        .incognito(true)
        .on_navigation(move |target| target == &url || target.as_str() == "about:blank")
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build()
        .map_err(|e| format!("书旗阅读页打开失败，{e}"))?;
    let result = timeout(Duration::from_secs(24), wait_for_text(&view, title)).await;
    let _ = view.destroy();
    result.unwrap_or_else(|_| Err(NO_TEXT.into()))
}

#[cfg(mobile)]
pub async fn read(_app: &AppHandle, link: &str, _title: &str) -> Result<String, String> {
    let url = reader_url(link)?;
    Err(format!(
        "手机端暂不支持后台渲染书旗正文，请点击右上角「书旗」前往官方阅读页，或使用其他书源 / 导入本地 TXT、EPUB 阅读。\n{}",
        url
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_and_highlighted_search_results() {
        let html = r#"<div class="matchbook"><a class="bname" href="/book/12.html">青山</a>
          <div class="bauthor">作者：云川</div><a class="cover"><img src="//img-tailor.11222.cn/test.jpg"></a></div>
          <div class="searchlist-main"><ul>
          <li><a class="ellipsis" href="/book/12.html">青山</a></li>
          <li><a class="ellipsis" href="/book/38.html">见<i>青</i>山</a><p class="book-autor">作者：风</p></li>
          <li><a class="ellipsis" href="https://example.org/book/9.html">站外链接</a></li>
          </ul></div>"#;
        let result = parse_search(html, &source(0), None).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].author, "云川");
        assert_eq!(result[0].cover_url, "https://img-tailor.11222.cn/test.jpg");
        assert_eq!(result[1].title, "见青山");
        assert_eq!(result[1].book_url, "https://www.shuqi.com/book/38.html");
        assert!(parse_search("请求过于频繁", &source(0), None).is_err());
    }

    #[test]
    fn chapter_order_and_access() {
        let html = r#"<div class="chapterul">
         <a href="/reader?bid=123&amp;cid=321">1.第1章 开始</a>
         <a href="/reader?cid=321&amp;bid=123">1.重复</a>
         <a href="/reader?bid=124&amp;cid=111">其他书</a>
         <a href="/reader?bid=123&amp;cid=456">2.第2章 继续 <i class="vip-tag">VIP</i></a>
        </div>"#;
        let list = parse_chapters(html, "123").unwrap();
        assert_eq!(list.len(), 2);
        assert!(!list[0].vip);
        assert_eq!(list[1].title, "第2章 继续");
        assert_eq!(list[1].index, 1);
        assert!(list[1].vip);
        assert_eq!(
            reader_url(&list[0].url).unwrap().as_str(),
            "https://t.shuqi.com/reader/123/?forceChapterId=321"
        );
        assert!(official_url("https://www.shuqi.com.evil.org/book/1.html").is_err());
        assert!(official_url("file:///tmp/read").is_err());
        assert!(reader_url("https://t.shuqi.com/reader/1/?forceChapterId=1&x=2").is_err());
    }

    #[test]
    fn reject_wrong_chapter_and_paywall() {
        let mut page = RenderedChapter {
            heading: "第1章  春日".into(),
            text: "第一段\n 第二段".into(),
        };
        assert_eq!(page.content("第1章春日").unwrap(), "第一段\n\n第二段");
        assert!(page.content("第2章 冬雪").is_none());
        page.text = "请先登录".into();
        assert!(page.content("第1章春日").is_none());
    }

    #[tokio::test]
    #[ignore = "需要联网访问书旗"]
    async fn live_recommendations_and_direct_link() {
        let books = recommendations(&source(0)).await.unwrap();
        assert!(!books[0].cover_url.is_empty());
        assert!(!books[0].author.is_empty());
        let client = crate::source_engine::build_http_client().unwrap();
        let direct = search(&client, &source(0), &books[0].book_url)
            .await
            .unwrap();
        assert_eq!(direct[0].title, books[0].title);
        println!(
            "{} recommendations, verified {}",
            books.len(),
            direct[0].title
        );
    }

    #[tokio::test]
    #[ignore = "需要联网访问书旗"]
    async fn live_search_and_catalog() {
        let client = crate::source_engine::build_http_client().unwrap();
        let results = search(&client, &source(0), "剑来").await.unwrap();
        assert_eq!(results[0].author, "烽火戏诸侯");
        let list = chapters(&client, &results[0].book_url).await.unwrap();
        assert!(list.len() > 100);
        assert!(list.iter().any(|ch| ch.vip));
        assert!(list[0].title.contains("惊蛰") && !list[0].vip);
        println!("{} books, {} chapters", results.len(), list.len());
    }
}
