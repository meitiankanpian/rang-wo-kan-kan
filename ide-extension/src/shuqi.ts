// 书旗内置书源：支持官网推荐、搜索、目录（含 VIP 标识）及免费章节正文获取
import * as cheerio from 'cheerio'
import { cleanParagraphs } from './localParser.js'
import { evalRule } from './ruleEval.js'
import { SHUQI_ID, type BookSource, type ChapterItem, type SearchResult } from './types.js'

const SHUQI_BASE = 'https://www.shuqi.com'
const SHUQI_SEARCH = 'https://www.shuqi.com/search?keyword={{key}}'
const SHUQI_UA = 'RangWoKanKan/1.2.0 (VSCode)'

// 免费章正文异常提示黑名单（防止登录提示或占位文案误存为正文）
const PAYWALL_MARKERS = [
  '请先登录',
  '订阅本章',
  '购买本章',
  '下载书旗小说看全本',
  '加载中...',
]

/** 构造内置书旗书源默认配置 */
export function createShuqiSource(createdAt: number): BookSource {
  return {
    id: SHUQI_ID,
    sourceType: 'shuqi',
    name: '书旗小说',
    groupName: '内置网文',
    baseUrl: SHUQI_BASE,
    enabled: true,
    charset: 'utf-8',
    searchUrl: SHUQI_SEARCH,
    searchMethod: 'GET',
    searchBody: '',
    ruleSearchList: '',
    ruleSearchName: '',
    ruleSearchAuthor: '',
    ruleSearchUrl: '',
    ruleSearchCover: '',
    ruleSearchIntro: '',
    ruleSearchLatest: '',
    ruleTocUrl: '',
    ruleTocList: '',
    ruleTocTitle: '',
    ruleTocLink: '',
    ruleContent: '',
    ruleContentReplace: '',
    headersJson: '',
    createdAt,
  }
}

/** 校验是否为合法数字 ID（最长 20 位纯数字） */
function isNumericId(s: string): boolean {
  return /^\d{1,20}$/.test(s)
}

/** 从书旗书籍链接中安全提取数字书籍 ID */
export function extractShuqiBookId(link: string): string | null {
  let path = link.trim()
  if (path.startsWith(SHUQI_BASE)) {
    path = path.slice(SHUQI_BASE.length)
  } else if (path.startsWith('https://t.shuqi.com')) {
    path = path.slice('https://t.shuqi.com'.length)
  }
  const cleanPath = path.split(/[?#]/)[0] || ''
  const m = cleanPath.match(/^\/book\/(\d{1,20})\.html$/)
  return m ? m[1] : null
}

/** 构造书旗官方书籍详情链接 */
function buildBookUrl(bookId: string): string {
  return `${SHUQI_BASE}/book/${bookId}.html`
}

/** 构造书旗官方章节阅读链接 */
function buildChapterUrl(bookId: string, chapterId: string): string {
  return `https://t.shuqi.com/reader/${bookId}/?forceChapterId=${chapterId}`
}

/** 解析并校验书旗阅读器链接，提取 bookId 与 chapterId */
export function parseShuqiReaderUrl(link: string): { bookId: string; chapterId: string; url: string } {
  const invalid = '无效的书旗章节地址'
  const prefix = 'https://t.shuqi.com/reader/'
  if (!link.startsWith(prefix)) {
    throw new Error(invalid)
  }
  const rest = link.slice(prefix.length)
  const sep = '/?forceChapterId='
  const idx = rest.indexOf(sep)
  if (idx < 0) {
    throw new Error(invalid)
  }
  const bookId = rest.slice(0, idx)
  const chapterId = rest.slice(idx + sep.length)
  if (!isNumericId(bookId) || !isNumericId(chapterId)) {
    throw new Error(invalid)
  }
  return { bookId, chapterId, url: buildChapterUrl(bookId, chapterId) }
}

/**
 * 校验并重建官方外链，只允许由合法数字 ID 重建的书旗官方页面跳出 IDE
 */
export function validateOfficialShuqiUrl(link: string): string {
  const bookId = extractShuqiBookId(link)
  if (bookId) {
    return buildBookUrl(bookId)
  }
  return parseShuqiReaderUrl(link).url
}

/** 发送书旗网页 GET 请求 */
async function shuqiGet(url: string, extraHeaders?: Record<string, string>): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 16000)
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': SHUQI_UA,
        ...extraHeaders,
      },
      signal: controller.signal,
    })
    if (resp.status === 429) {
      throw new Error('书旗暂时限制了访问频率，请稍后再试。')
    }
    if (!resp.ok) {
      throw new Error(`书旗返回 ${resp.status}，请稍后再试。`)
    }
    return await resp.text()
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('书旗')) {
      throw err
    }
    throw new Error('连接书旗失败，请检查网络后重试。')
  } finally {
    clearTimeout(timer)
  }
}

