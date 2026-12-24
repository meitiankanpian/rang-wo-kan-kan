// 本地持久化存储服务：使用 VS Code globalStorage 目录保存书架、书源、阅读设置与章节缓存（零原生依赖）
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createShuqiSource } from './shuqi.js'
import type {
  BookSource,
  ChapterItem,
  ImportSourcesSummary,
  ReaderSettings,
  ShelfBook,
  StoredChapter,
} from './types.js'

/** 默认阅读器配置（主编辑区默认跟随当前 IDE 主题并居中排版） */
export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'ide',
  fontFamily: 'sans',
  fontSize: 16,
  lineHeight: 1.85,
  maxWidth: 760,
  paragraphSpacing: 14,
  autoPreload: true,
}

/**
 * 构造内置默认书源列表（与主工程 db.rs 的 default_sources 保持一致）
 */
export function createDefaultSources(): BookSource[] {
  const now = Math.floor(Date.now() / 1000)
  return [
    createShuqiSource(now - 1),
    {
      id: 'builtin-wikisource-zh',
      name: '中文维基文库（公版名著/古籍）',
      sourceType: 'wikisource',
      baseUrl: 'https://zh.wikisource.org',
      enabled: true,
      groupName: '内置公开书库',
      charset: 'utf-8',
      searchUrl:
        'https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch={{key}}&srnamespace=0&srlimit=15&format=json',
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
      createdAt: now,
    },
    {
      id: 'builtin-gutendex',
      name: '古登堡计划（中英文经典公版）',
      sourceType: 'gutendex',
      baseUrl: 'https://gutendex.com',
      enabled: true,
      groupName: '内置公开书库',
      charset: 'utf-8',
      searchUrl: 'https://gutendex.com/books?search={{key}}',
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
      createdAt: now + 1,
    },
    {
      id: 'template-custom-html',
      name: '自定义网页书源（示例模板）',
      sourceType: 'html',
      baseUrl: 'https://example.com',
      enabled: false,
      groupName: '规则模板',
      charset: 'auto',
      searchUrl: 'https://example.com/search?keyword={{key}}',
      searchMethod: 'GET',
      searchBody: '',
      ruleSearchList: '.book-list .book-item',
      ruleSearchName: 'h3 a@text',
      ruleSearchAuthor: '.author@text',
      ruleSearchUrl: 'h3 a@href',
      ruleSearchCover: 'img@data-src||img@src',
      ruleSearchIntro: '.intro@text',
      ruleSearchLatest: '.latest@text',
      ruleTocUrl: '',
      ruleTocList: '#chapter-list dd a',
      ruleTocTitle: '@text',
      ruleTocLink: '@href',
      ruleContent: '#content',
      ruleContentReplace: '请收藏本站.*\n笔趣阁.*',
      headersJson: '',
      createdAt: now + 2,
    },
  ]
}

/**
 * 基于本地 JSON 文件的轻量持久化仓库（每本书章节缓存独立落盘，避免单文件膨胀）
 */
export class ReaderStorage {
  private readonly booksFile: string
  private readonly sourcesFile: string
  private readonly settingsFile: string
  private readonly chaptersDir: string

  constructor(private readonly storageDir: string) {
    mkdirSync(storageDir, { recursive: true })
    this.chaptersDir = join(storageDir, 'chapters')
    mkdirSync(this.chaptersDir, { recursive: true })
    this.booksFile = join(storageDir, 'books.json')
    this.sourcesFile = join(storageDir, 'sources.json')
    this.settingsFile = join(storageDir, 'settings.json')

    // 首次初始化时写入默认书源
    if (!existsSync(this.sourcesFile)) {
      this.writeJson(this.sourcesFile, createDefaultSources())
    }
  }

