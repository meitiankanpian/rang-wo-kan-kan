// 侧边栏 Webview 前端主逻辑：管理书架、在线搜书、书源管理与沉浸阅读器视图
import {
  SHUQI_ID,
  type AggregateSearchResponse,
  type BookSource,
  type ChapterContent,
  type ChapterItem,
  type HostEventMessage,
  type ImportSourcesSummary,
  type ReaderSettings,
  type RpcResponseMessage,
  type SearchResult,
  type ShelfBook,
  type SourceSearchStatus,
  type SourceTestResult,
} from '../types.js'

/** VS Code Webview 全局桥接接口声明 */
interface VsCodeApi {
  postMessage(message: unknown): void
}
declare function acquireVsCodeApi(): VsCodeApi

const vscode = acquireVsCodeApi()

// ==================== RPC 通信层 ====================

let rpcSeq = 0
const pendingRpc = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (reason: Error) => void }
>()

/** 向 Extension Host 发起异步 RPC 请求 */
function callHost<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const id = ++rpcSeq
  return new Promise<T>((resolve, reject) => {
    pendingRpc.set(id, {
      resolve: (val) => resolve(val as T),
      reject,
    })
    vscode.postMessage({ type: 'rpc', id, method, params })
  })
}

const appEl = document.getElementById('app')!
/** 区分当前页面运行于左侧边栏（书架/搜书/书源）还是主编辑区阅读标签页 */
const isReaderMode = appEl.dataset.mode === 'reader'

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as RpcResponseMessage | HostEventMessage | undefined
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'rpc-result') {
    const waiter = pendingRpc.get(msg.id)
    if (!waiter) return
    pendingRpc.delete(msg.id)
    if (msg.ok) {
      waiter.resolve(msg.data)
    } else {
      waiter.reject(new Error(msg.error || '请求失败'))
    }
    return
  }

  if (msg.type === 'host-event' && msg.event === 'shelf-updated' && !isReaderMode) {
    const payload = (msg.payload || {}) as { count?: number; silent?: boolean }
    if (payload.silent) {
      // 主编辑区保存进度后静默同步书架，仅在当前停留在书架页时刷新 DOM，避免打断搜索输入
      void callHost<ShelfBook[]>('getBookshelf')
        .then((books) => {
          state.books = books
          if (state.tab === 'shelf') render()
        })
        .catch(() => undefined)
      return
    }
    void loadBookshelf().then(() => {
      if (payload.count) showToast(`成功导入 ${payload.count} 本本地书籍`)
    })
    return
  }

  if (msg.type === 'host-event' && msg.event === 'open-book' && isReaderMode) {
    const nextBook = msg.payload as ShelfBook | undefined
    if (nextBook?.id) {
      void switchReaderBook(nextBook)
    }
  }
})

// ==================== 应用状态 ====================

type NavTab = 'shelf' | 'search' | 'sources'

interface AppState {
  tab: NavTab
  books: ShelfBook[]
  loadingShelf: boolean
  sources: BookSource[]
  settings: ReaderSettings

  // 搜书状态
  searchKeyword: string
  onlyShuqi: boolean
  searching: boolean
  searchResults: SearchResult[]
  searchStatuses: SourceSearchStatus[]
  recommendations: SearchResult[]
  recommendationsError: string
  loadingRecommendations: boolean

  // 书源管理状态
  showImportModal: boolean
  importJsonDraft: string
  editingSource: BookSource | null
  testingSourceId: string | null
  testResults: Record<string, SourceTestResult>
  confirmDeleteBookId: string | null
  confirmDeleteSourceId: string | null

  // 阅读器状态
  activeBook: ShelfBook | null
  chapters: ChapterItem[]
  currentIndex: number
  currentChapter: ChapterContent | null
  loadingChapters: boolean
  loadingContent: boolean
  readerError: string
  showToc: boolean
  tocSearch: string
  showStylePanel: boolean

  // 轻量提示
  toast: string
}

const state: AppState = {
  tab: 'shelf',
  books: [],
  loadingShelf: false,
  sources: [],
  settings: {
    theme: 'ide',
    fontFamily: 'sans',
    fontSize: 16,
    lineHeight: 1.85,
    maxWidth: 760,
    paragraphSpacing: 14,
    autoPreload: true,
  },

  searchKeyword: '',
  onlyShuqi: true,
  searching: false,
  searchResults: [],
  searchStatuses: [],
  recommendations: [],
  recommendationsError: '',
  loadingRecommendations: false,

  showImportModal: false,
  importJsonDraft: '',
  editingSource: null,
  testingSourceId: null,
  testResults: {},
  confirmDeleteBookId: null,
  confirmDeleteSourceId: null,

  activeBook: null,
  chapters: [],
  currentIndex: 0,
  currentChapter: null,
  loadingChapters: false,
  loadingContent: false,
  readerError: '',
  showToc: false,
  tocSearch: '',
  showStylePanel: false,

  toast: '',
}

let searchRequestSeq = 0
let readerGeneration = 0
let preloadCache: { index: number; request: Promise<ChapterContent> } | undefined
let saveProgressTimer: number | null = null
let toastTimer: number | null = null

// ==================== 工具函数 ====================

/** 转义 HTML 特殊字符，防止外部书源内容注入脚本 */
function esc(text: string | number | undefined | null): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 展示底部自动消失的轻提示 */
function showToast(msg: string): void {
  state.toast = msg
  updateToastDom()
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    state.toast = ''
    updateToastDom()
  }, 3000)
}

/** 仅刷新 Toast 节点，避免打断当前滚动或输入焦点 */
function updateToastDom(): void {
  const existing = document.getElementById('rwkk-toast')
  if (!state.toast) {
    existing?.remove()
    return
  }
  if (existing) {
    existing.textContent = state.toast
    return
  }
  const el = document.createElement('div')
  el.id = 'rwkk-toast'
  el.className = 'toast'
  el.textContent = state.toast
  document.body.appendChild(el)
}

/** 判断内置书旗书源是否处于启用状态 */
function isShuqiEnabled(): boolean {
  return state.sources.some(
    (s) => s.id === SHUQI_ID && s.sourceType === 'shuqi' && s.enabled,
  )
}

/** 获取已启用书源数量 */
function enabledSourceCount(): number {
  return state.sources.filter((s) => s.enabled).length
}

/** 判断搜索结果是否已在书架中 */
function isInShelf(item: SearchResult): boolean {
  return state.books.some(
    (b) => b.bookType === 'online' && b.sourceId === item.sourceId && b.bookUrl === item.bookUrl,
  )
}

/** 创建空白自定义书源模板对象 */
function createBlankSource(): BookSource {
  return {
    id: '',
    name: '',
    sourceType: 'html',
    baseUrl: '',
    enabled: true,
    groupName: '自定义书源',
    charset: 'auto',
    searchUrl: '',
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
    createdAt: 0,
  }
}