/** 获取书旗首页推荐书籍列表 */
export async function shuqiRecommendations(source: BookSource): Promise<SearchResult[]> {
  const html = await shuqiGet(SHUQI_BASE)
  const books = parseShuqiBooks(
    html,
    source,
    '.book-container .book-first-card, .book-container .book-card',
    null,
  )
  if (books.length === 0) {
    throw new Error('暂时无法加载书旗推荐，可以直接搜书。')
  }
  return books
}

/** 搜索书旗书籍（同时支持直接粘贴书旗书籍链接） */
export async function searchShuqi(source: BookSource, keyword: string): Promise<SearchResult[]> {
  const direct = extractShuqiBookId(keyword)
  const url = direct
    ? buildBookUrl(direct)
    : SHUQI_SEARCH.replace('{{key}}', encodeURIComponent(keyword))
  const html = await shuqiGet(url)
  return parseShuqiSearchHtml(html, source, direct)
}

/** 解析书旗搜索结果页或书籍直达页 HTML */
export function parseShuqiSearchHtml(
  html: string,
  source: BookSource,
  direct: string | null,
): SearchResult[] {
  const selector = direct ? '.infoarea' : '.matchbook, .searchlist-main > ul > li'
  const results = parseShuqiBooks(html, source, selector, direct)
  if (results.length === 0 && (direct || !html.includes('搜索结果'))) {
    throw new Error('书旗未返回可识别的书籍信息，请稍后重试。')
  }
  return results
}

/** 提取书旗列表/卡片中的书籍元数据并过滤站外链接 */
function parseShuqiBooks(
  html: string,
  source: BookSource,
  selector: string,
  direct: string | null,
): SearchResult[] {
  const $ = cheerio.load(html)
  const seen = new Set<string>()
  const results: SearchResult[] = []

  $(selector).each((_, row) => {
    const $row = $(row)
    const link = evalRule(
      $,
      $row,
      'a.bname@href||a.ellipsis@href||a.book-cover@href||a.book-name@href',
    )
    const id = direct || extractShuqiBookId(link)
    if (!id) return

    const title = evalRule($, $row, '.bname||a.ellipsis||a.book-name')
    if (!title || seen.has(id)) return
    seen.add(id)

    const rawAuthor = evalRule($, $row, '.bauthor a||.bauthor||.book-autor||.author-name')
    const rawCover = evalRule(
      $,
      $row,
      'img.cover@src||.cover img@src||.book-cover img@src||.cover-img img@src||.cover-first-img img@src',
    )

    // 仅允许书旗官方图片域名作为封面地址
    let coverUrl = ''
    if (rawCover) {
      try {
        const resolved = new URL(rawCover, SHUQI_BASE)
        if (
          (resolved.protocol === 'https:' || resolved.protocol === 'http:') &&
          (resolved.hostname.endsWith('.11222.cn') || resolved.hostname.endsWith('.shuqi.com'))
        ) {
          coverUrl = resolved.toString().replace(/^http:\/\//, 'https://')
        }
      } catch {
        coverUrl = ''
      }
    }

    const infoParts: string[] = []
    $row
      .find('.lastchapter li, .category, .book-class')
      .slice(0, 3)
      .each((__, infoEl) => {
        const t = $(infoEl).text().trim()
        if (t) infoParts.push(t)
      })

    results.push({
      sourceId: source.id,
      sourceName: source.name,
      title,
      author: rawAuthor.replace(/^作者：/, '').trim(),
      bookUrl: buildBookUrl(id),
      coverUrl,
      intro: evalRule($, $row, '.js-showDesc@data-text||.bookDesc||.book-newc||.book-desc'),
      latestChapter: infoParts.join(' · '),
    })
  })

  return results
}

/** 拉取书旗书籍章节目录 */
export async function fetchShuqiChapters(bookUrl: string): Promise<ChapterItem[]> {
  const bookId = extractShuqiBookId(bookUrl)
  if (!bookId) {
    throw new Error('书旗书籍地址不正确')
  }
  const html = await shuqiGet(`${SHUQI_BASE}/chapter?bid=${bookId}`)
  return parseShuqiChaptersHtml(html, bookId)
}

/** 解析书旗目录页 HTML，标记 VIP 章节并去除重复项 */
export function parseShuqiChaptersHtml(html: string, bookId: string): ChapterItem[] {
  const $ = cheerio.load(html)
  const seen = new Set<string>()
  const chapters: ChapterItem[] = []

  $('.chapterul a[href]').each((_, elem) => {
    const $el = $(elem)
    const href = $el.attr('href') || ''
    let parsed: URL
    try {
      parsed = new URL(href, SHUQI_BASE)
    } catch {
      return
    }
    if (parsed.origin !== SHUQI_BASE || parsed.pathname !== '/reader') return
    if (parsed.searchParams.get('bid') !== bookId) return
    const cid = parsed.searchParams.get('cid') || ''
    if (!isNumericId(cid) || seen.has(cid)) return

    // 仅提取直接文本节点，避免把 <i class="vip-tag">VIP</i> 拼进章节名
    let directText = ''
    for (const node of elem.children) {
      if (node.type === 'text' && 'data' in node) {
        directText += String(node.data)
      }
    }
    let title = directText.trim()
    const dotIdx = title.indexOf('.')
    if (dotIdx > 0 && isNumericId(title.slice(0, dotIdx))) {
      title = title.slice(dotIdx + 1).trim()
    }
    if (!title) return

    seen.add(cid)
    chapters.push({
      index: chapters.length,
      title,
      url: buildChapterUrl(bookId, cid),
      vip: $el.find('.vip-tag').length > 0,
    })
  })

  if (chapters.length === 0) {
    throw new Error('书旗未提供可用目录，可以在书旗查看这本书。')
  }
  return chapters
}

/** 对书旗免费章接口返回的 ROT13 + Base64 文本进行解码并清洗段落 */
export function decodeShuqiFreeContent(encoded: string): string {
  const rot13 = encoded.replace(/[A-Za-z]/g, (ch) => {
    const base = ch <= 'Z' ? 65 : 97
    return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base)
  })
  const rawHtml = Buffer.from(rot13, 'base64').toString('utf8')
  const withNewlines = rawHtml.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n')
  const plain = cheerio.load(`<div>${withNewlines}</div>`)('div').text()
  return cleanParagraphs(plain.replace(/\u00a0/g, ' '))
}