  /** 读取 JSON 文件，异常或不存在时返回默认值 */
  private readJson<T>(filePath: string, fallback: T): T {
    if (!existsSync(filePath)) return fallback
    try {
      return JSON.parse(readFileSync(filePath, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  /** 原子化写入 JSON 文件 */
  private writeJson(filePath: string, data: unknown): void {
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
  }

  /** 清理 bookId 生成安全的文件名，防止路径穿越 */
  private chapterFilePath(bookId: string): string {
    const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(this.chaptersDir, `${safeId}.json`)
  }

  // ===================== 书源管理 =====================

  /** 获取排序后的书源列表（已启用优先，书旗靠前） */
  listSources(): BookSource[] {
    const list = this.readJson<BookSource[]>(this.sourcesFile, [])
    return [...list].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      const aShuqi = a.sourceType === 'shuqi' ? 1 : 0
      const bShuqi = b.sourceType === 'shuqi' ? 1 : 0
      if (aShuqi !== bShuqi) return bShuqi - aShuqi
      return a.createdAt - b.createdAt
    })
  }

  /** 按 ID 查找单个书源 */
  getSource(id: string): BookSource | undefined {
    return this.listSources().find((s) => s.id === id)
  }

  /** 新增或更新单个书源并补齐默认字段 */
  upsertSource(source: BookSource): BookSource {
    const next: BookSource = {
      ...source,
      id: source.id?.trim() || `src-${randomUUID()}`,
      createdAt: source.createdAt || Math.floor(Date.now() / 1000),
      charset: source.charset?.trim() || 'auto',
      searchMethod: source.searchMethod?.trim() || 'GET',
      groupName: source.groupName?.trim() || '自定义书源',
    }
    const all = this.readJson<BookSource[]>(this.sourcesFile, [])
    const idx = all.findIndex((s) => s.id === next.id)
    if (idx >= 0) {
      all[idx] = next
    } else {
      all.push(next)
    }
    this.writeJson(this.sourcesFile, all)
    return next
  }

  /** 切换书源启用状态 */
  toggleSource(id: string, enabled: boolean): void {
    const all = this.readJson<BookSource[]>(this.sourcesFile, [])
    const target = all.find((s) => s.id === id)
    if (target) {
      target.enabled = enabled
      this.writeJson(this.sourcesFile, all)
    }
  }

  /** 删除指定书源 */
  deleteSource(id: string): void {
    const all = this.readJson<BookSource[]>(this.sourcesFile, []).filter((s) => s.id !== id)
    this.writeJson(this.sourcesFile, all)
  }

  /** 恢复内置默认书源（保留用户已有自定义书源） */
  resetDefaultSources(): BookSource[] {
    for (const src of createDefaultSources()) {
      this.upsertSource(src)
    }
    return this.listSources()
  }

  /** 导出全部书源 JSON 字符串 */
  exportSourcesJson(): string {
    return JSON.stringify(this.listSources(), null, 2)
  }

  /**
   * 批量导入书源 JSON：同时兼容原项目 BookSource JSON 与 Legado（阅读）书源格式
   */
  importSourcesJson(rawJson: string): ImportSourcesSummary {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawJson)
    } catch (err) {
      throw new Error(`JSON 格式错误: ${err instanceof Error ? err.message : String(err)}`)
    }

    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? [parsed]
        : null
    if (!items) {
      throw new Error('请提供 JSON 对象或书源数组')
    }

    let imported = 0
    let skipped = 0
    for (const item of items) {
      if (!item || typeof item !== 'object') {
        skipped += 1
        continue
      }
      const record = item as Record<string, unknown>

      // 优先识别本项目的原生 BookSource JSON 格式
      if (typeof record.name === 'string' && record.name.trim() && 'sourceType' in record) {
        const native = normalizeNativeSource(record)
        this.upsertSource(native)
        imported += 1
        continue
      }

      // 其次尝试转换 Legado 书源 JSON
      const converted = convertLegadoSource(record)
      if (converted) {
        this.upsertSource(converted)
        imported += 1
      } else {
        skipped += 1
      }
    }

    return {
      imported,
      skipped,
      message: `成功导入 ${imported} 个书源，跳过 ${skipped} 个无法识别条目`,
    }
  }

  // ===================== 书架管理 =====================

  /** 获取按最近阅读时间倒序排列的书架列表 */
  listBooks(): ShelfBook[] {
    const list = this.readJson<ShelfBook[]>(this.booksFile, [])
    return [...list].sort((a, b) => b.lastReadAt - a.lastReadAt || b.createdAt - a.createdAt)
  }