// ==================== 数据加载与业务操作 ====================

async function loadBookshelf(): Promise<void> {
  state.loadingShelf = true
  render()
  try {
    state.books = await callHost<ShelfBook[]>('getBookshelf')
  } catch (err) {
    showToast(`加载书架失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    state.loadingShelf = false
    render()
  }
}

async function loadSources(): Promise<void> {
  try {
    const prevShuqi = isShuqiEnabled()
    state.sources = await callHost<BookSource[]>('getSources')
    if (prevShuqi !== isShuqiEnabled()) {
      state.onlyShuqi = isShuqiEnabled()
      clearSearchState()
    }
    render()
  } catch (err) {
    showToast(`加载书源失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function loadSettings(): Promise<void> {
  try {
    state.settings = await callHost<ReaderSettings>('getSettings')
  } catch {
    // 保留默认排版设置
  }
}

async function loadRecommendations(force = false): Promise<void> {
  if (!isShuqiEnabled() || state.loadingRecommendations) return
  if (!force && state.recommendations.length > 0) return
  state.loadingRecommendations = true
  state.recommendationsError = ''
  render()
  try {
    state.recommendations = await callHost<SearchResult[]>('shuqiRecommendations')
  } catch (err) {
    state.recommendationsError = err instanceof Error ? err.message : String(err)
  } finally {
    state.loadingRecommendations = false
    render()
  }
}

function clearSearchState(): void {
  searchRequestSeq++
  state.searching = false
  state.searchKeyword = ''
  state.searchResults = []
  state.searchStatuses = []
}

async function runSearch(keyword: string): Promise<void> {
  const kw = keyword.trim()
  state.searchKeyword = kw
  if (!kw) {
    clearSearchState()
    render()
    void loadRecommendations()
    return
  }

  const reqId = ++searchRequestSeq
  state.searching = true
  render()
  try {
    const sourceId = isShuqiEnabled() && state.onlyShuqi ? SHUQI_ID : undefined
    const resp = await callHost<AggregateSearchResponse>('searchBooks', {
      keyword: kw,
      sourceId,
    })
    if (reqId !== searchRequestSeq) return
    state.searchResults = resp.results
    state.searchStatuses = resp.statuses
  } catch (err) {
    if (reqId === searchRequestSeq) {
      showToast(`搜索出错：${err instanceof Error ? err.message : String(err)}`)
    }
  } finally {
    if (reqId === searchRequestSeq) {
      state.searching = false
      render()
    }
  }
}

async function importLocalBooks(): Promise<void> {
  try {
    const imported = await callHost<ShelfBook[]>('importLocalFiles')
    if (!imported || imported.length === 0) return
    await loadBookshelf()
    showToast(`成功导入 ${imported.length} 本本地书籍`)
    if (imported.length === 1) {
      openBook(imported[0])
    }
  } catch (err) {
    showToast(`导入失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function addOnlineBook(item: SearchResult): Promise<ShelfBook | null> {
  try {
    const saved = await callHost<ShelfBook>('addOnlineBook', { item })
    await loadBookshelf()
    showToast(`《${saved.title}》已加入书架`)
    return saved
  } catch (err) {
    showToast(`加入书架失败：${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

async function readSearchResultNow(item: SearchResult): Promise<void> {
  const existing = state.books.find(
    (b) => b.sourceId === item.sourceId && b.bookUrl === item.bookUrl,
  )
  const saved = existing || (await addOnlineBook(item))
  if (saved) openBook(saved)
}

async function removeBook(bookId: string): Promise<void> {
  try {
    await callHost('removeBook', { bookId })
    state.confirmDeleteBookId = null
    await loadBookshelf()
    showToast('已移出书架')
  } catch (err) {
    showToast(`移除失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

// ==================== 阅读器控制 ====================

function getReaderScrollEl(): HTMLElement | null {
  return document.getElementById('rwkk-reader-scroll')
}

function getCurrentScrollProgress(): number {
  const el = getReaderScrollEl()
  if (!el) return 0
  return Math.min(1, Math.max(0, el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)))
}

function saveProgressNow(): Promise<void> {
  if (saveProgressTimer) {
    window.clearTimeout(saveProgressTimer)
    saveProgressTimer = null
  }
  const book = state.activeBook
  const ch = state.currentChapter
  if (!book || !ch || state.loadingChapters || state.loadingContent || state.readerError) {
    return Promise.resolve()
  }
  const scrollProgress = getCurrentScrollProgress()
  book.currentChapterIndex = ch.index
  book.currentChapterTitle = ch.title
  book.scrollProgress = scrollProgress
  return callHost('updateReadingProgress', {
    bookId: book.id,
    chapterIndex: ch.index,
    chapterTitle: ch.title,
    scrollProgress,
  })
    .then(() => undefined)
    .catch(() => undefined)
}

function scheduleSaveProgress(): void {
  if (!state.currentChapter || state.loadingContent || state.loadingChapters) return
  if (saveProgressTimer) window.clearTimeout(saveProgressTimer)
  saveProgressTimer = window.setTimeout(() => {
    void saveProgressNow()
  }, 400)
}

/** 从侧边栏点击书籍时，交由宿主在 IDE 主编辑区打开阅读标签页 */
function openBook(book: ShelfBook): void {
  if (!isReaderMode) {
    void callHost('openBookInEditor', { book }).catch((err) => {
      showToast(`打开阅读器失败：${err instanceof Error ? err.message : String(err)}`)
    })
    return
  }
  void switchReaderBook(book)
}

/** 在主编辑区阅读器中切换目标书籍（切换前先落盘当前书阅读进度） */
async function switchReaderBook(book: ShelfBook): Promise<void> {
  if (state.activeBook && state.activeBook.id !== book.id) {
    await saveProgressNow()
  }
  state.activeBook = { ...book }
  state.chapters = []
  state.currentIndex = book.currentChapterIndex || 0
  state.currentChapter = null
  state.readerError = ''
  state.showToc = false
  state.showStylePanel = false
  state.tocSearch = ''
  preloadCache = undefined
  await loadActiveBook(false)
}

/** 切回聚焦左侧书架侧边栏 */
async function focusSidebar(): Promise<void> {
  await saveProgressNow()
  await callHost('focusSidebar').catch(() => undefined)
}

async function loadActiveBook(forceRefreshToc: boolean): Promise<void> {
  const book = state.activeBook
  if (!book) return
  const reqGen = ++readerGeneration
  const restore = state.currentChapter ? getCurrentScrollProgress() : book.scrollProgress
  const previousUrl = state.chapters[state.currentIndex]?.url
  if (saveProgressTimer) void saveProgressNow()

  preloadCache = undefined
  state.loadingChapters = true
  state.loadingContent = false
  state.readerError = ''
  render()

  try {
    const list = await callHost<ChapterItem[]>('getBookChapters', {
      bookId: book.id,
      forceRefresh: forceRefreshToc,
    })
    if (reqGen !== readerGeneration) return
    state.chapters = list
    if (list.length === 0) throw new Error('该书暂无可用章节目录')

    const match = previousUrl ? list.findIndex((c) => c.url === previousUrl) : -1
    const target = match >= 0 ? match : Math.min(Math.max(0, state.currentIndex), list.length - 1)
    state.loadingChapters = false
    await openChapter(target, false, restore)
  } catch (err) {
    if (reqGen === readerGeneration) {
      state.readerError = err instanceof Error ? err.message : String(err)
      state.loadingChapters = false
      render()
    }
  }
}

async function openChapter(
  index: number,
  forceRefresh = false,
  restoreScroll = 0,
): Promise<void> {
  const book = state.activeBook
  if (!book || index < 0 || index >= state.chapters.length || state.loadingChapters) return
  if (saveProgressTimer) void saveProgressNow()

  const reqGen = ++readerGeneration
  state.currentIndex = index
  state.currentChapter = null
  state.readerError = ''
  state.showToc = false
  state.loadingContent = false

  const targetMeta = state.chapters[index]
  if (targetMeta?.vip) {
    render()
    return
  }

  state.loadingContent = true
  render()

  try {
    const data = await (preloadCache?.index === index && !forceRefresh
      ? preloadCache.request
      : callHost<ChapterContent>('getChapterContent', {
          bookId: book.id,
          chapterIndex: index,
          forceRefresh,
        }))
    if (reqGen !== readerGeneration) return
    state.currentChapter = data
    state.loadingContent = false
    render()

    // 章节挂载完成后恢复阅读滚动位置
    requestAnimationFrame(() => {
      if (reqGen !== readerGeneration) return
      const el = getReaderScrollEl()
      if (el) {
        const max = el.scrollHeight - el.clientHeight
        el.scrollTop = Math.max(0, max * restoreScroll)
      }
      void saveProgressNow()
    })

    // 自动预加载下一非 VIP 章节
    const nextCh = state.chapters[index + 1]
    if (state.settings.autoPreload && nextCh && !nextCh.vip) {
      const req = callHost<ChapterContent>('getChapterContent', {
        bookId: book.id,
        chapterIndex: index + 1,
        forceRefresh: false,
      })
      preloadCache = { index: index + 1, request: req }
      req.catch(() => {
        if (preloadCache?.request === req) preloadCache = undefined
      })
    } else {
      preloadCache = undefined
    }
  } catch (err) {
    if (reqGen === readerGeneration) {
      state.readerError = err instanceof Error ? err.message : String(err)
      state.loadingContent = false
      render()
    }
  }
}

/** 更新阅读器排版配置并持久化；默认保留正文滚动位置 */
async function patchSettings<K extends keyof ReaderSettings>(
  key: K,
  value: ReaderSettings[K],
  skipRerender = false,
): Promise<void> {
  state.settings = { ...state.settings, [key]: value }
  if (!skipRerender) {
    renderKeepingReaderScroll()
  }
  try {
    state.settings = await callHost<ReaderSettings>('saveSettings', {
      settings: state.settings,
    })
  } catch {
    // 忽略瞬时保存失败
  }
}

/** 局部刷新阅读器界面并保持当前滚动位置（切换主题/打开目录或排版面板时不跳回顶部） */
function renderKeepingReaderScroll(): void {
  const prevTop = getReaderScrollEl()?.scrollTop ?? 0
  render()
  const nextEl = getReaderScrollEl()
  if (nextEl && prevTop > 0) {
    nextEl.scrollTop = prevTop
  }
}

/** 拖动滑块时直接更新正文排版样式，避免重建 DOM 中断拖拽或丢失滚动位置 */
function applyLiveTypographyStyles(): void {
  const article = appEl.querySelector<HTMLElement>('.reader-article')
  if (article) article.style.maxWidth = `${state.settings.maxWidth}px`
  const heading = appEl.querySelector<HTMLElement>('.chapter-heading')
  if (heading) heading.style.fontSize = `${Math.min(30, state.settings.fontSize + 5)}px`
  const body = appEl.querySelector<HTMLElement>('.chapter-body')
  if (body) {
    body.style.fontSize = `${state.settings.fontSize}px`
    body.style.lineHeight = String(state.settings.lineHeight)
    body.querySelectorAll<HTMLElement>('p').forEach((p) => {
      p.style.marginBottom = `${state.settings.paragraphSpacing}px`
    })
  }
}

async function openShuqiExternal(): Promise<void> {
  const book = state.activeBook
  if (!book) return
  const link = state.chapters[state.currentIndex]?.url || book.bookUrl
  try {
    await callHost('openShuqi', { link })
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err))
  }
}

// ==================== 书源管理操作 ====================

async function toggleSource(id: string, enabled: boolean): Promise<void> {
  try {
    await callHost('toggleSource', { id, enabled })
    await loadSources()
  } catch (err) {
    showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function deleteSource(id: string): Promise<void> {
  try {
    await callHost('deleteSource', { id })
    state.confirmDeleteSourceId = null
    await loadSources()
    showToast('已删除书源')
  } catch (err) {
    showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function testSource(source: BookSource): Promise<void> {
  state.testingSourceId = source.id
  render()
  try {
    const res = await callHost<SourceTestResult>('testBookSource', {
      source,
      keyword: '红楼梦',
    })
    state.testResults[source.id] = res
  } catch (err) {
    state.testResults[source.id] = {
      ok: false,
      elapsedMs: 0,
      count: 0,
      sampleResults: [],
      message: err instanceof Error ? err.message : String(err),
    }
  } finally {
    state.testingSourceId = null
    render()
  }
}

async function saveEditingSource(): Promise<void> {
  const src = state.editingSource
  if (!src) return
  if (!src.name.trim()) {
    showToast('请填写书源名称')
    return
  }
  try {
    await callHost<BookSource>('saveSource', { source: src })
    state.editingSource = null
    await loadSources()
    showToast('书源已保存')
  } catch (err) {
    showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function importSourcesFromText(): Promise<void> {
  if (!state.importJsonDraft.trim()) {
    showToast('请粘贴书源 JSON 内容')
    return
  }
  try {
    const summary = await callHost<ImportSourcesSummary>('importSourcesJson', {
      rawJson: state.importJsonDraft,
    })
    state.showImportModal = false
    state.importJsonDraft = ''
    await loadSources()
    showToast(summary.message)
  } catch (err) {
    showToast(`导入失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function importSourcesFromFile(): Promise<void> {
  try {
    const summary = await callHost<ImportSourcesSummary | null>('importSourcesFile')
    if (!summary) return
    state.showImportModal = false
    await loadSources()
    showToast(summary.message)
  } catch (err) {
    showToast(`导入失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function exportSources(): Promise<void> {
  try {
    const res = await callHost<{ savedPath?: string; copied?: boolean }>('exportSourcesJson')
    if (res.savedPath) {
      showToast('书源 JSON 已导出保存')
    } else if (res.copied) {
      showToast('已复制全部书源 JSON 到剪贴板')
    }
  } catch (err) {
    showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function resetDefaultSources(): Promise<void> {
  try {
    await callHost('resetDefaultSources')
    await loadSources()
    showToast('已恢复默认内置书源')
  } catch (err) {
    showToast(`恢复失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

// ==================== 视图渲染 ====================

function render(): void {
  if (isReaderMode) {
    if (!state.activeBook) {
      appEl.innerHTML = `<div class="reader theme-${esc(state.settings.theme)}"><div class="empty">请从左侧「让我看看」侧边栏选择一本书开始阅读</div></div>`
      return
    }
    appEl.innerHTML = renderReaderView(state.activeBook)
    bindReaderEvents()
    return
  }

  appEl.innerHTML = `
    <div class="shell">
      <nav class="tabs">
        <button class="tab-btn ${state.tab === 'shelf' ? 'active' : ''}" data-nav="shelf">
          书架 ${state.books.length > 0 ? `<span class="tab-badge">${state.books.length}</span>` : ''}
        </button>
        <button class="tab-btn ${state.tab === 'search' ? 'active' : ''}" data-nav="search">
          搜书
        </button>
        <button class="tab-btn ${state.tab === 'sources' ? 'active' : ''}" data-nav="sources">
          书源 <span class="tab-badge">${enabledSourceCount()}</span>
        </button>
        <span class="tabs-spacer"></span>
        <button class="btn" data-action="import-local" title="导入本地 TXT / EPUB / MD">+ 导入</button>
      </nav>
      <main class="panel">
        ${
          state.tab === 'shelf'
            ? renderBookshelfTab()
            : state.tab === 'search'
              ? renderSearchTab()
              : renderSourcesTab()
        }
      </main>
    </div>
  `
  bindShellEvents()
}

/** 渲染书架标签页 */
function renderBookshelfTab(): string {
  if (state.loadingShelf && state.books.length === 0) {
    return `<div class="empty">正在加载书架...</div>`
  }
  if (state.books.length === 0) {
    return `
      <div class="empty">
        <div>书架还是空的</div>
        <div class="meta">支持导入本地 TXT / EPUB / MD，或在线搜书阅读</div>
        <div class="row">
          <button class="btn btn-primary" data-action="import-local">导入本地书籍</button>
          <button class="btn" data-nav="search">去在线搜书</button>
        </div>
      </div>
    `
  }

  return state.books
    .map((book) => {
      const progressText =
        book.totalChapters > 0
          ? `第 ${book.currentChapterIndex + 1} / ${book.totalChapters} 章`
          : '未开始阅读'
      const confirming = state.confirmDeleteBookId === book.id
      return `
        <div class="card card-clickable" data-open-book="${esc(book.id)}">
          <div class="row-between">
            <div class="book-title">${esc(book.title)}</div>
            <span class="tag">${esc(book.bookType === 'local' ? '本地' : book.sourceName)}</span>
          </div>
          <div class="meta">${esc(book.author || '未知作者')} · ${esc(progressText)}</div>
          ${book.currentChapterTitle ? `<div class="meta">${esc(book.currentChapterTitle)}</div>` : ''}
          <div class="row-between" style="margin-top: 2px;">
            <span class="meta">${book.scrollProgress > 0 ? `本章进度 ${Math.round(book.scrollProgress * 100)}%` : ''}</span>
            ${
              confirming
                ? `<div class="row">
                    <button class="btn btn-danger" data-confirm-remove-book="${esc(book.id)}">确认移出</button>
                    <button class="btn" data-cancel-remove-book>取消</button>
                  </div>`
                : `<button class="btn" data-ask-remove-book="${esc(book.id)}">移出</button>`
            }
          </div>
        </div>
      `
    })
    .join('')
}

/** 渲染在线搜书与书旗推荐标签页 */
function renderSearchTab(): string {
  const shuqiOn = isShuqiEnabled()
  const showRecs = !state.searchKeyword.trim() && shuqiOn

  const searchBarHtml = `
    <form id="rwkk-search-form" class="row">
      <input
        id="rwkk-search-input"
        class="input"
        type="text"
        placeholder="${shuqiOn && state.onlyShuqi ? '搜书名/作者，或粘贴书旗链接...' : '聚合搜索书名或作者...'}"
        value="${esc(state.searchKeyword)}"
      />
      <button class="btn btn-primary" type="submit" ${state.searching ? 'disabled' : ''}>
        ${state.searching ? '搜索中' : '搜索'}
      </button>
    </form>
    <div class="row-between wrap">
      ${
        shuqiOn
          ? `<div class="row">
              <button class="btn ${state.onlyShuqi ? 'btn-primary' : ''}" data-toggle-shuqi="1">仅搜书旗</button>
              <button class="btn ${!state.onlyShuqi ? 'btn-primary' : ''}" data-toggle-shuqi="0">全部书源 (${enabledSourceCount()})</button>
            </div>`
          : `<span class="meta">已启用 ${enabledSourceCount()} 个书源</span>`
      }
      ${state.searchKeyword ? `<button class="btn" data-action="clear-search">清空</button>` : ''}
    </div>
  `

  if (state.searching) {
    return `${searchBarHtml}<div class="empty">正在检索书源，请稍候...</div>`
  }

  if (showRecs) {
    if (state.loadingRecommendations) {
      return `${searchBarHtml}<div class="empty">正在加载书旗推荐...</div>`
    }
    if (state.recommendationsError) {
      return `
        ${searchBarHtml}
        <div class="empty">
          <div class="tag tag-err">${esc(state.recommendationsError)}</div>
          <button class="btn" data-action="reload-recs">重试加载推荐</button>
        </div>
      `
    }
    return `
      ${searchBarHtml}
      <div class="row-between">
        <span class="section-title">书旗推荐</span>
        <button class="btn" data-action="reload-recs">换一批 / 刷新</button>
      </div>
      ${state.recommendations.map((item, idx) => renderSearchResultCard(item, 'rec', idx)).join('')}
    `
  }

  if (!state.searchKeyword.trim()) {
    return `
      ${searchBarHtml}
      <div class="empty">
        <div>输入书名或作者开始搜索</div>
        <button class="btn" data-nav="sources">管理书源</button>
      </div>
    `
  }

  const statusesHtml =
    state.searchStatuses.length > 0
      ? `<div class="row wrap">
          ${state.searchStatuses
            .map((s) =>
              s.error
                ? `<span class="tag tag-err" title="${esc(s.error)}">${esc(s.sourceName)}: 失败</span>`
                : `<span class="tag tag-ok">${esc(s.sourceName)}: ${s.count}本 (${s.elapsedMs}ms)</span>`,
            )
            .join('')}
        </div>`
      : ''

  if (state.searchResults.length === 0) {
    return `${searchBarHtml}${statusesHtml}<div class="empty">未找到匹配结果，试试切换书源或更换关键词</div>`
  }

  return `
    ${searchBarHtml}
    ${statusesHtml}
    ${state.searchResults.map((item, idx) => renderSearchResultCard(item, 'search', idx)).join('')}
  `
}

/** 渲染单条搜书/推荐卡片 */
function renderSearchResultCard(
  item: SearchResult,
  bucket: 'rec' | 'search',
  idx: number,
): string {
  const saved = isInShelf(item)
  return `
    <div class="card">
      <div class="row-between">
        <div class="book-title">${esc(item.title)}</div>
        <span class="tag">${esc(item.sourceName)}</span>
      </div>
      <div class="meta">${esc(item.author || '未知作者')}${item.latestChapter ? ` · ${esc(item.latestChapter)}` : ''}</div>
      ${item.intro ? `<div class="intro">${esc(item.intro)}</div>` : ''}
      <div class="row" style="margin-top: 3px;">
        <button class="btn btn-primary" data-read-item="${bucket}:${idx}">立即阅读</button>
        <button class="btn" data-add-item="${bucket}:${idx}" ${saved ? 'disabled' : ''}>
          ${saved ? '已在书架' : '+ 加入书架'}
        </button>
      </div>
    </div>
  `
}

/** 渲染书源管理标签页 */
function renderSourcesTab(): string {
  if (state.editingSource) {
    return renderSourceEditor(state.editingSource)
  }

  const toolbar = `
    <div class="row wrap">
      <button class="btn btn-primary" data-action="new-source">+ 新建</button>
      <button class="btn" data-action="toggle-import-modal">导入 JSON</button>
      <button class="btn" data-action="export-sources">导出</button>
      <button class="btn" data-action="reset-sources">重置默认</button>
    </div>
  `

  const importBox = state.showImportModal
    ? `
      <div class="card">
        <div class="row-between">
          <span class="section-title">导入书源（兼容原项目 & Legado JSON）</span>
          <button class="btn" data-action="import-sources-file">选文件</button>
        </div>
        <textarea
          id="rwkk-import-json"
          class="textarea"
          placeholder="粘贴 BookSource JSON 或 Legado 书源数组..."
        >${esc(state.importJsonDraft)}</textarea>
        <div class="row">
          <button class="btn btn-primary" data-action="submit-import-json">开始导入</button>
          <button class="btn" data-action="toggle-import-modal">取消</button>
        </div>
      </div>
    `
    : ''

  const listHtml = state.sources
    .map((src) => {
      const testRes = state.testResults[src.id]
      const testing = state.testingSourceId === src.id
      const confirming = state.confirmDeleteSourceId === src.id
      return `
        <div class="card">
          <div class="row-between">
            <label class="row" style="min-width:0; flex:1; cursor:pointer;">
              <input type="checkbox" data-toggle-source="${esc(src.id)}" ${src.enabled ? 'checked' : ''} />
              <span class="book-title">${esc(src.name)}</span>
            </label>
            <span class="tag">${esc(src.sourceType)}</span>
          </div>
          <div class="meta">${esc(src.groupName)} · ${esc(src.baseUrl)}</div>
          ${
            testRes
              ? `<div class="tag ${testRes.ok ? 'tag-ok' : 'tag-err'}">${esc(testRes.message)} (${testRes.elapsedMs}ms)</div>`
              : ''
          }
          <div class="row wrap" style="margin-top: 2px;">
            <button class="btn" data-test-source="${esc(src.id)}" ${testing ? 'disabled' : ''}>
              ${testing ? '测试中...' : '测试'}
            </button>
            <button class="btn" data-edit-source="${esc(src.id)}">编辑</button>
            ${
              confirming
                ? `<button class="btn btn-danger" data-confirm-delete-source="${esc(src.id)}">确认删除</button>
                   <button class="btn" data-cancel-delete-source>取消</button>`
                : `<button class="btn" data-ask-delete-source="${esc(src.id)}">删除</button>`
            }
          </div>
        </div>
      `
    })
    .join('')

  return `${toolbar}${importBox}${listHtml}`
}

/** 渲染自定义书源编辑表单 */
function renderSourceEditor(src: BookSource): string {
  const field = (label: string, key: keyof BookSource, placeholder = '') => `
    <div class="field">
      <label>${label}</label>
      <input class="input" data-src-field="${key}" value="${esc(String(src[key] ?? ''))}" placeholder="${esc(placeholder)}" />
    </div>
  `
  return `
    <div class="row-between">
      <span class="section-title">${src.id ? '编辑书源' : '新建书源'}</span>
      <button class="btn" data-action="cancel-edit-source">返回</button>
    </div>
    <div class="card form-grid">
      ${field('名称 *', 'name', '例如：某小说站')}
      <div class="field">
        <label>引擎类型</label>
        <select class="select" data-src-field="sourceType">
          ${['html', 'json_api', 'opds', 'wikisource', 'gutendex', 'shuqi']
            .map((t) => `<option value="${t}" ${src.sourceType === t ? 'selected' : ''}>${t}</option>`)
            .join('')}
        </select>
      </div>
      ${field('站点根地址 (baseUrl)', 'baseUrl', 'https://example.com')}
      ${field('搜索地址 (含 {{key}})', 'searchUrl', 'https://example.com/search?q={{key}}')}
      <div class="row">
        <div class="field" style="flex:1;">
          <label>请求方式</label>
          <select class="select" data-src-field="searchMethod">
            <option value="GET" ${src.searchMethod !== 'POST' ? 'selected' : ''}>GET</option>
            <option value="POST" ${src.searchMethod === 'POST' ? 'selected' : ''}>POST</option>
          </select>
        </div>
        <div class="field" style="flex:1;">
          <label>编码</label>
          <select class="select" data-src-field="charset">
            ${['auto', 'utf-8', 'gbk', 'gb18030']
              .map((c) => `<option value="${c}" ${src.charset === c ? 'selected' : ''}>${c}</option>`)
              .join('')}
          </select>
        </div>
      </div>
      ${field('POST 请求体 (searchBody)', 'searchBody', 'keyword={{key}}')}
      ${field('搜索列表选择器 (ruleSearchList)', 'ruleSearchList', '.book-list .item')}
      ${field('书名规则 (ruleSearchName)', 'ruleSearchName', 'h3 a@text')}
      ${field('作者规则 (ruleSearchAuthor)', 'ruleSearchAuthor', '.author@text')}
      ${field('书籍链接规则 (ruleSearchUrl)', 'ruleSearchUrl', 'h3 a@href')}
      ${field('目录跳转规则 (ruleTocUrl，可选)', 'ruleTocUrl', '')}
      ${field('目录列表选择器 (ruleTocList)', 'ruleTocList', '#chapter-list a')}
      ${field('章节名规则 (ruleTocTitle)', 'ruleTocTitle', '@text')}
      ${field('章节链接规则 (ruleTocLink)', 'ruleTocLink', '@href')}
      ${field('正文选择器 (ruleContent)', 'ruleContent', '#content')}
      <div class="field">
        <label>正文正则替换（每行一条正则）</label>
        <textarea class="textarea" data-src-field="ruleContentReplace">${esc(src.ruleContentReplace)}</textarea>
      </div>
      <div class="field">
        <label>自定义请求头 JSON（可选）</label>
        <textarea class="textarea" data-src-field="headersJson" placeholder='{"Referer":"https://example.com"}'>${esc(src.headersJson)}</textarea>
      </div>
      <div class="row">
        <button class="btn btn-primary" data-action="save-edit-source">保存书源</button>
        <button class="btn" data-action="cancel-edit-source">取消</button>
      </div>
    </div>
  `
}

/** 渲染侧边栏沉浸式阅读器视图 */
function renderReaderView(book: ShelfBook): string {
  const selected = state.chapters[state.currentIndex]
  const isShuqi = book.sourceId === SHUQI_ID
  const fontCls =
    state.settings.fontFamily === 'serif'
      ? 'font-serif'
      : state.settings.fontFamily === 'kaiti'
        ? 'font-kaiti'
        : 'font-sans'

  let bodyHtml = ''
  if (state.loadingChapters || state.loadingContent) {
    bodyHtml = `<div class="empty">${state.loadingChapters ? '正在获取章节目录...' : '正在加载本章正文...'}</div>`
  } else if (!state.readerError && selected?.vip) {
    bodyHtml = `
      <div class="empty">
        <div class="book-title">${esc(selected.title)}</div>
        <div class="meta">本章为书旗 VIP 章节，请到书旗登录后阅读。</div>
        <div class="row">
          <button class="reader-btn" data-reader-action="toggle-toc">选择章节</button>
          <button class="btn btn-primary" data-reader-action="open-shuqi">去书旗阅读</button>
        </div>
      </div>
    `
  } else if (state.readerError) {
    bodyHtml = `
      <div class="empty">
        <div class="tag tag-err">${esc(state.readerError)}</div>
        <div class="row wrap" style="justify-content:center;">
          <button class="btn btn-primary" data-reader-action="retry">重试加载</button>
          ${isShuqi ? `<button class="reader-btn" data-reader-action="open-shuqi">去书旗阅读</button>` : ''}
          <button class="reader-btn" data-reader-action="focus-sidebar">打开侧边栏书架</button>
        </div>
      </div>
    `
  } else if (state.currentChapter) {
    const paragraphs = state.currentChapter.content
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
    const nextChapter = state.chapters[state.currentIndex + 1]
    bodyHtml = `
      <article class="${fontCls} reader-article" style="max-width:${state.settings.maxWidth}px;">
        <h2 class="chapter-heading" style="font-size:${Math.min(30, state.settings.fontSize + 5)}px;">
          ${esc(state.currentChapter.title)}
        </h2>
        <div class="chapter-body" style="font-size:${state.settings.fontSize}px; line-height:${state.settings.lineHeight};">
          ${paragraphs
            .map(
              (p) =>
                `<p style="margin-bottom:${state.settings.paragraphSpacing}px;">${esc(p)}</p>`,
            )
            .join('')}
        </div>
        <div class="chapter-footer">
          <button class="reader-btn" data-reader-action="prev" ${state.currentIndex <= 0 ? 'disabled' : ''}>
            上一章
          </button>
          <span class="meta">${state.currentIndex + 1} / ${state.chapters.length}</span>
          <button class="reader-btn" data-reader-action="next" ${state.currentIndex >= state.chapters.length - 1 ? 'disabled' : ''}>
            ${nextChapter?.vip ? '下一章 · VIP' : '下一章'}
          </button>
        </div>
      </article>
    `
  }

  return `
    <div class="reader theme-${esc(state.settings.theme)}">
      <header class="reader-bar">
        <button class="reader-btn" data-reader-action="focus-sidebar" title="定位到侧边栏书架">书架</button>
        <div class="reader-bar-title" title="${esc(book.title)}${selected ? ` / ${esc(selected.title)}` : ''}">
          <strong>${esc(book.title)}</strong>${selected ? ` · ${esc(selected.title)}` : ''}
        </div>
        <div class="row">
          ${isShuqi ? `<button class="reader-btn" data-reader-action="open-shuqi" title="在浏览器打开书旗">书旗</button>` : ''}
          <button class="reader-btn" data-reader-action="toggle-toc" title="章节目录">目录</button>
          <button class="reader-btn" data-reader-action="toggle-style" title="主题与排版">排版</button>
          ${
            book.bookType === 'online'
              ? `<button class="reader-btn" data-reader-action="refresh" title="重新拉取本章" ${state.loadingContent || state.loadingChapters || selected?.vip ? 'disabled' : ''}>↻</button>`
              : ''
          }
        </div>
      </header>

      <div id="rwkk-reader-scroll" class="reader-scroll">
        ${bodyHtml}
      </div>

      ${state.showToc ? renderTocDrawer(book) : ''}
      ${state.showStylePanel ? renderStylePopover() : ''}
    </div>
  `
}

/** 渲染目录抽屉 */
function renderTocDrawer(book: ShelfBook): string {
  return `
    <aside class="drawer">
      <div class="drawer-head">
        <input id="rwkk-toc-search" class="input" type="text" placeholder="筛选章节..." value="${esc(state.tocSearch)}" />
        ${book.bookType === 'online' ? `<button class="reader-btn" data-reader-action="refresh-toc" title="刷新目录">↻</button>` : ''}
        <button class="reader-btn" data-reader-action="close-overlays">✕</button>
      </div>
      <div id="rwkk-toc-list" class="drawer-list">
        ${renderTocListItems()}
      </div>
    </aside>
  `
}

/** 渲染目录列表条目（支持局部更新以免搜索时失去输入框焦点） */
function renderTocListItems(): string {
  const q = state.tocSearch.trim().toLowerCase()
  const filtered = q
    ? state.chapters.filter((c) => c.title.toLowerCase().includes(q))
    : state.chapters
  if (filtered.length === 0) {
    return `<div class="empty">没有匹配的章节</div>`
  }
  return filtered
    .map(
      (ch) => `
      <button class="toc-item ${ch.index === state.currentIndex ? 'current' : ''}" data-toc-index="${ch.index}">
        <span class="toc-item-title">${esc(ch.title)}</span>
        ${ch.vip ? `<span class="tag tag-warn">VIP</span>` : ''}
      </button>
    `,
    )
    .join('')
}

/** 渲染主题与排版设置浮层 */
function renderStylePopover(): string {
  const themes = [
    { id: 'ide', label: 'IDE', style: '' },
    { id: 'paper', label: '宣纸', style: 'background:#f6f1e6;color:#312921;' },
    { id: 'light', label: '纯白', style: 'background:#ffffff;color:#292524;' },
    { id: 'green', label: '护眼', style: 'background:#e3f0df;color:#243825;' },
    { id: 'dark', label: '暗夜', style: 'background:#17171a;color:#c9c9d1;' },
  ]
  const fonts = [
    { id: 'sans', label: '黑体' },
    { id: 'serif', label: '宋体' },
    { id: 'kaiti', label: '楷体' },
  ]
  return `
    <div class="style-popover" id="rwkk-style-popover">
      <div>
        <div class="meta" style="margin-bottom:4px;">阅读主题</div>
        <div class="theme-grid">
          ${themes
            .map(
              (t) =>
                `<button class="theme-chip ${state.settings.theme === t.id ? 'active' : ''}" style="${t.style}" data-set-theme="${t.id}">${t.label}</button>`,
            )
            .join('')}
        </div>
      </div>

      <div>
        <div class="meta" style="margin-bottom:4px;">字体</div>
        <div class="font-grid">
          ${fonts
            .map(
              (f) =>
                `<button class="reader-btn ${state.settings.fontFamily === f.id ? 'btn-primary' : ''}" data-set-font="${f.id}">${f.label}</button>`,
            )
            .join('')}
        </div>
      </div>

      <div>
        <div class="row-between">
          <span class="meta">字号</span>
          <span class="meta" data-range-label="fontSize">${state.settings.fontSize}px</span>
        </div>
        <input type="range" min="12" max="26" value="${state.settings.fontSize}" data-range-setting="fontSize" style="width:100%;" />
      </div>

      <div>
        <div class="row-between">
          <span class="meta">行距</span>
          <span class="meta" data-range-label="lineHeight">${state.settings.lineHeight.toFixed(1)}</span>
        </div>
        <input type="range" min="1.4" max="2.4" step="0.1" value="${state.settings.lineHeight}" data-range-setting="lineHeight" style="width:100%;" />
      </div>

      <div>
        <div class="row-between">
          <span class="meta">段距</span>
          <span class="meta" data-range-label="paragraphSpacing">${state.settings.paragraphSpacing}px</span>
        </div>
        <input type="range" min="6" max="24" step="2" value="${state.settings.paragraphSpacing}" data-range-setting="paragraphSpacing" style="width:100%;" />
      </div>

      <div>
        <div class="row-between">
          <span class="meta">正文宽度</span>
          <span class="meta" data-range-label="maxWidth">${state.settings.maxWidth}px</span>
        </div>
        <input type="range" min="480" max="1080" step="20" value="${state.settings.maxWidth}" data-range-setting="maxWidth" style="width:100%;" />
      </div>

      <label class="row" style="cursor:pointer;">
        <input type="checkbox" data-toggle-preload ${state.settings.autoPreload ? 'checked' : ''} />
        <span class="meta">自动预加载下一章</span>
      </label>

      <div class="meta">快捷键：← / → 切章 · Space 下翻 · Esc 关闭面板</div>
    </div>
  `
}

// ==================== 事件绑定 ====================

function bindShellEvents(): void {
  // 导航切换
  appEl.querySelectorAll<HTMLElement>('[data-nav]').forEach((el) => {
    el.addEventListener('click', () => {
      const next = el.dataset.nav as NavTab
      state.tab = next
      state.confirmDeleteBookId = null
      state.confirmDeleteSourceId = null
      render()
      if (next === 'search' && !state.searchKeyword.trim()) {
        void loadRecommendations()
      }
    })
  })

  // 导入本地书籍
  appEl.querySelectorAll<HTMLElement>('[data-action="import-local"]').forEach((el) => {
    el.addEventListener('click', () => void importLocalBooks())
  })

  // 书架打开/移除书籍
  appEl.querySelectorAll<HTMLElement>('[data-open-book]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return
      const book = state.books.find((b) => b.id === card.dataset.openBook)
      if (book) openBook(book)
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-ask-remove-book]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      state.confirmDeleteBookId = btn.dataset.askRemoveBook || null
      render()
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-confirm-remove-book]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      void removeBook(btn.dataset.confirmRemoveBook || '')
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-cancel-remove-book]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      state.confirmDeleteBookId = null
      render()
    })
  })

  // 搜书表单与选项
  const searchForm = document.getElementById('rwkk-search-form')
  const searchInput = document.getElementById('rwkk-search-input') as HTMLInputElement | null
  searchForm?.addEventListener('submit', (e) => {
    e.preventDefault()
    void runSearch(searchInput?.value || '')
  })
  appEl.querySelectorAll<HTMLElement>('[data-toggle-shuqi]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.onlyShuqi = btn.dataset.toggleShuqi === '1'
      if (state.searchKeyword.trim()) {
        void runSearch(state.searchKeyword)
      } else {
        render()
        if (state.onlyShuqi) void loadRecommendations()
      }
    })
  })
  appEl.querySelector('[data-action="clear-search"]')?.addEventListener('click', () => {
    clearSearchState()
    render()
    void loadRecommendations()
  })
  appEl.querySelector('[data-action="reload-recs"]')?.addEventListener('click', () => {
    void loadRecommendations(true)
  })

  const resolveItem = (token: string | undefined): SearchResult | undefined => {
    if (!token) return undefined
    const [bucket, idxStr] = token.split(':')
    const idx = Number(idxStr)
    return bucket === 'rec' ? state.recommendations[idx] : state.searchResults[idx]
  }
  appEl.querySelectorAll<HTMLElement>('[data-read-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = resolveItem(btn.dataset.readItem)
      if (item) void readSearchResultNow(item)
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-add-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = resolveItem(btn.dataset.addItem)
      if (item) void addOnlineBook(item)
    })
  })

  // 书源管理事件
  appEl.querySelector('[data-action="new-source"]')?.addEventListener('click', () => {
    state.editingSource = createBlankSource()
    render()
  })
  appEl.querySelectorAll('[data-action="toggle-import-modal"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.showImportModal = !state.showImportModal
      render()
    })
  })
  const importTextarea = document.getElementById('rwkk-import-json') as HTMLTextAreaElement | null
  importTextarea?.addEventListener('input', () => {
    state.importJsonDraft = importTextarea.value
  })
  appEl.querySelector('[data-action="submit-import-json"]')?.addEventListener('click', () => {
    void importSourcesFromText()
  })
  appEl.querySelector('[data-action="import-sources-file"]')?.addEventListener('click', () => {
    void importSourcesFromFile()
  })
  appEl.querySelector('[data-action="export-sources"]')?.addEventListener('click', () => {
    void exportSources()
  })
  appEl.querySelector('[data-action="reset-sources"]')?.addEventListener('click', () => {
    void resetDefaultSources()
  })

  appEl.querySelectorAll<HTMLInputElement>('[data-toggle-source]').forEach((chk) => {
    chk.addEventListener('change', () => {
      void toggleSource(chk.dataset.toggleSource || '', chk.checked)
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-test-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const src = state.sources.find((s) => s.id === btn.dataset.testSource)
      if (src) void testSource(src)
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-edit-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const src = state.sources.find((s) => s.id === btn.dataset.editSource)
      if (src) {
        state.editingSource = { ...src }
        render()
      }
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-ask-delete-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmDeleteSourceId = btn.dataset.askDeleteSource || null
      render()
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-confirm-delete-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void deleteSource(btn.dataset.confirmDeleteSource || '')
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-cancel-delete-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmDeleteSourceId = null
      render()
    })
  })

  // 书源编辑表单绑定
  appEl
    .querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[data-src-field]')
    .forEach((el) => {
      const handler = () => {
        if (!state.editingSource) return
        const key = el.dataset.srcField as keyof BookSource
        ;(state.editingSource as unknown as Record<string, unknown>)[key] = el.value
      }
      el.addEventListener('input', handler)
      el.addEventListener('change', handler)
    })
  appEl.querySelector('[data-action="save-edit-source"]')?.addEventListener('click', () => {
    void saveEditingSource()
  })
  appEl.querySelectorAll('[data-action="cancel-edit-source"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingSource = null
      render()
    })
  })
}

