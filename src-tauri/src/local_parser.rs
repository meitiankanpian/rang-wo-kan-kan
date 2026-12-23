use encoding_rs::{GB18030, UTF_16BE, UTF_16LE};
use regex::Regex;
use scraper::{Html, Selector};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

#[derive(Debug, Clone)]
pub struct ParsedChapter {
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct ParsedLocalBook {
    pub title: String,
    pub author: String,
    pub intro: String,
    pub chapters: Vec<ParsedChapter>,
}

/// Auto-decode raw bytes (handles UTF-8, UTF-16 BOM, and GB18030/GBK/GB2312)
pub fn decode_bytes_auto(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = UTF_16LE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = UTF_16BE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let (cow, _, _) = GB18030.decode(bytes);
    cow.into_owned()
}

/// Split plain text into chapters using common Chinese/English chapter headings,
/// falling back to clean fixed-size chunking if no headings are detected.
pub fn split_txt_chapters(raw_text: &str) -> Vec<ParsedChapter> {
    let normalized = raw_text.replace("\r\n", "\n").replace('\r', "\n");
    let heading_re = Regex::new(
        r"(?m)^[ \t\u{3000}]*(第[零〇一二三四五六七八九十百千万两0-9]{1,9}[章节回卷集部篇节][^\n]{0,45}|(?:楔子|序章|序言|引言|前言|后记|尾声|番外[^\n]{0,30})|Chapter\s+\d+[^\n]{0,50}|CHAPTER\s+\d+[^\n]{0,50}|卷[零一二三四五六七八九十百千万0-9]+[^\n]{0,35})[ \t]*$"
    ).unwrap();

    let matches: Vec<(usize, usize, String)> = heading_re
        .find_iter(&normalized)
        .map(|m| (m.start(), m.end(), m.as_str().trim().to_string()))
        .collect();

    if matches.len() >= 2 {
        let mut chapters = Vec::new();

        // Check preface before first chapter
        let preface = normalized[..matches[0].0].trim();
        if preface.chars().count() > 80 {
            chapters.push(ParsedChapter {
                title: "序言 / 简介".to_string(),
                content: clean_paragraphs(preface),
            });
        }

        for i in 0..matches.len() {
            let title = matches[i].2.clone();
            let start = matches[i].1;
            let end = if i + 1 < matches.len() {
                matches[i + 1].0
            } else {
                normalized.len()
            };
            let body = normalized[start..end].trim();
            if !body.is_empty() || i == matches.len() - 1 {
                chapters.push(ParsedChapter {
                    title,
                    content: clean_paragraphs(body),
                });
            }
        }

        if !chapters.is_empty() {
            return chapters;
        }
    }

    // Fallback: split by paragraph boundaries every ~4000 chars
    let mut chapters = Vec::new();
    let mut current = String::new();
    let mut char_count = 0usize;
    let mut idx = 1usize;

    for line in normalized.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        current.push_str(trimmed);
        current.push_str("\n\n");
        char_count += trimmed.chars().count();

        if char_count >= 4000 {
            chapters.push(ParsedChapter {
                title: format!("第 {} 节", idx),
                content: current.trim().to_string(),
            });
            current.clear();
            char_count = 0;
            idx += 1;
        }
    }

    if !current.trim().is_empty() {
        chapters.push(ParsedChapter {
            title: if idx == 1 {
                "正文".to_string()
            } else {
                format!("第 {} 节", idx)
            },
            content: current.trim().to_string(),
        });
    }

    if chapters.is_empty() {
        chapters.push(ParsedChapter {
            title: "正文".to_string(),
            content: "（本书内容为空）".to_string(),
        });
    }

    chapters
}

pub fn clean_paragraphs(raw: &str) -> String {
    raw.lines()
        .map(|line| line.trim().trim_start_matches('\u{3000}').trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub fn parse_local_file(path: &str) -> Result<ParsedLocalBook, String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(format!("文件不存在: {}", path));
    }

    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    let fallback_title = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名书籍")
        .to_string();

    match ext.as_str() {
        "txt" | "md" => parse_txt_file(p, &fallback_title),
        "epub" => parse_epub_file(p, &fallback_title),
        _ => Err(format!("暂不支持该文件格式 (.{})，请导入 TXT 或 EPUB 文件", ext)),
    }
}

fn parse_txt_file(path: &Path, fallback_title: &str) -> Result<ParsedLocalBook, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取文件失败: {}", e))?;
    let text = decode_bytes_auto(&bytes);
    let chapters = split_txt_chapters(&text);

    // Try extracting author from first 500 chars
    let head: String = text.chars().take(500).collect();
    let author_re = Regex::new(r"(?m)(?:作者|Author)[：:\s]+([^\n\r]{1,30})").unwrap();
    let author = author_re
        .captures(&head)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .unwrap_or_else(|| "本地导入".to_string());

    let intro = chapters
        .first()
        .map(|c| c.content.chars().take(120).collect::<String>())
        .unwrap_or_default();

    Ok(ParsedLocalBook {
        title: fallback_title.to_string(),
        author,
        intro,
        chapters,
    })
}

