// VS Code 侧边栏 WebviewViewProvider：负责渲染侧边栏界面并处理前端 RPC 调用
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import * as vscode from 'vscode'
import { parseLocalFile } from './localParser.js'
import {
  fetchShuqiFreeChapterContent,
  shuqiRecommendations,
  validateOfficialShuqiUrl,
} from './shuqi.js'
import {
  aggregateSearch,
  downloadAndSplitFullText,
  fetchOnlineChapterContent,
  fetchOnlineChapters,
  testSingleSource,
} from './sourceEngine.js'
import type { ReaderStorage } from './storage.js'
import {
  SHUQI_ID,
  type BookSource,
  type ChapterContent,
  type ChapterItem,
  type HostEventMessage,
  type ReaderSettings,
  type RpcRequestMessage,
  type RpcResponseMessage,
  type SearchResult,
  type ShelfBook,
} from './types.js'

/** 侧边栏 Webview 与主编辑区阅读 Tab 控制器 */
export class SidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'rangWoKanKan.sidebar'
  private view?: vscode.WebviewView
  private readerPanel?: vscode.WebviewPanel
  private currentReaderBook: ShelfBook | null = null

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly storage: ReaderStorage,
  ) {}

  /** VS Code 首次展开侧边栏时挂载 Webview 内容与消息监听 */
  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    }
    webviewView.webview.html = this.buildWebviewHtml(webviewView.webview, 'sidebar')

    webviewView.webview.onDidReceiveMessage(async (msg: unknown) => {
      if (!msg || typeof msg !== 'object') return
      const req = msg as RpcRequestMessage
      if (req.type !== 'rpc' || typeof req.id !== 'number' || typeof req.method !== 'string') {
        return
      }
      await this.dispatchRpc(webviewView.webview, req)
    })

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined
      }
    })
  }

  /** 在 IDE 主编辑区打开或复用阅读标签页 */
  public openBookInEditor(book: ShelfBook): void {
    // 优先取存储中的最新进度，防止侧边栏持有旧快照
    const latest = this.storage.getBook(book.id) || book
    this.currentReaderBook = latest

    if (this.readerPanel) {
      this.readerPanel.title = `《${latest.title}》`
      this.readerPanel.reveal(vscode.ViewColumn.Active)
      this.readerPanel.webview.postMessage({
        type: 'host-event',
        event: 'open-book',
        payload: latest,
      } satisfies HostEventMessage)
      return
    }

    const panel = vscode.window.createWebviewPanel(
      'rangWoKanKan.reader',
      `《${latest.title}》`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
      },
    )
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.svg')
    panel.webview.html = this.buildWebviewHtml(panel.webview, 'reader')

    panel.webview.onDidReceiveMessage(async (msg: unknown) => {
      if (!msg || typeof msg !== 'object') return
      const req = msg as RpcRequestMessage
      if (req.type !== 'rpc' || typeof req.id !== 'number' || typeof req.method !== 'string') {
        return
      }
      await this.dispatchRpc(panel.webview, req)
    })

    panel.onDidDispose(() => {
      if (this.readerPanel === panel) {
        this.readerPanel = undefined
      }
      this.postSidebarEvent({ type: 'host-event', event: 'shelf-updated', payload: { silent: true } })
    })

    this.readerPanel = panel
  }

  /** 由命令面板或视图标题栏按钮触发的本地书籍导入流程 */
  public async triggerImportLocal(): Promise<void> {
    try {
      const imported = await this.pickAndImportLocalBooks()
      if (imported.length === 0) return
      const lastBook = imported[imported.length - 1]
      if (imported.length === 1 && lastBook) {
        this.openBookInEditor(lastBook)
      }
      this.postSidebarEvent({
        type: 'host-event',
        event: 'shelf-updated',
        payload: { count: imported.length },
      })
      if (!this.view) {
        vscode.window.showInformationMessage(`已导入 ${imported.length} 本本地书籍到「让我看看」`)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      vscode.window.showErrorMessage(`导入失败：${message}`)
    }
  }

  /** 向当前活跃侧边栏 Webview 推送宿主事件 */
  private postSidebarEvent(event: HostEventMessage): void {
    this.view?.webview.postMessage(event)
  }

  /** 统一分发 Webview RPC 请求并返回结构化结果 */
  private async dispatchRpc(webview: vscode.Webview, req: RpcRequestMessage): Promise<void> {
    const params = req.params || {}
    let response: RpcResponseMessage
    try {
      const data = await this.handleRpcMethod(req.method, params)
      response = { type: 'rpc-result', id: req.id, ok: true, data }
    } catch (err) {
      response = {
        type: 'rpc-result',
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
    await webview.postMessage(response)
  }

  /** 执行具体的业务 RPC 方法 */
  private async handleRpcMethod(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    switch (method) {
      // ==================== 书架 ====================
      case 'getBookshelf':
        return this.storage.listBooks()

      case 'addOnlineBook':
        return this.addOnlineBook(params.item as SearchResult)

      case 'importLocalFiles':
        return this.pickAndImportLocalBooks()

      case 'removeBook': {
        const bookId = String(params.bookId || '')
        this.storage.removeBook(bookId)
        // 若正在主编辑区阅读被移除的书籍，则同步关闭该阅读标签页
        if (this.currentReaderBook?.id === bookId) {
          this.currentReaderBook = null
          this.readerPanel?.dispose()
        }
        return null
      }

      case 'updateReadingProgress':
        this.storage.updateReadingProgress(
          String(params.bookId || ''),
          Number(params.chapterIndex || 0),
          String(params.chapterTitle || ''),
          Number(params.scrollProgress || 0),
        )
        this.postSidebarEvent({
          type: 'host-event',
          event: 'shelf-updated',
          payload: { silent: true },
        })
        return null

      case 'openBookInEditor': {
        const book = params.book as ShelfBook | undefined
        if (!book?.id) throw new Error('无效的书籍数据')
        this.openBookInEditor(book)
        return null
      }

      case 'getActiveReaderBook':
        return this.currentReaderBook
          ? this.storage.getBook(this.currentReaderBook.id) || this.currentReaderBook
          : null

      case 'focusSidebar':
        await vscode.commands.executeCommand('workbench.view.extension.rangWoKanKan')
        return null

      // ==================== 搜书与阅读 ====================
      case 'shuqiRecommendations': {
        const source = this.storage.getSource(SHUQI_ID)
        if (!source || !source.enabled || source.sourceType !== 'shuqi') {
          throw new Error('书旗书源未启用')
        }
        return shuqiRecommendations(source)
      }

      case 'searchBooks': {
        const keyword = String(params.keyword || '').trim()
        if (!keyword) return { results: [], statuses: [] }
        const sourceId = typeof params.sourceId === 'string' ? params.sourceId : undefined
        let sources = this.storage.listSources()
        if (sourceId) {
          sources = sources.filter((s) => s.id === sourceId)
        }
        return aggregateSearch(sources, keyword)
      }

      case 'getBookChapters':
        return this.getBookChapters(
          String(params.bookId || ''),
          Boolean(params.forceRefresh),
        )

      case 'getChapterContent':
        return this.getChapterContent(
          String(params.bookId || ''),
          Number(params.chapterIndex || 0),
          Boolean(params.forceRefresh),
        )

      case 'openShuqi': {
        const safeUrl = validateOfficialShuqiUrl(String(params.link || ''))
        await vscode.env.openExternal(vscode.Uri.parse(safeUrl))
        return null
      }

      // ==================== 书源管理 ====================
      case 'getSources':
        return this.storage.listSources()

      case 'saveSource':
        return this.storage.upsertSource(params.source as BookSource)

      case 'toggleSource':
        this.storage.toggleSource(String(params.id || ''), Boolean(params.enabled))
        return null

      case 'deleteSource':
        this.storage.deleteSource(String(params.id || ''))
        return null

      case 'importSourcesJson':
        return this.storage.importSourcesJson(String(params.rawJson || ''))

      case 'importSourcesFile': {
        const uris = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: '导入书源 JSON',
          filters: { '书源 JSON 文件': ['json'] },
        })
        if (!uris || uris.length === 0) return null
        const raw = readFileSync(uris[0].fsPath, 'utf8')
        return this.storage.importSourcesJson(raw)
      }

      case 'exportSourcesJson': {
        const json = this.storage.exportSourcesJson()
        const target = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file('rang-wo-kan-kan-sources.json'),
          saveLabel: '导出书源',
          filters: { JSON: ['json'] },
        })
        if (target) {
          writeFileSync(target.fsPath, json, 'utf8')
          return { savedPath: target.fsPath }
        }
        // 用户取消保存对话框时退回剪贴板复制提示
        await vscode.env.clipboard.writeText(json)
        return { copied: true }
      }

      case 'testBookSource':
        return testSingleSource(
          params.source as BookSource,
          String(params.keyword || '红楼梦'),
        )

      case 'resetDefaultSources':
        return this.storage.resetDefaultSources()

      // ==================== 阅读设置 ====================
      case 'getSettings':
        return this.storage.getSettings()

      case 'saveSettings':
        return this.storage.saveSettings(params.settings as ReaderSettings)

      default:
        throw new Error(`未知操作: ${method}`)
    }
  }

  /** 将在线搜索结果加入书架（已存在则直接返回旧条目） */
  private addOnlineBook(item: SearchResult): ShelfBook {
    const existing = this.storage.findOnlineBook(item.sourceId, item.bookUrl)
    if (existing) return existing

    const now = Math.floor(Date.now() / 1000)
    const book: ShelfBook = {
      id: `book-${randomUUID()}`,
      title: item.title,
      author: item.author,
      coverUrl: item.coverUrl,
      intro: item.intro,
      bookType: 'online',
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      bookUrl: item.bookUrl,
      localPath: '',
      currentChapterIndex: 0,
      currentChapterTitle: item.latestChapter,
      totalChapters: 0,
      scrollProgress: 0,
      lastReadAt: now,
      createdAt: now,
    }
    return this.storage.upsertBook(book)
  }

  /** 打开系统文件选择器并批量解析导入本地 TXT / EPUB / MD 电子书 */
  private async pickAndImportLocalBooks(): Promise<ShelfBook[]> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: '导入书籍',
      title: '选择本地小说文件（TXT / EPUB / MD）',
      filters: { 电子书文件: ['txt', 'epub', 'md'] },
    })
    if (!uris || uris.length === 0) return []

    const imported: ShelfBook[] = []
    for (const uri of uris) {
      const parsed = parseLocalFile(uri.fsPath)
      const now = Math.floor(Date.now() / 1000)
      const bookId = `local-${randomUUID()}`
      const book: ShelfBook = {
        id: bookId,
        title: parsed.title,
        author: parsed.author,
        coverUrl: '',
        intro: parsed.intro,
        bookType: 'local',
        sourceId: 'local',
        sourceName: '本地导入',
        bookUrl: '',
        localPath: uri.fsPath,
        currentChapterIndex: 0,
        currentChapterTitle: parsed.chapters[0]?.title || '',
        totalChapters: parsed.chapters.length,
        scrollProgress: 0,
        lastReadAt: now,
        createdAt: now,
      }
      this.storage.upsertBook(book)
      this.storage.saveFullChapters(
        bookId,
        parsed.chapters.map((c) => ({ title: c.title, url: '', content: c.content })),
      )
      imported.push(book)
    }
    return imported
  }

  /** 获取书籍目录（本地书或命中缓存直接返回，在线书按书源抓取并缓存） */
  private async getBookChapters(bookId: string, forceRefresh: boolean): Promise<ChapterItem[]> {
    const book = this.storage.getBook(bookId)
    if (!book) throw new Error('找不到该书籍')

    const cached = this.storage.getCachedChapters(bookId)
    if (book.bookType === 'local' || (cached.length > 0 && !forceRefresh)) {
      return cached
    }

    const source = this.storage.getSource(book.sourceId)
    if (!source) {
      throw new Error(`找不到该书对应的书源 (${book.sourceName})`)
    }

    // Gutendex 与 OPDS 全本纯文本下载后本地自动分章
    if (source.sourceType === 'gutendex' || source.sourceType === 'opds') {
      const parsed = await downloadAndSplitFullText(source, book.bookUrl)
      this.storage.saveFullChapters(
        bookId,
        parsed.map((c) => ({ title: c.title, url: '', content: c.content })),
      )
      return this.storage.getCachedChapters(bookId)
    }

    const onlineChapters = await fetchOnlineChapters(source, book.bookUrl)
    if (onlineChapters.length === 0) {
      throw new Error('未能获取到该书的章节目录，请检查书源目录规则')
    }
    this.storage.saveChaptersMetadata(bookId, onlineChapters)
    return onlineChapters
  }

  /** 获取单章正文内容（优先命中本地缓存，缺失时实时抓取并回写缓存） */
  private async getChapterContent(
    bookId: string,
    chapterIndex: number,
    forceRefresh: boolean,
  ): Promise<ChapterContent> {
    const book = this.storage.getBook(bookId)
    if (!book) throw new Error('找不到该书籍')

    const cached = this.storage.getCachedChapter(bookId, chapterIndex)
    if (!cached) {
      throw new Error(`找不到第 ${chapterIndex + 1} 章`)
    }
    if (cached.vip) {
      throw new Error('本章为 VIP 章节，请到书旗登录后阅读。')
    }

    if ((!forceRefresh || book.bookType === 'local') && cached.content?.trim()) {
      return {
        index: chapterIndex,
        title: cached.title,
        content: cached.content,
        totalChapters: book.totalChapters,
      }
    }

    if (book.bookType === 'local') {
      return {
        index: chapterIndex,
        title: cached.title,
        content: '（本章节暂无内容）',
        totalChapters: book.totalChapters,
      }
    }

    const source = this.storage.getSource(book.sourceId)
    if (!source) {
      throw new Error(`找不到对应书源 (${book.sourceName})`)
    }

    const fetched =
      source.sourceType === 'shuqi'
        ? await fetchShuqiFreeChapterContent(cached.url)
        : await fetchOnlineChapterContent(source, cached.url)

    this.storage.saveChapterContent(bookId, chapterIndex, cached.url, fetched)
    return {
      index: chapterIndex,
      title: cached.title,
      content: fetched,
      totalChapters: book.totalChapters,
    }
  }

  /** 生成带严格 CSP 的 Webview HTML 入口（区分侧边栏模式与主编辑区阅读模式） */
  private buildWebviewHtml(webview: vscode.Webview, mode: 'sidebar' | 'reader'): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
    )
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.css'),
    )
    const nonce = randomBytes(16).toString('base64')

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>让我看看</title>
</head>
<body>
  <div id="app" data-mode="${mode}"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
  }
}