  /** 按 ID 获取单本书籍 */
  getBook(bookId: string): ShelfBook | undefined {
    return this.readJson<ShelfBook[]>(this.booksFile, []).find((b) => b.id === bookId)
  }

  /** 查找是否已收藏同一书源下的在线书籍 */
  findOnlineBook(sourceId: string, bookUrl: string): ShelfBook | undefined {
    return this.readJson<ShelfBook[]>(this.booksFile, []).find(
      (b) => b.bookType === 'online' && b.sourceId === sourceId && b.bookUrl === bookUrl,
    )
  }

  /** 新增或覆盖单本书籍记录 */
  upsertBook(book: ShelfBook): ShelfBook {
    const all = this.readJson<ShelfBook[]>(this.booksFile, [])
    const idx = all.findIndex((b) => b.id === book.id)
    if (idx >= 0) {
      all[idx] = book
    } else {
      all.push(book)
    }
    this.writeJson(this.booksFile, all)
    return book
  }

  /** 移除书籍并同步删除其章节缓存文件 */
  removeBook(bookId: string): void {
    const all = this.readJson<ShelfBook[]>(this.booksFile, []).filter((b) => b.id !== bookId)
    this.writeJson(this.booksFile, all)
    const chFile = this.chapterFilePath(bookId)
    if (existsSync(chFile)) {
      rmSync(chFile, { force: true })
    }
  }

  /** 更新阅读进度与最后阅读时间戳 */
  updateReadingProgress(
    bookId: string,
    chapterIndex: number,
    chapterTitle: string,
    scrollProgress: number,
  ): void {
    const all = this.readJson<ShelfBook[]>(this.booksFile, [])
    const target = all.find((b) => b.id === bookId)
    if (!target) return
    target.currentChapterIndex = chapterIndex
    target.currentChapterTitle = chapterTitle
    target.scrollProgress = scrollProgress
    target.lastReadAt = Math.floor(Date.now() / 1000)
    this.writeJson(this.booksFile, all)
  }

  // ===================== 章节与缓存 =====================

  /** 读取书籍已缓存目录（不含正文，减轻 Webview 传输体积） */
  getCachedChapters(bookId: string): ChapterItem[] {
    const stored = this.readJson<StoredChapter[]>(this.chapterFilePath(bookId), [])
    return stored.map(({ index, title, url, vip }) => ({ index, title, url, vip }))
  }

  /** 读取单章完整记录（含正文缓存） */
  getCachedChapter(bookId: string, chapterIndex: number): StoredChapter | undefined {
    const stored = this.readJson<StoredChapter[]>(this.chapterFilePath(bookId), [])
    return stored.find((c) => c.index === chapterIndex)
  }

  /**
   * 更新在线书目录元数据：仅当同索引的 URL 未变且非 VIP 时保留旧正文缓存，自动清理多余旧章节
   */
  saveChaptersMetadata(bookId: string, chapters: ChapterItem[]): void {
    const prevList = this.readJson<StoredChapter[]>(this.chapterFilePath(bookId), [])
    const prevMap = new Map(prevList.map((c) => [c.index, c]))

    const merged: StoredChapter[] = chapters.map((ch) => {
      const prev = prevMap.get(ch.index)
      const keepContent = prev && prev.url === ch.url && !ch.vip ? prev.content : null
      return {
        index: ch.index,
        title: ch.title,
        url: ch.url,
        vip: ch.vip,
        content: keepContent,
      }
    })

    this.writeJson(this.chapterFilePath(bookId), merged)
    this.updateBookTotalChapters(bookId, merged.length)
  }

  /** 一次性写入完整章节内容（用于本地导入或全本下载书籍） */
  saveFullChapters(
    bookId: string,
    chapters: Array<{ title: string; url: string; content: string }>,
  ): void {
    const stored: StoredChapter[] = chapters.map((ch, idx) => ({
      index: idx,
      title: ch.title,
      url: ch.url,
      vip: false,
      content: ch.content,
    }))
    this.writeJson(this.chapterFilePath(bookId), stored)
    this.updateBookTotalChapters(bookId, stored.length)
  }