fn parse_epub_file(path: &Path, fallback_title: &str) -> Result<ParsedLocalBook, String> {
    let file = File::open(path).map_err(|e| format!("无法打开 EPUB 文件: {}", e))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("EPUB 解压失败: {}", e))?;

    // 1. Read META-INF/container.xml to locate OPF path
    let container_xml = read_zip_string(&mut archive, "META-INF/container.xml")
        .unwrap_or_default();
    let opf_path = extract_attr_regex(&container_xml, r#"full-path\s*=\s*["']([^"']+)["']"#)
        .or_else(|| find_opf_in_zip(&mut archive))
        .ok_or_else(|| "无法在 EPUB 中找到 OPF 目录文件".to_string())?;

    let opf_dir = Path::new(&opf_path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let opf_content = read_zip_string(&mut archive, &opf_path)
        .map_err(|e| format!("读取 OPF 失败: {}", e))?;

    // Extract title & author from OPF metadata
    let title = extract_tag_text(&opf_content, "dc:title")
        .or_else(|| extract_tag_text(&opf_content, "title"))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_title.to_string());

    let author = extract_tag_text(&opf_content, "dc:creator")
        .or_else(|| extract_tag_text(&opf_content, "creator"))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "未知作者".to_string());

    let intro = extract_tag_text(&opf_content, "dc:description")
        .map(|s| strip_html_tags(&s))
        .unwrap_or_default();

    // Parse manifest items: id -> href
    let mut manifest: HashMap<String, String> = HashMap::new();
    let item_re = Regex::new(r"<item\b[^>]*>").unwrap();
    for m in item_re.find_iter(&opf_content) {
        let tag = m.as_str();
        if let (Some(id), Some(href)) = (
            extract_attr_regex(tag, r#"\bid\s*=\s*["']([^"']+)["']"#),
            extract_attr_regex(tag, r#"\bhref\s*=\s*["']([^"']+)["']"#),
        ) {
            let decoded_href = urlencoding::decode(&href)
                .map(|c| c.into_owned())
                .unwrap_or(href);
            manifest.insert(id, decoded_href);
        }
    }

    // Parse spine itemrefs
    let mut spine_hrefs: Vec<String> = Vec::new();
    let itemref_re = Regex::new(r"<itemref\b[^>]*>").unwrap();
    for m in itemref_re.find_iter(&opf_content) {
        let tag = m.as_str();
        if let Some(idref) = extract_attr_regex(tag, r#"\bidref\s*=\s*["']([^"']+)["']"#) {
            if let Some(href) = manifest.get(&idref) {
                spine_hrefs.push(href.clone());
            }
        }
    }

    let mut chapters = Vec::new();
    for (idx, href) in spine_hrefs.iter().enumerate() {
        let full_zip_path = if opf_dir.is_empty() {
            href.clone()
        } else {
            format!("{}/{}", opf_dir.trim_end_matches('/'), href.trim_start_matches('/'))
        };

        let html_str = match read_zip_string(&mut archive, &full_zip_path) {
            Ok(s) => s,
            Err(_) => continue,
        };

        let (ch_title, ch_text) = extract_epub_chapter_text(&html_str, idx + 1);
        if ch_text.trim().is_empty() {
            continue;
        }
        chapters.push(ParsedChapter {
            title: ch_title,
            content: ch_text,
        });
    }

    if chapters.is_empty() {
        return Err("未能从该 EPUB 文件中提取到正文内容".to_string());
    }

    Ok(ParsedLocalBook {
        title,
        author,
        intro,
        chapters,
    })
}

fn read_zip_string(archive: &mut ZipArchive<File>, name: &str) -> Result<String, String> {
    let mut entry = archive
        .by_name(name)
        .map_err(|e| format!("找不到条目 {}: {}", name, e))?;
    let mut buf = Vec::new();
    entry
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取条目失败: {}", e))?;
    Ok(decode_bytes_auto(&buf))
}

fn find_opf_in_zip(archive: &mut ZipArchive<File>) -> Option<String> {
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name().to_string();
            if name.ends_with(".opf") {
                return Some(name);
            }
        }
    }
    None
}

fn extract_attr_regex(text: &str, pattern: &str) -> Option<String> {
    let re = Regex::new(pattern).ok()?;
    re.captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

fn extract_tag_text(xml: &str, tag: &str) -> Option<String> {
    let pattern = format!(r"(?s)<{}[^>]*>(.*?)</{}>", regex::escape(tag), regex::escape(tag));
    let re = Regex::new(&pattern).ok()?;
    re.captures(xml)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
}

fn strip_html_tags(input: &str) -> String {
    let doc = Html::parse_fragment(input);
    doc.root_element().text().collect::<Vec<_>>().join(" ").trim().to_string()
}

fn extract_epub_chapter_text(html_str: &str, fallback_num: usize) -> (String, String) {
    let doc = Html::parse_document(html_str);

    // Try h1 -> h2 -> h3 -> title
    let mut title = String::new();
    for sel_str in ["h1", "h2", "h3", "title"] {
        if let Ok(sel) = Selector::parse(sel_str) {
            if let Some(el) = doc.select(&sel).next() {
                let t = el.text().collect::<Vec<_>>().join("").trim().to_string();
                if !t.is_empty() && t.chars().count() < 80 {
                    title = t;
                    break;
                }
            }
        }
    }
    if title.is_empty() {
        title = format!("第 {} 章", fallback_num);
    }

    let mut paragraphs = Vec::new();
    if let Ok(p_sel) = Selector::parse("body p, body div") {
        for el in doc.select(&p_sel) {
            // Skip container divs that wrap p tags to avoid duplication
            if el.value().name() == "div" {
                if let Ok(inner_p) = Selector::parse("p, div") {
                    if el.select(&inner_p).next().is_some() {
                        continue;
                    }
                }
            }
            let txt = el
                .text()
                .collect::<Vec<_>>()
                .join("")
                .trim()
                .trim_start_matches('\u{3000}')
                .trim()
                .to_string();
            if !txt.is_empty() {
                paragraphs.push(txt);
            }
        }
    }

    if paragraphs.is_empty() {
        if let Ok(body_sel) = Selector::parse("body") {
            if let Some(body) = doc.select(&body_sel).next() {
                let raw = body.text().collect::<Vec<_>>().join("\n");
                return (title, clean_paragraphs(&raw));
            }
        }
    }

    (title, paragraphs.join("\n\n"))
}