function bindReaderEvents(): void {
  const scrollEl = getReaderScrollEl()
  scrollEl?.addEventListener('scroll', scheduleSaveProgress)
  scrollEl?.addEventListener('click', () => {
    if (state.showToc || state.showStylePanel) {
      state.showToc = false
      state.showStylePanel = false
      renderKeepingReaderScroll()
    }
  })

  appEl.querySelectorAll<HTMLElement>('[data-reader-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.readerAction
      if (action === 'focus-sidebar') void focusSidebar()
      else if (action === 'prev') void openChapter(state.currentIndex - 1)
      else if (action === 'next') void openChapter(state.currentIndex + 1)
      else if (action === 'open-shuqi') void openShuqiExternal()
      else if (action === 'toggle-toc') {
        state.showStylePanel = false
        state.showToc = !state.showToc
        state.tocSearch = ''
        renderKeepingReaderScroll()
        if (state.showToc) {
          requestAnimationFrame(() => {
            appEl.querySelector('.toc-item.current')?.scrollIntoView({ block: 'center' })
          })
        }
      } else if (action === 'toggle-style') {
        state.showToc = false
        state.showStylePanel = !state.showStylePanel
        renderKeepingReaderScroll()
      } else if (action === 'close-overlays') {
        state.showToc = false
        state.showStylePanel = false
        renderKeepingReaderScroll()
      } else if (action === 'refresh') {
        const selected = state.chapters[state.currentIndex]
        if (selected) {
          void openChapter(state.currentIndex, true, getCurrentScrollProgress())
        } else {
          void loadActiveBook(true)
        }
      } else if (action === 'refresh-toc') {
        void loadActiveBook(true)
      } else if (action === 'retry') {
        if (state.chapters[state.currentIndex]) {
          void openChapter(state.currentIndex)
        } else {
          void loadActiveBook(true)
        }
      }
    })
  })

  // 目录筛选与点击跳转
  const tocSearchInput = document.getElementById('rwkk-toc-search') as HTMLInputElement | null
  const tocListEl = document.getElementById('rwkk-toc-list')
  const bindTocItems = () => {
    tocListEl?.querySelectorAll<HTMLElement>('[data-toc-index]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void openChapter(Number(btn.dataset.tocIndex))
      })
    })
  }
  bindTocItems()
  tocSearchInput?.addEventListener('input', () => {
    state.tocSearch = tocSearchInput.value
    if (tocListEl) {
      tocListEl.innerHTML = renderTocListItems()
      bindTocItems()
    }
  })

  // 主题与排版调整
  appEl.querySelectorAll<HTMLElement>('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void patchSettings('theme', btn.dataset.setTheme || 'ide')
    })
  })
  appEl.querySelectorAll<HTMLElement>('[data-set-font]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void patchSettings('fontFamily', btn.dataset.setFont || 'sans')
    })
  })
  appEl.querySelectorAll<HTMLInputElement>('[data-range-setting]').forEach((input) => {
    const key = input.dataset.rangeSetting as
      | 'fontSize'
      | 'lineHeight'
      | 'paragraphSpacing'
      | 'maxWidth'
    input.addEventListener('input', () => {
      const val = Number(input.value)
      state.settings = { ...state.settings, [key]: val }
      const labelEl = appEl.querySelector<HTMLElement>(`[data-range-label="${key}"]`)
      if (labelEl) {
        labelEl.textContent = key === 'lineHeight' ? val.toFixed(1) : `${val}px`
      }
      applyLiveTypographyStyles()
    })
    input.addEventListener('change', () => {
      void patchSettings(key, Number(input.value), true)
    })
  })
  const preloadChk = appEl.querySelector<HTMLInputElement>('[data-toggle-preload]')
  preloadChk?.addEventListener('change', () => {
    void patchSettings('autoPreload', preloadChk.checked, true)
  })
}

