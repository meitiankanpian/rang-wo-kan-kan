<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  Library,
  Search,
  Database,
  Settings,
  FolderPlus,
  BookOpen,
  DownloadCloud,
  X,
} from 'lucide-vue-next'
import { api } from './api'
import { useUpdater } from './composables/useUpdater'
import { SHUQI_ID } from './types'
import BookshelfView from './components/BookshelfView.vue'
import SearchView from './components/SearchView.vue'
import SourcesView from './components/SourcesView.vue'
import ReaderView from './components/ReaderView.vue'
import SettingsView from './components/SettingsView.vue'
import type {
  BookSource,
  ReaderSettings,
  SearchResult,
  ShelfBook,
  SourceSearchStatus,
} from './types'

type NavTab = 'shelf' | 'search' | 'sources' | 'settings'

const activeTab = ref<NavTab>('shelf')
const books = ref<ShelfBook[]>([])
const loadingShelf = ref(false)
const sources = ref<BookSource[]>([])

const activeBook = ref<ShelfBook | null>(null)
const stealthMode = ref(false)

// Search state preserved across tab switches
const searchKeyword = ref('')
const shuqiEnabled = computed(() => sources.value.some(s => s.id === SHUQI_ID && s.sourceType === 'shuqi' && s.enabled))
const onlyShuqi = ref(true)
const recommendations = ref<SearchResult[]>([])
const recommendationsError = ref('')
const loadingRecommendations = ref(false)
let searchRequest = 0
const searching = ref(false)
const searchResults = ref<SearchResult[]>([])
const searchStatuses = ref<SourceSearchStatus[]>([])

// Reader settings
const settings = ref<ReaderSettings>({
  theme: 'paper',
  fontFamily: 'serif',
  fontSize: 19,
  lineHeight: 1.9,
  maxWidth: 780,
  paragraphSpacing: 16,
  bossKey: 'CommandOrControl+Shift+H',
  stealthOpacity: 0.92,
  autoPreload: true,
})

// Toast notifications
const toastMsg = ref('')
let toastTimer: number | null = null
function showToast(msg: string) {
  toastMsg.value = msg
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastMsg.value = ''
  }, 3200)
}

const {
  availableUpdate,
  dismissed: updateDismissed,
  downloading: updatingApp,
  downloadProgress: updateProgress,
  statusText: updateStatusText,
  loadVersion,
  checkForUpdates,
  installUpdateAndRelaunch,
  dismissBanner,
} = useUpdater()

const enabledSourceCount = computed(() => sources.value.filter((s) => s.enabled).length)
const shelfBookUrls = computed(() => {
  const set = new Set<string>()
  for (const b of books.value) {
    if (b.bookType === 'online') {
      set.add(`${b.sourceId}::${b.bookUrl}`)
    }
  }
  return set
})

async function loadBookshelf() {
  loadingShelf.value = true
  try {
    books.value = await api.getBookshelf()
  } catch (e: any) {
    showToast(`加载书架失败：${e}`)
  } finally {
    loadingShelf.value = false
  }
}

async function loadSources() {
  try {
    const previous = shuqiEnabled.value
    sources.value = await api.getSources()
    if (previous !== shuqiEnabled.value) {
      onlyShuqi.value = shuqiEnabled.value
      clearSearch()
    }
  } catch (e: any) {
    showToast(`加载书源失败：${e}`)
  }
}

async function loadSettings() {
  try {
    settings.value = await api.getSettings()
    await api.setupBossKey(settings.value.bossKey)
  } catch (e: any) {
    console.warn('读取设置失败:', e)
  }
}

async function handleSaveSettings(next: ReaderSettings) {
  try {
    settings.value = await api.saveSettings(next)
    await api.setupBossKey(settings.value.bossKey)
    showToast('设置已保存并生效')
  } catch (e: any) {
    showToast(`保存设置失败：${e}`)
  }
}

async function handleReaderSettingsChange(next: ReaderSettings) {
  settings.value = next
  try {
    await api.saveSettings(next)
  } catch {
    // ignore transient errors
  }
}

