// 多书源抓取引擎：支持书旗、中文维基文库、古登堡计划、OPDS、自定义 HTML 及 JSON API 书源
import * as cheerio from 'cheerio'
import iconv from 'iconv-lite'
import {
  cleanParagraphs,
  decodeBytesAuto,
  splitTxtChapters,
  type ParsedChapter,
} from './localParser.js'
import { evalRule } from './ruleEval.js'
import { fetchShuqiChapters, searchShuqi } from './shuqi.js'
import type {
  AggregateSearchResponse,
  BookSource,
  ChapterItem,
  SearchResult,
  SourceSearchStatus,
  SourceTestResult,
} from './types.js'

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 解析书源自定义请求头 JSON 并合并默认 User-Agent */
function buildHeaders(headersJson: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': DEFAULT_UA }
  if (!headersJson.trim()) return headers
  try {
    const parsed = JSON.parse(headersJson) as Record<string, unknown>
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') {
        headers[k] = v
      }
    }
  } catch {
    // 忽略非法 JSON 请求头，使用默认头继续请求
  }
  return headers
}

/** 按书源编码要求对搜索关键词执行 URL 编码（支持 GBK/GB2312/GB18030） */
export function encodeKeyword(keyword: string, charset: string): string {
  const lower = charset.toLowerCase()
  if (lower === 'gbk' || lower === 'gb2312' || lower === 'gb18030') {
    const buf = iconv.encode(keyword, 'gb18030')
    let out = ''
    for (const b of buf) {
      const isSafe =
        (b >= 0x30 && b <= 0x39) ||
        (b >= 0x41 && b <= 0x5a) ||
        (b >= 0x61 && b <= 0x7a) ||
        b === 0x2d ||
        b === 0x5f ||
        b === 0x2e ||
        b === 0x7e
      out += isSafe ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, '0')}`
    }
    return out
  }
  return encodeURIComponent(keyword)
}

/** 根据书源 charset 提示、HTTP Content-Type 及 HTML meta 自动解码字节流 */
export function decodeHttpBytes(bytes: Buffer, contentType: string, charsetHint: string): string {
  const hint = charsetHint.toLowerCase()
  if (hint === 'gbk' || hint === 'gb2312' || hint === 'gb18030') {
    return iconv.decode(bytes, 'gb18030')
  }
  if (hint === 'utf-8' || hint === 'utf8') {
    return bytes.toString('utf8')
  }

  const ctLower = contentType.toLowerCase()
  if (ctLower.includes('gbk') || ctLower.includes('gb2312') || ctLower.includes('gb18030')) {
    return iconv.decode(bytes, 'gb18030')
  }

  // 检查响应前 2KB 的 HTML meta charset 声明
  const head = bytes.subarray(0, Math.min(bytes.length, 2048)).toString('latin1').toLowerCase()
  if (
    head.includes('charset=gbk') ||
    head.includes('charset="gbk') ||
    head.includes('charset=gb2312') ||
    head.includes('charset="gb2312') ||
    head.includes('charset=gb18030')
  ) {
    return iconv.decode(bytes, 'gb18030')
  }

  return decodeBytesAuto(bytes)
}

/** 统一 HTTP 文本拉取方法，内置超时、POST 请求体类型判断与自动解码 */
async function fetchText(
  url: string,
  method: string,
  body: string | undefined,
  headersJson: string,
  charset: string,
): Promise<string> {
  const headers = buildHeaders(headersJson)
  const upperMethod = (method || 'GET').toUpperCase()
  const init: RequestInit = {
    method: upperMethod,
    headers,
    redirect: 'follow',
  }

  if (upperMethod === 'POST' && body !== undefined) {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = body.trimStart().startsWith('{')
        ? 'application/json; charset=utf-8'
        : 'application/x-www-form-urlencoded'
    }
    init.body = body
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 18000)
  try {
    const resp = await fetch(url, { ...init, signal: controller.signal })
    if (!resp.ok) {
      throw new Error(`HTTP 状态错误 ${resp.status}`)
    }
    const contentType = resp.headers.get('content-type') || ''
    const arrBuf = await resp.arrayBuffer()
    return decodeHttpBytes(Buffer.from(arrBuf), contentType, charset)
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('HTTP 状态错误')) {
      throw err
    }
    throw new Error(`网络请求失败 (${url}): ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    clearTimeout(timer)
  }
}

