// 本地电子书解析器：支持 TXT / MD / EPUB 自动编码识别与智能分章
import AdmZip from 'adm-zip'
import * as cheerio from 'cheerio'
import iconv from 'iconv-lite'
import { existsSync, readFileSync } from 'node:fs'
import { extname, basename, dirname } from 'node:path'

/** 解析后的单章数据 */
export interface ParsedChapter {
  title: string
  content: string
}

/** 解析后的本地书籍完整数据 */
export interface ParsedLocalBook {
  title: string
  author: string
  intro: string
  chapters: ParsedChapter[]
}

// 常见中英文章节标题正则（与主工程 Rust local_parser.rs 保持一致）
const CHAPTER_HEADING_RE =
  /^[ \t\u3000]*(第[零〇一二三四五六七八九十百千万两0-9]{1,9}[章节回卷集部篇节][^\n]{0,45}|(?:楔子|序章|序言|引言|前言|后记|尾声|番外[^\n]{0,30})|Chapter\s+\d+[^\n]{0,50}|CHAPTER\s+\d+[^\n]{0,50}|卷[零一二三四五六七八九十百千万0-9]+[^\n]{0,35})[ \t]*$/gm

/**
 * 自动识别字节流编码并解码为字符串（支持 UTF-8 BOM、UTF-16LE/BE、纯 UTF-8 及 GB18030/GBK）
 */
export function decodeBytesAuto(bytes: Buffer): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString('utf8')
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return iconv.decode(bytes.subarray(2), 'utf16-le')
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return iconv.decode(bytes.subarray(2), 'utf16-be')
  }
  // 严格 UTF-8 校验失败时回退至 GB18030（兼容绝大多数中文老旧 TXT）
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return iconv.decode(bytes, 'gb18030')
  }
}

/**
 * 清理段落空白与全角缩进，统一为双换行分隔段落
 */
export function cleanParagraphs(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.trim().replace(/^\u3000+/, '').trim())
    .filter((line) => line.length > 0)
    .join('\n\n')
}

/**
 * 将纯文本按常见章节标题自动切分；未命中足够标题时按约 4000 字自然段分节
 */
export function splitTxtChapters(rawText: string): ParsedChapter[] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const matches: Array<{ start: number; end: number; title: string }> = []

  CHAPTER_HEADING_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CHAPTER_HEADING_RE.exec(normalized)) !== null) {
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      title: m[0].trim(),
    })
  }

  // 至少识别到 2 个章节标题才按标题切分，避免正文偶发匹配误切
  if (matches.length >= 2) {
    const chapters: ParsedChapter[] = []
    const preface = normalized.slice(0, matches[0].start).trim()
    if (preface.length > 80) {
      chapters.push({
        title: '序言 / 简介',
        content: cleanParagraphs(preface),
      })
    }

    for (let i = 0; i < matches.length; i++) {
      const title = matches[i].title
      const start = matches[i].end
      const end = i + 1 < matches.length ? matches[i + 1].start : normalized.length
      const body = normalized.slice(start, end).trim()
      if (body.length > 0 || i === matches.length - 1) {
        chapters.push({
          title,
          content: cleanParagraphs(body),
        })
      }
    }

    if (chapters.length > 0) {
      return chapters
    }
  }

  // 无明显章节标题时，按自然段边界每 ~4000 字切分为一节
  const chapters: ParsedChapter[] = []
  let currentLines: string[] = []
  let charCount = 0
  let idx = 1

  for (const line of normalized.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    currentLines.push(trimmed)
    charCount += trimmed.length

    if (charCount >= 4000) {
      chapters.push({
        title: `第 ${idx} 节`,
        content: currentLines.join('\n\n'),
      })
      currentLines = []
      charCount = 0
      idx += 1
    }
  }

  if (currentLines.length > 0) {
    chapters.push({
      title: idx === 1 ? '正文' : `第 ${idx} 节`,
      content: currentLines.join('\n\n'),
    })
  }

  if (chapters.length === 0) {
    chapters.push({
      title: '正文',
      content: '（本书内容为空）',
    })
  }

  return chapters
}

/**
 * 解析本地 TXT / MD / EPUB 文件，返回书名、作者、简介与完整章节列表
 */
export function parseLocalFile(filePath: string): ParsedLocalBook {
  if (!existsSync(filePath)) {
    throw new Error(`文件不存在: ${filePath}`)
  }

  const ext = extname(filePath).toLowerCase().replace(/^\./, '')
  const fallbackTitle = basename(filePath, extname(filePath)) || '未命名书籍'

  if (ext === 'txt' || ext === 'md') {
    return parseTxtFile(filePath, fallbackTitle)
  }
  if (ext === 'epub') {
    return parseEpubFile(filePath, fallbackTitle)
  }

  throw new Error(`暂不支持该文件格式 (.${ext})，请导入 TXT、EPUB 或 MD 文件`)
}

/**
 * 解析纯文本/Markdown 书籍并尝试从开头 500 字提取作者信息
 */
function parseTxtFile(filePath: string, fallbackTitle: string): ParsedLocalBook {
  const bytes = readFileSync(filePath)
  const text = decodeBytesAuto(bytes)
  const chapters = splitTxtChapters(text)

  const head = text.slice(0, 500)
  const authorMatch = head.match(/(?:作者|Author)[：:\s]+([^\n\r]{1,30})/m)
  const author = authorMatch?.[1]?.trim() || '本地导入'
  const intro = chapters[0]?.content.slice(0, 120) || ''

  return {
    title: fallbackTitle,
    author,
    intro,
    chapters,
  }
}