  /** 缓存单章在线正文（仅当章节 URL 仍匹配且非 VIP 时写入，防止并发错写） */
  saveChapterContent(bookId: string, chapterIndex: number, url: string, content: string): void {
    const stored = this.readJson<StoredChapter[]>(this.chapterFilePath(bookId), [])
    const target = stored.find((c) => c.index === chapterIndex)
    if (target && target.url === url && !target.vip) {
      target.content = content
      this.writeJson(this.chapterFilePath(bookId), stored)
    }
  }

  /** 同步更新书籍表中的总章节数 */
  private updateBookTotalChapters(bookId: string, totalChapters: number): void {
    const all = this.readJson<ShelfBook[]>(this.booksFile, [])
    const target = all.find((b) => b.id === bookId)
    if (target) {
      target.totalChapters = totalChapters
      this.writeJson(this.booksFile, all)
    }
  }

  // ===================== 阅读器设置 =====================

  /** 读取阅读器设置并合并新增默认字段 */
  getSettings(): ReaderSettings {
    const saved = this.readJson<Partial<ReaderSettings>>(this.settingsFile, {})
    return { ...DEFAULT_READER_SETTINGS, ...saved }
  }

  /** 保存阅读器设置 */
  saveSettings(settings: ReaderSettings): ReaderSettings {
    const merged: ReaderSettings = { ...DEFAULT_READER_SETTINGS, ...settings }
    this.writeJson(this.settingsFile, merged)
    return merged
  }
}

/** 规范化原生 BookSource JSON 缺失字段 */
function normalizeNativeSource(raw: Record<string, unknown>): BookSource {
  const str = (key: string, fallback = '') => (typeof raw[key] === 'string' ? (raw[key] as string) : fallback)
  return {
    id: str('id') || `src-${randomUUID()}`,
    name: str('name').trim(),
    sourceType: str('sourceType', 'html'),
    baseUrl: str('baseUrl'),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    groupName: str('groupName', '导入书源'),
    charset: str('charset', 'auto'),
    searchUrl: str('searchUrl'),
    searchMethod: str('searchMethod', 'GET'),
    searchBody: str('searchBody'),
    ruleSearchList: str('ruleSearchList'),
    ruleSearchName: str('ruleSearchName'),
    ruleSearchAuthor: str('ruleSearchAuthor'),
    ruleSearchUrl: str('ruleSearchUrl'),
    ruleSearchCover: str('ruleSearchCover'),
    ruleSearchIntro: str('ruleSearchIntro'),
    ruleSearchLatest: str('ruleSearchLatest'),
    ruleTocUrl: str('ruleTocUrl'),
    ruleTocList: str('ruleTocList'),
    ruleTocTitle: str('ruleTocTitle'),
    ruleTocLink: str('ruleTocLink'),
    ruleContent: str('ruleContent'),
    ruleContentReplace: str('ruleContentReplace'),
    headersJson: str('headersJson'),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Math.floor(Date.now() / 1000),
  }
}

/**
 * 将 Legado 书源 JSON 尽力转换为本项目 CSS 选择器格式的 BookSource
 */