async function loadRecommendations() {
  if (!shuqiEnabled.value || loadingRecommendations.value || recommendations.value.length) return
  loadingRecommendations.value = true
  recommendationsError.value = ''
  try {
    recommendations.value = await api.shuqiRecommendations()
  } catch (e) {
    recommendationsError.value = String(e)
  } finally {
    loadingRecommendations.value = false
  }
}

function clearSearch() {
  searchRequest++
  searching.value = false
  searchKeyword.value = ''
  searchResults.value = []
  searchStatuses.value = []
}

async function handleSearch(keyword: string) {
  const request = ++searchRequest
  searchKeyword.value = keyword
  searching.value = true
  try {
    const resp = await api.searchBooks(keyword, shuqiEnabled.value && onlyShuqi.value ? SHUQI_ID : undefined)
    if (request !== searchRequest) return
    searchResults.value = resp.results
    searchStatuses.value = resp.statuses
  } catch (e: any) {
    if (request === searchRequest) showToast(`搜索出错：${e}`)
  } finally {
    if (request === searchRequest) searching.value = false
  }
}

async function handleAddOnlineBook(item: SearchResult): Promise<ShelfBook | null> {
  try {
    const saved = await api.addOnlineBook(item)
    await loadBookshelf()
    showToast(`《${saved.title}》已加入书架`)
    return saved
  } catch (e: any) {
    showToast(`加入书架失败：${e}`)
    return null
  }
}

async function handleReadNow(item: SearchResult) {
  const saved = books.value.find(b => b.sourceId === item.sourceId && b.bookUrl === item.bookUrl)
    ?? await handleAddOnlineBook(item)
  if (saved) {
    activeBook.value = saved
  }
}

async function handleImportLocal() {
  try {
    const paths = await api.pickLocalBookFiles()
    if (paths.length === 0) return
    let count = 0
    let lastImported: ShelfBook | null = null
    for (const p of paths) {
      lastImported = await api.importLocalBook(p)
      count += 1
    }
    await loadBookshelf()
    showToast(`成功导入 ${count} 本本地书籍`)
    if (count === 1 && lastImported) {
      activeBook.value = lastImported
    }
  } catch (e: any) {
    showToast(`导入失败：${e}`)
  }
}

async function handleRemoveBook(bookId: string) {
  try {
    await api.removeBook(bookId)
    await loadBookshelf()
    showToast('已移出书架')
  } catch (e: any) {
    showToast(`移除失败：${e}`)
  }
}

async function handleCloseReader() {
  if (stealthMode.value) {
    stealthMode.value = false
    await api.setStealthWindowMode(false)
  }
  activeBook.value = null
  await loadBookshelf()
}

async function handleToggleStealth() {
  stealthMode.value = !stealthMode.value
  await api.setStealthWindowMode(stealthMode.value, true)
}

const navItems: { id: NavTab; label: string; icon: any }[] = [
  { id: 'shelf', label: '我的书架', icon: Library },
  { id: 'search', label: '在线搜书', icon: Search },
  { id: 'sources', label: '书源管理', icon: Database },
  { id: 'settings', label: '偏好设置', icon: Settings },
]

onMounted(async () => {
  await Promise.all([loadBookshelf(), loadSources(), loadSettings(), loadVersion()])
  if (!books.value.length && shuqiEnabled.value && activeTab.value === 'shelf') activeTab.value = 'search'
  window.setTimeout(() => {
    checkForUpdates(true)
  }, 2000)
})
</script>