/** 将相对链接解析为完整 URL */
function resolveUrl(base: string, href: string): string {
  const trimmed = href.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  try {
    return new URL(trimmed, base).toString()
  } catch {
    return trimmed
  }
}

/**
 * 并发聚合搜索所有已启用书源
 */
export async function aggregateSearch(
  sources: BookSource[],
  keyword: string,
): Promise<AggregateSearchResponse> {
  const enabled = sources.filter((s) => s.enabled)
  const tasks = enabled.map(async (source) => {
    const start = Date.now()
    try {
      const items = await searchSingleSource(source, keyword)
      const status: SourceSearchStatus = {
        sourceId: source.id,
        sourceName: source.name,
        count: items.length,
        elapsedMs: Date.now() - start,
        error: null,
      }
      return { items, status }
    } catch (err) {
      const status: SourceSearchStatus = {
        sourceId: source.id,
        sourceName: source.name,
        count: 0,
        elapsedMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      }
      return { items: [] as SearchResult[], status }
    }
  })

  const settled = await Promise.all(tasks)
  const results: SearchResult[] = []
  const statuses: SourceSearchStatus[] = []
  for (const part of settled) {
    results.push(...part.items)
    statuses.push(part.status)
  }
  return { results, statuses }
}

/**
 * 测试单个书源的搜索规则可用性并返回前 6 条样例
 */
export async function testSingleSource(
  source: BookSource,
  keyword: string,
): Promise<SourceTestResult> {
  const kw = keyword.trim() || '红楼梦'
  const start = Date.now()
  try {
    const items = await searchSingleSource(source, kw)
    return {
      ok: items.length > 0,
      elapsedMs: Date.now() - start,
      count: items.length,
      sampleResults: items.slice(0, 6),
      message:
        items.length > 0
          ? `测试成功！共匹配到 ${items.length} 本书`
          : '请求成功但未匹配到任何书籍，请检查关键词或列表选择器',
    }
  } catch (err) {
    return {
      ok: false,
      elapsedMs: Date.now() - start,
      count: 0,
      sampleResults: [],
      message: `测试失败: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

/** 根据书源类型分发单书源搜索 */
async function searchSingleSource(source: BookSource, keyword: string): Promise<SearchResult[]> {
  switch (source.sourceType) {
    case 'shuqi':
      return searchShuqi(source, keyword)
    case 'wikisource':
      return searchWikisource(source, keyword)
    case 'gutendex':
      return searchGutendex(source, keyword)
    case 'opds':
      return searchOpds(source, keyword)
    case 'json_api':
      return searchJsonApi(source, keyword)
    default:
      return searchHtmlSource(source, keyword)
  }
}

// =========================================================================
// 1. 中文维基文库（MediaWiki 公开 API）
// =========================================================================

async function searchWikisource(source: BookSource, keyword: string): Promise<SearchResult[]> {
  const encoded = encodeURIComponent(keyword)
  const url = source.searchUrl.includes('{{key}}')
    ? source.searchUrl.replace('{{key}}', encoded)
    : `https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch=${encoded}&srnamespace=0&srlimit=15&format=json`

  const body = await fetchText(url, 'GET', undefined, source.headersJson, 'utf-8')
  const json = JSON.parse(body) as {
    query?: { search?: Array<{ title?: string; snippet?: string }> }
  }
  const arr = json.query?.search || []

  const results: SearchResult[] = []
  const seen = new Set<string>()
  for (const item of arr) {
    const rawTitle = (item.title || '').trim()
    if (!rawTitle) continue
    // 将子页面（如 紅樓夢/第001回）归并到根作品名
    const rootTitle = (rawTitle.split('/')[0] || rawTitle).trim()
    if (seen.has(rootTitle)) continue
    seen.add(rootTitle)

    const snippet = cheerio.load(item.snippet || '').text().trim()
    const pageUrl = `${source.baseUrl.replace(/\/+$/, '')}/wiki/${encodeURIComponent(rootTitle)}`
    results.push({
      sourceId: source.id,
      sourceName: source.name,
      title: rootTitle,
      author: '维基文库收录',
      bookUrl: `wikisource://${rootTitle}`,
      coverUrl: '',
      intro: snippet || `来源: ${pageUrl}`,
      latestChapter: '公版典籍 · 免费在线阅读',
    })
  }
  return results
}

