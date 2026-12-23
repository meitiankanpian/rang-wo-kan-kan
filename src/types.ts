export const SHUQI_ID = 'builtin-shuqi'

export type BookSourceType = 'shuqi' | 'wikisource' | 'gutendex' | 'opds' | 'html' | 'json_api'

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

export interface SourceSearchStatus {
  sourceId: string
  sourceName: string
  count: number
  elapsedMs: number
  error: string | null
}

export interface AggregateSearchResponse {
  results: SearchResult[]
  statuses: SourceSearchStatus[]
}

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

export interface ChapterItem {
  index: number
  title: string
  url: string
  vip: boolean
}

export interface ChapterContent {
  index: number
  title: string
  content: string
  totalChapters: number
}

export interface ReaderSettings {
  theme: 'paper' | 'light' | 'green' | 'dark' | string
  fontFamily: 'sans' | 'serif' | 'kaiti' | string
  fontSize: number
  lineHeight: number
  maxWidth: number
  paragraphSpacing: number
  bossKey: string
  stealthOpacity: number
  autoPreload: boolean
}

export interface SourceTestResult {
  ok: boolean
  elapsedMs: number
  count: number
  sampleResults: SearchResult[]
  message: string
}

export interface ImportSourcesSummary {
  imported: number
  skipped: number
  message: string
}