/**
 * 解压并解析 EPUB 电子书（读取 container.xml -> OPF manifest/spine -> XHTML 章节）
 */
function parseEpubFile(filePath: string, fallbackTitle: string): ParsedLocalBook {
  let zip: AdmZip
  try {
    zip = new AdmZip(filePath)
  } catch (err) {
    throw new Error(`EPUB 解压失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  const containerXml = readZipText(zip, 'META-INF/container.xml') || ''
  const opfPath =
    extractAttr(containerXml, /full-path\s*=\s*["']([^"']+)["']/i) || findOpfInZip(zip)

  if (!opfPath) {
    throw new Error('无法在 EPUB 中找到 OPF 目录文件')
  }

  const opfDir = dirname(opfPath) === '.' ? '' : dirname(opfPath)
  const opfContent = readZipText(zip, opfPath)
  if (!opfContent) {
    throw new Error(`读取 OPF 失败: ${opfPath}`)
  }

  const title =
    extractXmlTagText(opfContent, 'dc:title') ||
    extractXmlTagText(opfContent, 'title') ||
    fallbackTitle
  const author =
    extractXmlTagText(opfContent, 'dc:creator') ||
    extractXmlTagText(opfContent, 'creator') ||
    '未知作者'
  const rawIntro = extractXmlTagText(opfContent, 'dc:description') || ''
  const intro = rawIntro ? cheerio.load(rawIntro).text().trim() : ''

  // 解析 manifest 中的 id -> href 映射
  const manifest = new Map<string, string>()
  const itemMatches = opfContent.match(/<item\b[^>]*>/gi) || []
  for (const tag of itemMatches) {
    const id = extractAttr(tag, /\bid\s*=\s*["']([^"']+)["']/i)
    const href = extractAttr(tag, /\bhref\s*=\s*["']([^"']+)["']/i)
    if (id && href) {
      let decodedHref = href
      try {
        decodedHref = decodeURIComponent(href)
      } catch {
        // 保留原始 href
      }
      manifest.set(id, decodedHref)
    }
  }

  // 按 spine 阅读顺序提取章节 HTML 路径
  const spineHrefs: string[] = []
  const itemrefMatches = opfContent.match(/<itemref\b[^>]*>/gi) || []
  for (const tag of itemrefMatches) {
    const idref = extractAttr(tag, /\bidref\s*=\s*["']([^"']+)["']/i)
    if (idref && manifest.has(idref)) {
      spineHrefs.push(manifest.get(idref)!)
    }
  }

  const chapters: ParsedChapter[] = []
  spineHrefs.forEach((href, idx) => {
    const cleanHref = href.split('#')[0]
    const fullZipPath = opfDir
      ? `${opfDir.replace(/\/+$/, '')}/${cleanHref.replace(/^\/+/, '')}`
      : cleanHref.replace(/^\/+/, '')
    const htmlStr = readZipText(zip, fullZipPath)
    if (!htmlStr) return

    const { title: chTitle, content: chText } = extractEpubChapterText(htmlStr, idx + 1)
    if (!chText.trim()) return
    chapters.push({ title: chTitle, content: chText })
  })

  if (chapters.length === 0) {
    throw new Error('未能从该 EPUB 文件中提取到正文内容')
  }

  return { title, author, intro, chapters }
}

/** 从 ZIP 归档中读取指定条目并自动解码为文本 */
function readZipText(zip: AdmZip, entryName: string): string | null {
  const entry = zip.getEntry(entryName)
  if (!entry) return null
  return decodeBytesAuto(entry.getData())
}

/** 当 container.xml 缺失时兜底查找归档内的 .opf 文件 */
function findOpfInZip(zip: AdmZip): string | null {
  const found = zip.getEntries().find((e) => e.entryName.endsWith('.opf'))
  return found ? found.entryName : null
}

/** 正则提取单个 XML 属性值 */
function extractAttr(text: string, regex: RegExp): string | null {
  const m = text.match(regex)
  return m?.[1]?.trim() || null
}

/** 正则提取指定 XML 标签的纯文本值 */
function extractXmlTagText(xml: string, tag: string): string | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i')
  const m = xml.match(re)
  return m?.[1]?.trim() || null
}

/**
 * 从 EPUB 单章 XHTML 中提取章节标题和正文段落（跳过包裹 p/div 的容器节点防重复）
 */
function extractEpubChapterText(htmlStr: string, fallbackNum: number): ParsedChapter {
  const $ = cheerio.load(htmlStr)

  let title = ''
  for (const sel of ['h1', 'h2', 'h3', 'title']) {
    const candidate = $(sel).first().text().trim()
    if (candidate && candidate.length < 80) {
      title = candidate
      break
    }
  }
  if (!title) {
    title = `第 ${fallbackNum} 章`
  }

  const paragraphs: string[] = []
  $('body p, body div').each((_, elem) => {
    const $el = $(elem)
    if (elem.tagName?.toLowerCase() === 'div' && $el.find('p, div').length > 0) {
      return
    }
    const txt = $el.text().trim().replace(/^\u3000+/, '').trim()
    if (txt) {
      paragraphs.push(txt)
    }
  })

  if (paragraphs.length === 0) {
    const rawBody = $('body').text()
    return { title, content: cleanParagraphs(rawBody) }
  }

  return { title, content: paragraphs.join('\n\n') }
}