<template>
  <div class="h-screen w-screen overflow-hidden bg-[#faf8f5] text-stone-800 relative">
    <!-- Immersive Reader Mode -->
    <ReaderView
      v-if="activeBook"
      :book="activeBook"
      :settings="settings"
      :stealth-mode="stealthMode"
      @close="handleCloseReader"
      @update-settings="handleReaderSettingsChange"
      @toggle-stealth="handleToggleStealth"
      @toast="showToast"
    />

    <!-- Main App Shell (Desktop Sidebar + Mobile Bottom Nav) -->
    <div v-else class="h-full flex flex-col md:flex-row">
      <!-- Mobile Top Bar -->
      <header class="md:hidden shrink-0 h-12 px-4 bg-[#f2eee7] border-b border-stone-200/80 flex items-center justify-between select-none">
        <div class="flex items-center gap-2">
          <div class="w-6 h-6 rounded-lg bg-stone-900 text-amber-400 flex items-center justify-center shadow-sm">
            <BookOpen class="w-3.5 h-3.5" />
          </div>
          <span class="font-bold text-sm tracking-tight text-stone-800">让我看看</span>
        </div>
        <button
          @click="handleImportLocal"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-white border border-stone-200 text-stone-700"
        >
          <FolderPlus class="w-3.5 h-3.5 text-amber-600" />
          导入本地
        </button>
      </header>

      <!-- Desktop Left Sidebar -->
      <aside class="hidden md:flex w-56 shrink-0 bg-[#f2eee7] border-r border-stone-200/80 flex-col select-none">
        <!-- macOS Traffic Lights Safe Area + Draggable Title -->
        <div
          data-tauri-drag-region
          class="h-14 pt-6 px-5 flex items-center gap-2.5 shrink-0"
        >
          <div class="w-7 h-7 rounded-lg bg-stone-900 text-amber-400 flex items-center justify-center shadow-sm">
            <BookOpen class="w-4 h-4" />
          </div>
          <span class="font-bold text-base tracking-tight text-stone-800" data-tauri-drag-region>
            让我看看
          </span>
        </div>

        <!-- Nav Links -->
        <nav class="flex-1 px-3 py-4 space-y-1">
          <button
            v-for="item in navItems"
            :key="item.id"
            @click="activeTab = item.id"
            class="w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition"
            :class="
              activeTab === item.id
                ? 'bg-white text-stone-900 shadow-sm border border-stone-200/70'
                : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900'
            "
          >
            <span class="inline-flex items-center gap-2.5">
              <component
                :is="item.icon"
                class="w-4 h-4"
                :class="activeTab === item.id ? 'text-amber-600' : 'text-stone-500'"
              />
              {{ item.label }}
            </span>

            <span
              v-if="item.id === 'shelf' && books.length > 0"
              class="text-[11px] px-1.5 py-0.5 rounded-md bg-stone-200/70 text-stone-600"
            >
              {{ books.length }}
            </span>
            <span
              v-if="item.id === 'sources'"
              class="text-[11px] px-1.5 py-0.5 rounded-md bg-amber-100/80 text-amber-800"
            >
              {{ enabledSourceCount }}
            </span>
          </button>
        </nav>

        <!-- Sidebar Footer -->
        <div class="p-3 border-t border-stone-200/80 space-y-2">
          <button
            @click="handleImportLocal"
            class="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white border border-stone-200 text-stone-700 hover:border-amber-400 hover:text-stone-900 shadow-xs transition"
          >
            <FolderPlus class="w-3.5 h-3.5 text-amber-600" />
            快速导入 TXT / EPUB
          </button>
          <p class="text-[10px] text-center text-stone-400 font-mono">
            老板键: {{ settings.bossKey }}
          </p>
        </div>
      </aside>

      <!-- Right Main Content -->
      <main class="flex-1 min-w-0 min-h-0 flex flex-col bg-[#faf8f5]">
        <!-- Subtle top drag region (desktop only) -->
        <div data-tauri-drag-region class="hidden md:block h-3 shrink-0" />

        <div class="flex-1 min-h-0">
          <BookshelfView
            v-if="activeTab === 'shelf'"
            :books="books"
            :loading="loadingShelf"
            @open-book="activeBook = $event"
            @remove-book="handleRemoveBook"
            @import-local="handleImportLocal"
            @go-search="activeTab = 'search'"
          />

          <SearchView
            v-else-if="activeTab === 'search'"
            :initial-keyword="searchKeyword"
            :shuqi-enabled="shuqiEnabled"
            v-model:only-shuqi="onlyShuqi"
            :recommendations="recommendations"
            :recommendations-error="recommendationsError"
            :loading-recommendations="loadingRecommendations"
            @recommend="loadRecommendations"
            @clear="clearSearch"
            :searching="searching"
            :results="searchResults"
            :statuses="searchStatuses"
            :enabled-source-count="enabledSourceCount"
            :shelf-book-urls="shelfBookUrls"
            @search="handleSearch"
            @add-book="handleAddOnlineBook"
            @read-now="handleReadNow"
            @go-sources="activeTab = 'sources'"
          />

          <SourcesView
            v-else-if="activeTab === 'sources'"
            :sources="sources"
            @refresh="loadSources"
            @toast="showToast"
          />

          <SettingsView
            v-else-if="activeTab === 'settings'"
            :settings="settings"
            @save="handleSaveSettings"
            @toast="showToast"
          />
        </div>
      </main>

      <!-- Mobile Bottom Tab Bar -->
      <nav class="md:hidden shrink-0 bg-[#f2eee7] border-t border-stone-200/80 grid grid-cols-4 px-2 py-1.5 select-none">
        <button
          v-for="item in navItems"
          :key="item.id"
          @click="activeTab = item.id"
          class="flex flex-col items-center justify-center gap-0.5 py-1 rounded-lg text-[11px] font-medium transition"
          :class="activeTab === item.id ? 'text-amber-700 font-semibold' : 'text-stone-500'"
        >
          <component :is="item.icon" class="w-4 h-4" />
          <span>{{ item.label.replace('我的', '').replace('在线', '').replace('管理', '').replace('偏好', '') }}</span>
        </button>
      </nav>
    </div>

    <!-- Auto Update Banner -->
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0 translate-y-3"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 translate-y-3"
    >
      <div
        v-if="availableUpdate && !updateDismissed"
        class="fixed bottom-5 right-5 z-50 w-80 rounded-2xl bg-white border border-amber-300 shadow-2xl p-4 space-y-3 text-xs"
      >
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2 text-stone-900 font-semibold text-sm">
            <DownloadCloud class="w-4 h-4 text-amber-600 shrink-0" />
            <span>发现新版本 v{{ availableUpdate.version }}</span>
          </div>
          <button
            v-if="!updatingApp"
            @click="dismissBanner"
            class="p-0.5 rounded hover:bg-stone-100 text-stone-400"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <p v-if="availableUpdate.body" class="text-stone-500 line-clamp-3 leading-relaxed whitespace-pre-line">
          {{ availableUpdate.body }}
        </p>

        <div v-if="updatingApp" class="space-y-1.5">
          <div class="h-1.5 w-full bg-stone-100 rounded-full overflow-hidden">
            <div
              class="h-full bg-amber-600 transition-all duration-150"
              :style="{ width: `${updateProgress}%` }"
            />
          </div>
          <div class="flex justify-between text-[11px] text-stone-500">
            <span>{{ updateStatusText || '正在下载更新...' }}</span>
            <span class="font-mono">{{ updateProgress }}%</span>
          </div>
        </div>

        <div v-else class="flex items-center justify-end gap-2">
          <button
            @click="dismissBanner"
            class="px-3 py-1.5 rounded-lg text-stone-600 hover:bg-stone-100 transition"
          >
            稍后再说
          </button>
          <button
            @click="installUpdateAndRelaunch(showToast)"
            class="px-3.5 py-1.5 rounded-lg font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 shadow-xs transition"
          >
            立即更新并重启
          </button>
        </div>
      </div>
    </Transition>

    <!-- Floating Toast -->
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0 translate-y-2"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 translate-y-2"
    >
      <div
        v-if="toastMsg"
        class="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-stone-900/95 text-amber-50 text-xs font-medium shadow-xl backdrop-blur-md"
      >
        {{ toastMsg }}
      </div>
    </Transition>
  </div>
</template>