async function fetchWikisourceChapters(
  source: BookSource,
  bookUrl: string,
): Promise<ChapterItem[]> {
  const title = bookUrl.replace(/^wikisource:\/\//, '')
  const prefix = `${title}/`
  const apiBase = `${source.baseUrl.replace(/\/+$/, '')}/w/api.php`

  const listUrl = `${apiBase}?action=query&list=allpages&apprefix=${encodeURIComponent(prefix)}&apnamespace=0&aplimit=200&format=json`
  const body = await fetchText(listUrl, 'GET', undefined, source.headersJson, 'utf-8')
  const json = JSON.parse(body) as { query?: { allpages?: Array<{ title?: string }> } }
  const pages = json.query?.allpages || []

  const chapters: ChapterItem[] = []
  for (const page of pages) {
    if (!page.title) continue
    const short = page.title.startsWith(prefix) ? page.title.slice(prefix.length).trim() : page.title
    chapters.push({
      index: chapters.length,
      title: short || page.title,
      url: `wikisource-page://${page.title}`,
      vip: false,
    })
  }

  // 若无子页面前缀索引，则尝试解析根页面内链，否则将根页面作为单章
  if (chapters.length === 0) {
    const parseUrl = `${apiBase}?action=parse&page=${encodeURIComponent(title)}&prop=links&format=json`
    try {
      const resp = await fetchText(parseUrl, 'GET', undefined, source.headersJson, 'utf-8')
      const parsed = JSON.parse(resp) as {
        parse?: { links?: Array<{ ns?: number; exists?: string; '*'?: string }> }
      }
      for (const l of parsed.parse?.links || []) {
        const linkTitle = l['*'] || ''
        if (l.ns === 0 && l.exists !== undefined && linkTitle.startsWith(prefix)) {
          chapters.push({
            index: chapters.length,
            title: linkTitle.slice(prefix.length) || linkTitle,
            url: `wikisource-page://${linkTitle}`,
            vip: false,
          })
        }
      }
    } catch {
      // 忽略内链回退失败
    }
  }

  if (chapters.length === 0) {
    chapters.push({
      index: 0,
      title,
      url: `wikisource-page://${title}`,
      vip: false,
    })
  }
  return chapters
}

async function fetchWikisourceContent(source: BookSource, chapterUrl: string): Promise<string> {
  const pageTitle = chapterUrl
    .replace(/^wikisource-page:\/\//, '')
    .replace(/^wikisource:\/\//, '')
  const url = `${source.baseUrl.replace(/\/+$/, '')}/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&prop=text&disableeditsection=1&format=json`
  const body = await fetchText(url, 'GET', undefined, source.headersJson, 'utf-8')
  const json = JSON.parse(body) as { parse?: { text?: { '*'?: string } } }
  const html = json.parse?.text?.['*']
  if (!html) {
    throw new Error('未能获取维基文库页面正文')
  }

  const $ = cheerio.load(html)
  // 移除导航栏、版权框与编辑标记等非正文元素
  $(
    '.headertemplate, .navbox, .toc, .sisterproject, .licenseContainer, .mw-editsection',
  ).remove()

  const lines: string[] = []
  $('p, dd, li, h2, h3, .poem').each((_, el) => {
    const txt = $(el).text().trim()
    if (txt.length > 1) lines.push(txt)
  })
  if (lines.length === 0) {
    return cleanParagraphs($.text())
  }
  return lines.join('\n\n')
}

// =========================================================================
// 2. 古登堡计划（Gutendex 公开 API）
// =========================================================================

async function searchGutendex(source: BookSource, keyword: string): Promise<SearchResult[]> {
  const encoded = encodeURIComponent(keyword)
  const url = source.searchUrl.includes('{{key}}')
    ? source.searchUrl.replace('{{key}}', encoded)
    : `https://gutendex.com/books?search=${encoded}`

  const body = await fetchText(url, 'GET', undefined, source.headersJson, 'utf-8')
  const json = JSON.parse(body) as {
    results?: Array<{
      title?: string
      authors?: Array<{ name?: string }>
      formats?: Record<string, string>
      subjects?: string[]
    }>
  }

  const results: SearchResult[] = []
  for (const item of (json.results || []).slice(0, 15)) {
    const title = (item.title || '').trim()
    const formats = item.formats || {}
    const txtUrl =
      formats['text/plain; charset=utf-8'] ||
      formats['text/plain; charset=us-ascii'] ||
      formats['text/plain']
    if (!title || !txtUrl) continue

    results.push({
      sourceId: source.id,
      sourceName: source.name,
      title,
      author: item.authors?.[0]?.name || '公版作者',
      bookUrl: txtUrl,
      coverUrl: formats['image/jpeg'] || '',
      intro: (item.subjects || []).slice(0, 2).join(' · '),
      latestChapter: '全本纯文本 · 自动分章',
    })
  }
  return results
}

/** 下载全本纯文本（用于 Gutendex / OPDS）并按章节自动切分 */
export async function downloadAndSplitFullText(
  source: BookSource,
  bookUrl: string,
): Promise<ParsedChapter[]> {
  const raw = await fetchText(bookUrl, 'GET', undefined, source.headersJson, 'auto')
  return splitTxtChapters(raw)
}

// =========================================================================
// 3. OPDS Atom 书库
// =========================================================================

async function searchOpds(source: BookSource, keyword: string): Promise<SearchResult[]> {
  const encoded = encodeKeyword(keyword, source.charset)
  const url = source.searchUrl.replace('{{key}}', encoded)
  const xml = await fetchText(url, 'GET', undefined, source.headersJson, source.charset)
  const $ = cheerio.load(xml, { xmlMode: true })

  const results: SearchResult[] = []
  $('entry')
    .slice(0, 25)
    .each((_, entry) => {
      const $entry = $(entry)
      const title = $entry.find('title').first().text().trim()
      if (!title) return
      const author = $entry.find('author name').first().text().trim() || 'OPDS 书库'
      const intro = $entry.find('summary, content').first().text().trim()
      let bookUrl = ''
      let coverUrl = ''
      $entry.find('link').each((__, link) => {
        const rel = $(link).attr('rel') || ''
        const href = $(link).attr('href') || ''
        const typ = $(link).attr('type') || ''
        if (rel.includes('image') || rel.includes('thumbnail')) {
          if (!coverUrl) coverUrl = resolveUrl(source.baseUrl, href)
        } else if (typ.includes('text/plain') || rel.includes('acquisition') || !bookUrl) {
          bookUrl = resolveUrl(source.baseUrl, href)
        }
      })
      if (bookUrl) {
        results.push({
          sourceId: source.id,
          sourceName: source.name,
          title,
          author,
          bookUrl,
          coverUrl,
          intro,
          latestChapter: 'OPDS 书库',
        })
      }
    })
  return results
}

// =========================================================================
// 4. 通用自定义 HTML 书源（CSS 选择器 + GBK/UTF-8）
// =========================================================================

async function searchHtmlSource(source: BookSource, keyword: string): Promise<SearchResult[]> {
  if (!source.searchUrl.trim()) {
    throw new Error('书源未配置搜索地址 (searchUrl)')
  }
  const encoded = encodeKeyword(keyword, source.charset)
  const url = source.searchUrl.replace('{{key}}', encoded)
  const body =
    source.searchMethod.toUpperCase() === 'POST'
      ? source.searchBody.replace('{{key}}', encoded)
      : undefined

  const html = await fetchText(url, source.searchMethod, body, source.headersJson, source.charset)
  return parseHtmlSearchResults(html, url, source)
}

/** 解析自定义 HTML 书源的搜索结果列表 */
export function parseHtmlSearchResults(
  htmlStr: string,
  pageUrl: string,
  source: BookSource,
): SearchResult[] {
  const $ = cheerio.load(htmlStr)
  const listSel = source.ruleSearchList.trim()
  if (!listSel) {
    throw new Error('书源未配置搜索列表选择器 (ruleSearchList)')
  }

  const base = source.baseUrl.trim() || pageUrl
  const results: SearchResult[] = []
  $(listSel)
    .slice(0, 30)
    .each((_, el) => {
      const $item = $(el)
      const title = evalRule($, $item, source.ruleSearchName)
      const rawUrl = evalRule($, $item, source.ruleSearchUrl)
      if (!title || !rawUrl) return

      results.push({
        sourceId: source.id,
        sourceName: source.name,
        title,
        author: evalRule($, $item, source.ruleSearchAuthor) || '未知作者',
        bookUrl: resolveUrl(base, rawUrl),
        coverUrl: resolveUrl(base, evalRule($, $item, source.ruleSearchCover)),
        intro: evalRule($, $item, source.ruleSearchIntro),
        latestChapter: evalRule($, $item, source.ruleSearchLatest),
      })
    })
  return results
}

// =========================================================================
// 5. 通用 JSON API 书源
// =========================================================================

function getJsonPath(val: unknown, path: string): unknown {
  const trimmed = path.trim().replace(/^\$\./, '').replace(/^\./, '')
  if (!trimmed) return val
  let cur: unknown = val
  for (const seg of trimmed.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    if (Array.isArray(cur)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx)) return undefined
      cur = cur[idx]
    } else {
      cur = (cur as Record<string, unknown>)[seg]
    }
  }
  return cur
}

function getJsonString(val: unknown, path: string): string {
  const found = getJsonPath(val, path)
  if (typeof found === 'string') return found.trim()
  if (typeof found === 'number') return String(found)
  return ''
}

async function searchJsonApi(source: BookSource, keyword: string): Promise<SearchResult[]> {
  const encoded = encodeKeyword(keyword, source.charset)
  const url = source.searchUrl.replace('{{key}}', encoded)
  const body =
    source.searchMethod.toUpperCase() === 'POST'
      ? source.searchBody.replace('{{key}}', encoded)
      : undefined

  const text = await fetchText(url, source.searchMethod, body, source.headersJson, source.charset)
  const json = JSON.parse(text) as unknown
  const list = getJsonPath(json, source.ruleSearchList)
  if (!Array.isArray(list)) return []

  const results: SearchResult[] = []
  for (const item of list.slice(0, 30)) {
    const title = getJsonString(item, source.ruleSearchName)
    const rawUrl = getJsonString(item, source.ruleSearchUrl)
    if (!title || !rawUrl) continue
    results.push({
      sourceId: source.id,
      sourceName: source.name,
      title,
      author: getJsonString(item, source.ruleSearchAuthor),
      bookUrl: resolveUrl(source.baseUrl, rawUrl),
      coverUrl: resolveUrl(source.baseUrl, getJsonString(item, source.ruleSearchCover)),
      intro: getJsonString(item, source.ruleSearchIntro),
      latestChapter: getJsonString(item, source.ruleSearchLatest),
    })
  }
  return results
}

// =========================================================================
// 目录与正文拉取
// =========================================================================

/** 拉取在线书籍章节目录（按书源类型分发） */
export async function fetchOnlineChapters(
  source: BookSource,
  bookUrl: string,
): Promise<ChapterItem[]> {
  if (source.sourceType === 'shuqi') {
    return fetchShuqiChapters(bookUrl)
  }
  if (source.sourceType === 'wikisource') {
    return fetchWikisourceChapters(source, bookUrl)
  }
  if (source.sourceType === 'json_api') {
    const text = await fetchText(bookUrl, 'GET', undefined, source.headersJson, source.charset)
    const json = JSON.parse(text) as unknown
    const list = getJsonPath(json, source.ruleTocList)
    if (!Array.isArray(list)) return []
    const chapters: ChapterItem[] = []
    for (const item of list) {
      const title = getJsonString(item, source.ruleTocTitle)
      const link = resolveUrl(bookUrl, getJsonString(item, source.ruleTocLink))
      if (title && link) {
        chapters.push({ index: chapters.length, title, url: link, vip: false })
      }
    }
    return chapters
  }

  // 通用 HTML 书源：支持详情页跳转到独立目录页（ruleTocUrl）
  let tocPageUrl = bookUrl
  let htmlForToc = await fetchText(tocPageUrl, 'GET', undefined, source.headersJson, source.charset)
  if (source.ruleTocUrl.trim()) {
    const $first = cheerio.load(htmlForToc)
    const nextHref = evalRule($first, $first.root(), source.ruleTocUrl)
    if (nextHref) {
      const resolved = resolveUrl(tocPageUrl, nextHref)
      if (resolved && resolved !== tocPageUrl) {
        tocPageUrl = resolved
        htmlForToc = await fetchText(tocPageUrl, 'GET', undefined, source.headersJson, source.charset)
      }
    }
  }
  return parseHtmlToc(htmlForToc, tocPageUrl, source)
}

/** 解析通用 HTML 目录页 */
export function parseHtmlToc(htmlStr: string, pageUrl: string, source: BookSource): ChapterItem[] {
  const $ = cheerio.load(htmlStr)
  const listSel = source.ruleTocList.trim()
  if (!listSel) {
    throw new Error('书源未配置目录列表选择器 (ruleTocList)')
  }

  const chapters: ChapterItem[] = []
  $(listSel).each((_, el) => {
    const $el = $(el)
    const title = source.ruleTocTitle.trim()
      ? evalRule($, $el, source.ruleTocTitle)
      : $el.text().trim()
    const rawLink = source.ruleTocLink.trim()
      ? evalRule($, $el, source.ruleTocLink)
      : ($el.attr('href') || '').trim()
    if (!title || !rawLink) return

    chapters.push({
      index: chapters.length,
      title,
      url: resolveUrl(pageUrl, rawLink),
      vip: false,
    })
  })
  return chapters
}

/** 拉取在线章节正文（不含书旗，书旗由 shuqi.ts 独立处理） */
export async function fetchOnlineChapterContent(
  source: BookSource,
  chapterUrl: string,
): Promise<string> {
  if (source.sourceType === 'wikisource') {
    return fetchWikisourceContent(source, chapterUrl)
  }
  if (source.sourceType === 'json_api') {
    const text = await fetchText(chapterUrl, 'GET', undefined, source.headersJson, source.charset)
    const json = JSON.parse(text) as unknown
    const raw = getJsonString(json, source.ruleContent)
    return applyContentReplacements(cleanParagraphs(raw), source.ruleContentReplace)
  }

  const html = await fetchText(chapterUrl, 'GET', undefined, source.headersJson, source.charset)
  return parseHtmlContent(html, source)
}

/** 从 HTML 正文容器中提取清洗后的纯文本段落并应用正则替换规则 */
export function parseHtmlContent(htmlStr: string, source: BookSource): string {
  const $ = cheerio.load(htmlStr)
  const selectorPart = (source.ruleContent.trim().split('@')[0] || '').trim()
  if (!selectorPart) {
    throw new Error('书源未配置正文选择器 (ruleContent)')
  }

  const chunks: string[] = []
  $(selectorPart).each((_, el) => {
    const inner = $(el).html() || ''
    chunks.push(htmlToCleanText(inner))
  })
  const combined = chunks.join('\n\n')
  if (!combined.trim()) {
    throw new Error('未能按当前正文选择器提取到文字内容')
  }
  return applyContentReplacements(combined, source.ruleContentReplace)
}

/** 将 HTML 片段转为纯文本段落（去除脚本样式并保留块级换行） */
function htmlToCleanText(innerHtml: string): string {
  const noScript = innerHtml.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
  const withBreaks = noScript.replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/h[1-6]>/gi, '\n')
  const text = cheerio.load(`<div>${withBreaks}</div>`)('div').text()
  return cleanParagraphs(text.replace(/\u00a0/g, ' '))
}

/** 按行执行书源配置的广告/水印正则清理规则 */
export function applyContentReplacements(content: string, replaceRules: string): string {
  let out = content
  for (const line of replaceRules.split('\n')) {
    const pat = line.trim()
    if (!pat) continue
    try {
      out = out.replace(new RegExp(pat, 'g'), '')
    } catch {
      // 忽略无效正则
    }
  }
  return cleanParagraphs(out)
}