/** 书旗官方页面嵌入式章节元数据接口结构 */
interface ShuqiPageChapterMeta {
  chapterId?: string | number
  chapterName?: string
  payStatus?: string | number
  isFreeRead?: boolean
  contUrlSuffix?: string
}

interface ShuqiPageData {
  freeContUrlPrefix?: string
  chapterList?: Array<{
    volumeList?: ShuqiPageChapterMeta[]
  }>
}

/**
 * 拉取书旗免费章节正文（严格跳过 VIP 章节，仅读取官网免费阅读接口公开内容）
 */
export async function fetchShuqiFreeChapterContent(chapterUrl: string): Promise<string> {
  const { bookId, chapterId } = parseShuqiReaderUrl(chapterUrl)
  const readerHtml = await shuqiGet(`${SHUQI_BASE}/reader?bid=${bookId}&cid=${chapterId}`)
  const $ = cheerio.load(readerHtml)
  const rawData = $('.js-dataChapters').first().text().trim()
  if (!rawData) {
    throw new Error('未能从书旗阅读页解析章节信息，可点击「去书旗阅读」在浏览器打开。')
  }

  let data: ShuqiPageData
  try {
    data = JSON.parse(rawData) as ShuqiPageData
  } catch {
    throw new Error('书旗章节元数据解析失败，请稍后重试。')
  }

  const freePrefix = data.freeContUrlPrefix || ''
  let target: ShuqiPageChapterMeta | undefined
  for (const vol of data.chapterList || []) {
    target = (vol.volumeList || []).find((c) => String(c.chapterId) === chapterId)
    if (target) break
  }

  if (!target) {
    throw new Error('未在书旗目录中找到该章节，请刷新目录后重试。')
  }

  // 严格拦截付费/VIP 章节，只读取明确免费的章节内容
  const isFree = target.isFreeRead === true || String(target.payStatus) === '0'
  if (!isFree) {
    throw new Error('本章为 VIP 章节，请到书旗登录后阅读。')
  }

  if (!freePrefix || !target.contUrlSuffix) {
    throw new Error('书旗暂未提供本章免费正文地址，请点击「去书旗阅读」前往官网。')
  }

  const contentRespRaw = await shuqiGet(`${freePrefix}${target.contUrlSuffix}`, {
    Referer: `${SHUQI_BASE}/`,
  })

  let payload: { state?: string; ChapterContent?: string }
  try {
    payload = JSON.parse(contentRespRaw) as { state?: string; ChapterContent?: string }
  } catch {
    throw new Error('书旗正文响应格式异常，请前往书旗阅读。')
  }

  if (!payload.ChapterContent) {
    throw new Error('书旗暂未返回本章正文，可以重试或前往书旗阅读。')
  }

  const content = decodeShuqiFreeContent(payload.ChapterContent)
  if (!content || PAYWALL_MARKERS.some((marker) => content.includes(marker))) {
    throw new Error('书旗暂未显示本章正文，可以重试或前往书旗阅读。')
  }

  return content
}