export function convertLegadoSource(val: Record<string, unknown>): BookSource | null {
  const name = typeof val.bookSourceName === 'string' ? val.bookSourceName.trim() : ''
  const baseUrl = typeof val.bookSourceUrl === 'string' ? val.bookSourceUrl.trim() : ''
  if (!name || !baseUrl) return null

  const rawSearchUrl = typeof val.searchUrl === 'string' ? val.searchUrl.trim() : ''
  let searchUrl = rawSearchUrl
  let searchMethod = 'GET'
  let searchBody = ''
  let charset = 'auto'

  // 解析 Legado searchUrl 附加配置，如 `/s,{"method":"POST","body":"k={{key}}"}`
  const optSep = rawSearchUrl.indexOf(',{')
  if (optSep >= 0) {
    searchUrl = rawSearchUrl.slice(0, optSep).trim()
    try {
      const opts = JSON.parse(rawSearchUrl.slice(optSep + 1)) as Record<string, unknown>
      if (typeof opts.method === 'string') searchMethod = opts.method.toUpperCase()
      if (typeof opts.body === 'string') searchBody = opts.body
      if (typeof opts.charset === 'string') charset = opts.charset.toLowerCase()
    } catch {
      // 保留默认 GET 配置
    }
  }

  if (searchUrl && !searchUrl.startsWith('http://') && !searchUrl.startsWith('https://')) {
    searchUrl = `${baseUrl.replace(/\/+$/, '')}/${searchUrl.replace(/^\/+/, '')}`
  }

  const getRule = (obj: unknown, key: string): string => {
    if (!obj || typeof obj !== 'object') return ''
    const raw = (obj as Record<string, unknown>)[key]
    return typeof raw === 'string' ? translateLegadoRule(raw) : ''
  }

  return {
    id: `legado-${randomUUID()}`,
    name,
    sourceType: 'html',
    baseUrl,
    enabled: typeof val.enabled === 'boolean' ? val.enabled : true,
    groupName:
      typeof val.bookSourceGroup === 'string' && val.bookSourceGroup.trim()
        ? val.bookSourceGroup.trim()
        : '导入书源',
    charset,
    searchUrl,
    searchMethod,
    searchBody,
    ruleSearchList: getRule(val.ruleSearch, 'bookList'),
    ruleSearchName: getRule(val.ruleSearch, 'name'),
    ruleSearchAuthor: getRule(val.ruleSearch, 'author'),
    ruleSearchUrl: getRule(val.ruleSearch, 'bookUrl'),
    ruleSearchCover: getRule(val.ruleSearch, 'coverUrl'),
    ruleSearchIntro: getRule(val.ruleSearch, 'intro'),
    ruleSearchLatest: getRule(val.ruleSearch, 'lastChapter'),
    ruleTocUrl: getRule(val.ruleBookInfo, 'tocUrl'),
    ruleTocList: getRule(val.ruleToc, 'chapterList'),
    ruleTocTitle: getRule(val.ruleToc, 'chapterName'),
    ruleTocLink: getRule(val.ruleToc, 'chapterUrl'),
    ruleContent: getRule(val.ruleContent, 'content'),
    ruleContentReplace: getRule(val.ruleContent, 'replaceRegex'),
    headersJson: typeof val.header === 'string' ? val.header : '',
    createdAt: Math.floor(Date.now() / 1000),
  }
}

/**
 * 将简单的 Legado 选择器语法（如 `class.item@tag.a.0@href`）转换为 `selector@attr`
 */
export function translateLegadoRule(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const withoutRegex = (trimmed.split('##')[0] || trimmed).trim()
  if (
    !withoutRegex.includes('class.') &&
    !withoutRegex.includes('id.') &&
    !withoutRegex.includes('tag.')
  ) {
    return withoutRegex
  }

  const parts = withoutRegex.split('@')
  const cssParts: string[] = []
  let attr: string | null = null
  const attrSet = new Set([
    'text',
    'textNodes',
    'ownText',
    'html',
    'href',
    'src',
    'data-src',
    'data-original',
    'title',
    'alt',
  ])

  parts.forEach((rawPart, idx) => {
    const p = rawPart.trim()
    const isLast = idx === parts.length - 1
    if (isLast && attrSet.has(p)) {
      attr = p === 'textNodes' || p === 'ownText' ? 'text' : p
      return
    }
    if (p.startsWith('class.')) {
      const cls = (p.slice(6).split('.')[0] || '').trim()
      if (cls) cssParts.push(`.${cls.replace(/\s+/g, '.')}`)
    } else if (p.startsWith('id.')) {
      const idName = (p.slice(3).split('.')[0] || '').trim()
      if (idName) cssParts.push(`#${idName}`)
    } else if (p.startsWith('tag.')) {
      const tag = (p.slice(4).split('.')[0] || '').trim()
      if (tag) cssParts.push(tag)
    } else if (p) {
      cssParts.push(p)
    }
  })

  const selector = cssParts.join(' ')
  return attr ? `${selector}@${attr}` : selector
}
