// 与原 Tauri 客户端保持兼容的数据模型定义及 Webview 通信协议类型

/** 内置书旗书源固定标识 */
export const SHUQI_ID = 'builtin-shuqi'

/** 支持的书源引擎类型 */
export type BookSourceType = 'shuqi' | 'wikisource' | 'gutendex' | 'opds' | 'html' | 'json_api'

/** 书源配置结构（与主工程 BookSource JSON 完全兼容） */
export interface BookSource {
  id: string
  name: string
  sourceType: BookSourceType | string
  baseUrl: string
  enabled: boolean
  groupName: string
  charset: string
  searchUrl: string
  searchMethod: string
  searchBody: string
  ruleSearchList: string
  ruleSearchName: string
  ruleSearchAuthor: string
  ruleSearchUrl: string
  ruleSearchCover: string
  ruleSearchIntro: string
  ruleSearchLatest: string
  ruleTocUrl: string
  ruleTocList: string
  ruleTocTitle: string
  ruleTocLink: string
  ruleContent: string
  ruleContentReplace: string
  headersJson: string
  createdAt: number
}

/** 单条搜书/推荐结果 */
export interface SearchResult {
  sourceId: string
  sourceName: string
  title: string
  author: string
  bookUrl: string
  coverUrl: string
  intro: string
  latestChapter: string
}

/** 聚合搜索时单个书源的执行状态 */
export interface SourceSearchStatus {
  sourceId: string
  sourceName: string
  count: number
  elapsedMs: number
  error: string | null
}

/** 聚合搜索响应结构 */
export interface AggregateSearchResponse {
  results: SearchResult[]
  statuses: SourceSearchStatus[]
}

/** 书架书籍条目 */
export interface ShelfBook {
  id: string
  title: string
  author: string
  coverUrl: string
  intro: string
  bookType: 'online' | 'local' | string
  sourceId: string
  sourceName: string
  bookUrl: string
  localPath: string
  currentChapterIndex: number
  currentChapterTitle: string
  totalChapters: number
  scrollProgress: number
  lastReadAt: number
  createdAt: number
}

/** 章节目录项 */
export interface ChapterItem {
  index: number
  title: string
  url: string
  vip: boolean
}

/** 章节正文响应 */
export interface ChapterContent {
  index: number
  title: string
  content: string
  totalChapters: number
}

/** 阅读器排版与主题配置 */
export interface ReaderSettings {
  theme: 'ide' | 'paper' | 'light' | 'green' | 'dark' | string
  fontFamily: 'sans' | 'serif' | 'kaiti' | string
  fontSize: number
  lineHeight: number
  maxWidth: number
  paragraphSpacing: number
  autoPreload: boolean
}

/** 单书源测试结果 */
export interface SourceTestResult {
  ok: boolean
  elapsedMs: number
  count: number
  sampleResults: SearchResult[]
  message: string
}

/** 书源 JSON 导入统计 */
export interface ImportSourcesSummary {
  imported: number
  skipped: number
  message: string
}

/** 持久化存储的章节完整记录（含正文缓存） */
export interface StoredChapter extends ChapterItem {
  content: string | null
}

/** Webview 发往 Extension Host 的 RPC 请求消息 */
export interface RpcRequestMessage {
  type: 'rpc'
  id: number
  method: string
  params?: Record<string, unknown>
}

/** Extension Host 返回给 Webview 的 RPC 响应消息 */
export interface RpcResponseMessage {
  type: 'rpc-result'
  id: number
  ok: boolean
  data?: unknown
  error?: string
}

/** Extension Host 主动推送给 Webview 的事件消息 */
export interface HostEventMessage {
  type: 'host-event'
  event: 'shelf-updated' | 'open-book' | 'toast'
  payload?: unknown
}
