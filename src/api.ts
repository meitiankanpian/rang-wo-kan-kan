import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { register, unregisterAll } from '@tauri-apps/plugin-global-shortcut'
import type {
  AggregateSearchResponse,
  BookSource,
  ChapterContent,
  ChapterItem,
  ImportSourcesSummary,
  ReaderSettings,
  SearchResult,
  ShelfBook,
  SourceTestResult,
} from './types'

const isMobileDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)

export const api = {
  // Bookshelf
  getBookshelf: () => invoke<ShelfBook[]>('get_bookshelf'),
  addOnlineBook: (item: SearchResult) => invoke<ShelfBook>('add_online_book', { item }),
  importLocalBook: (filePath: string) => invoke<ShelfBook>('import_local_book', { filePath }),
  removeBook: (bookId: string) => invoke<void>('remove_book', { bookId }),
  updateReadingProgress: (
    bookId: string,
    chapterIndex: number,
    chapterTitle: string,
    scrollProgress: number,
  ) =>
    invoke<void>('update_reading_progress', {
      bookId,
      chapterIndex,
      chapterTitle,
      scrollProgress,
    }),

  // Search & Reader
  searchBooks: (keyword: string, sourceId?: string) =>
    invoke<AggregateSearchResponse>('search_books', { keyword, sourceId }),
  shuqiRecommendations: () => invoke<SearchResult[]>('shuqi_recommendations'),
  openShuqi: async (link: string) => {
    if (isMobileDevice()) {
      window.open(link, '_blank', 'noopener,noreferrer')
      return
    }
    return invoke<void>('open_shuqi', { link })
  },
  getBookChapters: (bookId: string, forceRefresh = false) =>
    invoke<ChapterItem[]>('get_book_chapters', { bookId, forceRefresh }),
  getChapterContent: (bookId: string, chapterIndex: number, forceRefresh = false) =>
    invoke<ChapterContent>('get_chapter_content', { bookId, chapterIndex, forceRefresh }),

  // Sources
  getSources: () => invoke<BookSource[]>('get_sources'),
  saveSource: (source: BookSource) => invoke<BookSource>('save_source', { source }),
  toggleSource: (id: string, enabled: boolean) => invoke<void>('toggle_source', { id, enabled }),
  deleteSource: (id: string) => invoke<void>('delete_source', { id }),
  importSourcesJson: (rawJson: string) =>
    invoke<ImportSourcesSummary>('import_sources_json', { rawJson }),
  exportSourcesJson: () => invoke<string>('export_sources_json'),
  testBookSource: (source: BookSource, keyword: string) =>
    invoke<SourceTestResult>('test_book_source', { source, keyword }),
  resetDefaultSources: () => invoke<BookSource[]>('reset_default_sources'),

  // Settings
  getSettings: () => invoke<ReaderSettings>('get_settings'),
  saveSettings: (settings: ReaderSettings) => invoke<ReaderSettings>('save_settings', { settings }),

  // Native Dialog: pick local txt/epub files
  pickLocalBookFiles: async (): Promise<string[]> => {
    const selected = await open({
      multiple: true,
      title: '选择本地小说文件（TXT / EPUB）',
      filters: [{ name: '电子书文件', extensions: ['txt', 'epub', 'md'] }],
    })
    if (!selected) return []
    return Array.isArray(selected) ? selected : [selected]
  },

  // Global Boss Key (toggle window hide/show, desktop only)
  setupBossKey: async (shortcut: string): Promise<void> => {
    if (isMobileDevice()) return
    try {
      await unregisterAll()
      if (!shortcut || !shortcut.trim()) return
      await register(shortcut.trim(), async (event) => {
        if (event.state === 'Pressed') {
          const win = getCurrentWindow()
          const visible = await win.isVisible()
          if (visible) {
            await win.hide()
          } else {
            await win.show()
            await win.setFocus()
          }
        }
      })
    } catch (err) {
      console.warn('注册老板键失败:', err)
    }
  },

  // Stealth / Mini Window toggle (desktop only)
  setStealthWindowMode: async (enabled: boolean, alwaysOnTop = true): Promise<void> => {
    if (isMobileDevice()) return
    try {
      const win = getCurrentWindow()
      if (enabled) {
        await win.setSize(new LogicalSize(460, 560))
        await win.setAlwaysOnTop(alwaysOnTop)
      } else {
        await win.setAlwaysOnTop(false)
        await win.setSize(new LogicalSize(1160, 760))
      }
    } catch (err) {
      console.warn('切换窗口模式失败:', err)
    }
  },
}