// 阅读器快捷键支持
window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (!state.activeBook) return
  const tag = (e.target as HTMLElement)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return

  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (e.repeat || state.loadingContent)) {
    return
  }
  if (e.key === 'ArrowRight') {
    e.preventDefault()
    void openChapter(state.currentIndex + 1)
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    void openChapter(state.currentIndex - 1)
  } else if (e.key === ' ') {
    const scrollEl = getReaderScrollEl()
    if (scrollEl) {
      e.preventDefault()
      scrollEl.scrollBy({ top: scrollEl.clientHeight * 0.85, behavior: 'smooth' })
    }
  } else if (e.key === 'Escape') {
    if (state.showToc || state.showStylePanel) {
      state.showToc = false
      state.showStylePanel = false
      renderKeepingReaderScroll()
    }
  }
})

// ==================== 初始化启动 ====================

async function bootstrap(): Promise<void> {
  if (isReaderMode) {
    await loadSettings()
    const active = await callHost<ShelfBook | null>('getActiveReaderBook').catch(() => null)
    if (active) {
      await switchReaderBook(active)
    } else {
      render()
    }
    return
  }

  await Promise.all([loadBookshelf(), loadSources(), loadSettings()])
  // 空书架且启用书旗时默认引导至搜书推荐页
  if (state.books.length === 0 && isShuqiEnabled() && state.tab === 'shelf') {
    state.tab = 'search'
    render()
    void loadRecommendations()
  }
}

void bootstrap()
