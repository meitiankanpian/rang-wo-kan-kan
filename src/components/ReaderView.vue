<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowLeft,
  List,
  Sliders,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  EyeOff,
  Eye,
  Loader2,
  ExternalLink,
  LockKeyhole,
  Search,
} from 'lucide-vue-next'
import { api } from '../api'
import { SHUQI_ID } from '../types'
import type { ChapterContent, ChapterItem, ReaderSettings, ShelfBook } from '../types'

const props = defineProps<{
  book: ShelfBook
  settings: ReaderSettings
  stealthMode: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'update-settings', s: ReaderSettings): void
  (e: 'toggle-stealth'): void
  (e: 'toast', msg: string): void
}>()

const chapters = ref<ChapterItem[]>([])
const currentChapter = ref<ChapterContent | null>(null)
const currentIndex = ref<number>(props.book.currentChapterIndex || 0)
const isShuqi = computed(() => props.book.sourceId === SHUQI_ID)
const selectedChapter = computed(() => chapters.value[currentIndex.value])
const loadingChapters = ref(false)
const loadingContent = ref(false)
const errorMsg = ref('')

const showToc = ref(false)
const showStylePanel = ref(false)
const tocSearch = ref('')
const scrollEl = ref<HTMLElement | null>(null)
let saveTimer: number | null = null

const themeClasses = computed(() => {
  switch (props.settings.theme) {
    case 'light':
      return {
        bg: 'bg-white',
        text: 'text-stone-800',
        muted: 'text-stone-400',
        bar: 'bg-white/90 border-stone-200 text-stone-700',
        panel: 'bg-white border-stone-200 text-stone-800',
      }
    case 'green':
      return {
        bg: 'bg-[#e3f0df]',
        text: 'text-[#243825]',
        muted: 'text-[#5b755d]',
        bar: 'bg-[#d9ead4]/95 border-[#c3ddc0] text-[#243825]',
        panel: 'bg-[#ecf5e9] border-[#c3ddc0] text-[#243825]',
      }
    case 'dark':
      return {
        bg: 'bg-[#17171a]',
        text: 'text-[#c9c9d1]',
        muted: 'text-[#6c6c78]',
        bar: 'bg-[#1e1e23]/95 border-[#2d2d35] text-[#d5d5de]',
        panel: 'bg-[#202026] border-[#2f2f38] text-[#d5d5de]',
      }
    default: // paper
      return {
        bg: 'bg-[#f6f1e6]',
        text: 'text-[#312921]',
        muted: 'text-[#8c7e6d]',
        bar: 'bg-[#efe8d8]/95 border-[#e2d7c2] text-[#3c3127]',
        panel: 'bg-[#faf6ed] border-[#e2d7c2] text-[#312921]',
      }
  }
})

const fontClass = computed(() => {
  if (props.settings.fontFamily === 'serif') return 'font-serif'
  if (props.settings.fontFamily === 'kaiti') return 'font-kaiti'
  return 'font-sans'
})

const paragraphs = computed(() => {
  if (!currentChapter.value?.content) return []
  return currentChapter.value.content
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
})

const filteredToc = computed(() => {
  const q = tocSearch.value.trim().toLowerCase()
  if (!q) return chapters.value
  return chapters.value.filter((c) => c.title.toLowerCase().includes(q))
})

let generation = 0
let preload: { index: number; request: Promise<ChapterContent> } | undefined

function progress() {
  const el = scrollEl.value
  if (!el) return 0
  return Math.min(1, Math.max(0, el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)))
}

function saveProgress() {
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = null
  const chapter = currentChapter.value
  if (!chapter || loadingChapters.value || loadingContent.value || errorMsg.value) return
  return api.updateReadingProgress(props.book.id, chapter.index, chapter.title, progress()).catch(() => {})
}

async function closeReader() {
  // 在父组件刷新书架之前写回进度，避免快速返回时取到旧值。
  await saveProgress()
  emit('close')
}

function handleScroll() {
  if (!currentChapter.value || loadingContent.value || loadingChapters.value) return
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(saveProgress, 400)
}

async function loadBook(forceRefreshToc = false) {
  const request = ++generation
  const restore = currentChapter.value ? progress() : props.book.scrollProgress
  const previousUrl = selectedChapter.value?.url
  if (saveTimer) saveProgress()
  preload = undefined
  loadingChapters.value = true
  loadingContent.value = false
  errorMsg.value = ''
  try {
    const list = await api.getBookChapters(props.book.id, forceRefreshToc)
    if (request !== generation) return
    chapters.value = list
    if (list.length === 0) throw new Error('该书暂无可用章节目录')
    const match = previousUrl ? list.findIndex(ch => ch.url === previousUrl) : -1
    const target = match >= 0 ? match : Math.min(Math.max(0, currentIndex.value), list.length - 1)
    loadingChapters.value = false
    await openChapter(target, false, restore)
  } catch (e) {
    if (request === generation) errorMsg.value = String(e)
  } finally {
    if (request === generation) loadingChapters.value = false
  }
}

async function openChapter(index: number, forceRefresh = false, restoreScroll = 0) {
  if (index < 0 || index >= chapters.value.length || loadingChapters.value) return
  if (saveTimer) saveProgress()
  const request = ++generation
  currentIndex.value = index
  currentChapter.value = null
  errorMsg.value = ''
  showToc.value = false
  loadingContent.value = false
  if (selectedChapter.value?.vip) return
  loadingContent.value = true

  try {
    const data = await (preload?.index === index && !forceRefresh
      ? preload.request
      : api.getChapterContent(props.book.id, index, forceRefresh))
    if (request !== generation) return
    currentChapter.value = data
    // 先挂载正文再计算滚动距离，加载提示本身没有可恢复的高度。
    loadingContent.value = false
    await nextTick()
    if (request !== generation) return
    if (scrollEl.value) {
      const max = scrollEl.value.scrollHeight - scrollEl.value.clientHeight
      scrollEl.value.scrollTop = Math.max(0, max * restoreScroll)
    }
    saveProgress()
    const next = chapters.value[index + 1]
    if (props.settings.autoPreload && next && !next.vip) {
      const pending = api.getChapterContent(props.book.id, index + 1)
      preload = { index: index + 1, request: pending }
      pending.catch(() => {
        if (preload?.request === pending) preload = undefined
      })
    } else {
      preload = undefined
    }
  } catch (e) {
    if (request === generation) errorMsg.value = String(e)
  } finally {
    if (request === generation) loadingContent.value = false
  }
}

async function visitShuqi() {
  try {
    await api.openShuqi(selectedChapter.value?.url || props.book.bookUrl)
  } catch (e) {
    emit('toast', String(e))
  }
}

async function toggleToc() {
  showStylePanel.value = false
  showToc.value = !showToc.value
  if (showToc.value) {
    tocSearch.value = ''
    await nextTick()
    document.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'center' })
  }
}

function patchSetting<K extends keyof ReaderSettings>(key: K, value: ReaderSettings[K]) {
  emit('update-settings', { ...props.settings, [key]: value })
}

function handleKeydown(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return

  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (e.repeat || loadingContent.value)) return
  if (e.key === 'ArrowRight') {
    e.preventDefault()
    openChapter(currentIndex.value + 1)
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    openChapter(currentIndex.value - 1)
  } else if (e.key === ' ') {
    if (scrollEl.value) {
      e.preventDefault()
      scrollEl.value.scrollBy({ top: scrollEl.value.clientHeight * 0.85, behavior: 'smooth' })
    }
  } else if (e.key === 'Escape') {
    if (showToc.value) showToc.value = false
    else if (showStylePanel.value) showStylePanel.value = false
  }
}

onMounted(() => {
  loadBook(false)
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  generation++
  window.removeEventListener('keydown', handleKeydown)
  if (saveTimer) saveProgress()
})

watch(
  () => props.book.id,
  () => {
    currentIndex.value = props.book.currentChapterIndex || 0
    loadBook(false)
  },
)
</script>

<template>
  <div
    class="h-full flex flex-col relative transition-colors duration-200 select-text"
    :class="[themeClasses.bg, themeClasses.text]"
    :style="stealthMode ? { opacity: settings.stealthOpacity } : undefined"
  >
    <!-- Top Reader Bar (draggable for macOS overlay titlebar) -->
    <header
      data-tauri-drag-region
      class="shrink-0 border-b backdrop-blur-md flex items-center justify-between gap-2 transition-colors select-none"
      :class="[themeClasses.bar, stealthMode ? 'h-10 pl-3 md:pl-20 pr-3' : 'h-12 pl-3 md:pl-24 pr-3 md:pr-5']"
    >
      <div class="flex items-center gap-2 min-w-0">
        <button
          @click="closeReader"
          class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs hover:bg-black/10 transition shrink-0"
          title="返回"
        >
          <ArrowLeft class="w-4 h-4" />
          <span v-if="!stealthMode">返回</span>
        </button>

        <div class="truncate text-xs font-medium opacity-85" data-tauri-drag-region>
          <span class="font-semibold">{{ book.title }}</span>
          <span v-if="selectedChapter" class="mx-1.5 opacity-50">/</span>
          <span v-if="selectedChapter" class="opacity-80">{{ selectedChapter.title }}</span>
        </div>
      </div>

      <div class="flex items-center gap-1 shrink-0">
        <button
          v-if="isShuqi && !stealthMode"
          @click="visitShuqi"
          title="在浏览器中打开书旗"
          class="inline-flex items-center gap-1 p-1.5 text-xs rounded-lg hover:bg-black/10"
        >
          <ExternalLink class="w-3.5 h-3.5" /> 书旗
        </button>
        <button
          @click="toggleToc"
          class="p-1.5 rounded-lg hover:bg-black/10 transition"
          title="章节目录"
        >
          <List class="w-4 h-4" />
        </button>

        <button
          @click="showStylePanel = !showStylePanel; showToc = false"
          class="p-1.5 rounded-lg hover:bg-black/10 transition"
          title="排版与主题设置"
        >
          <Sliders class="w-4 h-4" />
        </button>

        <button
          v-if="book.bookType === 'online'"
          :disabled="loadingContent || loadingChapters || selectedChapter?.vip"
          @click="selectedChapter ? openChapter(currentIndex, true, progress()) : loadBook(true)"
          class="p-1.5 rounded-lg hover:bg-black/10 transition"
          title="重新拉取本章内容"
        >
          <RefreshCw class="w-3.5 h-3.5" :class="loadingContent ? 'animate-spin' : ''" />
        </button>

        <button
          @click="emit('toggle-stealth')"
          class="hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs hover:bg-black/10 transition"
          :title="stealthMode ? '退出摸鱼小窗' : '切换摸鱼小窗（置顶低调阅读）'"
        >
          <Eye v-if="stealthMode" class="w-3.5 h-3.5" />
          <EyeOff v-else class="w-3.5 h-3.5" />
          <span v-if="!stealthMode">摸鱼模式</span>
        </button>
      </div>
    </header>

    <!-- Main Reading Area -->
    <div
      ref="scrollEl"
      @scroll="handleScroll"
      @click="showToc = false; showStylePanel = false"
      class="flex-1 overflow-y-auto px-6 sm:px-10 py-8"
    >
      <div
        v-if="loadingChapters || loadingContent"
        class="h-64 flex flex-col items-center justify-center gap-3 opacity-60"
      >
        <Loader2 class="w-6 h-6 animate-spin" />
        <p class="text-xs">{{ loadingChapters ? '正在获取章节目录...' : '正在加载本章正文...' }}</p>
      </div>

      <div v-else-if="!errorMsg && selectedChapter?.vip" class="max-w-lg mx-auto mt-16 text-center space-y-4">
        <LockKeyhole class="w-8 h-8 mx-auto opacity-60" />
        <h2 class="font-semibold text-lg">{{ selectedChapter.title }}</h2>
        <p class="text-sm opacity-75">这是书旗 VIP 章节，请在书旗登录后查看订阅状态。</p>
        <div class="flex justify-center gap-2">
          <button @click="toggleToc" class="px-4 py-2 rounded-lg text-sm bg-black/10 hover:bg-black/15">选择章节</button>
          <button @click="visitShuqi" class="px-4 py-2 rounded-lg text-sm bg-amber-700 text-white hover:bg-amber-800">去书旗阅读</button>
        </div>
      </div>

      <div v-else-if="errorMsg" class="max-w-md mx-auto mt-16 text-center space-y-3">
        <p class="text-sm text-rose-500 font-medium">{{ errorMsg }}</p>
        <div class="flex justify-center gap-2">
          <button
            @click="selectedChapter ? openChapter(currentIndex) : loadBook(true)"
            class="px-4 py-1.5 rounded-lg text-xs bg-amber-600 text-white hover:bg-amber-700"
          >
            重试加载
          </button>
          <button
            @click="closeReader"
            class="px-4 py-1.5 rounded-lg text-xs bg-black/10 hover:bg-black/15"
          >
            返回
          </button>
          <button v-if="isShuqi" @click="visitShuqi" class="px-4 py-1.5 rounded-lg text-xs bg-black/10">去书旗阅读</button>
        </div>
      </div>

      <article
        v-else-if="currentChapter"
        class="mx-auto pb-16"
        :class="fontClass"
        :style="{ maxWidth: `${settings.maxWidth}px` }"
      >
        <h2
          class="font-bold tracking-wide mb-7 leading-snug"
          :style="{ fontSize: `${Math.min(32, settings.fontSize + 6)}px` }"
        >
          {{ currentChapter.title }}
        </h2>

        <div
          class="reader-content"
          :style="{
            fontSize: `${settings.fontSize}px`,
            lineHeight: settings.lineHeight,
          }"
        >
          <p
            v-for="(para, i) in paragraphs"
            :key="i"
            :style="{ marginBottom: `${settings.paragraphSpacing}px` }"
          >
            {{ para }}
          </p>
        </div>

        <!-- Bottom Chapter Nav -->
        <div class="mt-14 pt-6 border-t border-current/10 flex items-center justify-between gap-4 select-none">
          <button
            @click="openChapter(currentIndex - 1)"
            :disabled="currentIndex <= 0"
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-black/5 hover:bg-black/10 disabled:opacity-30 transition"
          >
            <ChevronLeft class="w-4 h-4" />
            上一章
          </button>

          <span class="text-xs opacity-50">
            {{ currentIndex + 1 }} / {{ chapters.length }}
          </span>

          <button
            @click="openChapter(currentIndex + 1)"
            :disabled="currentIndex >= chapters.length - 1"
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-black/5 hover:bg-black/10 disabled:opacity-30 transition"
          >
            {{ chapters[currentIndex + 1]?.vip ? '下一章 · VIP' : '下一章' }}
            <ChevronRight class="w-4 h-4" />
          </button>
        </div>
      </article>
    </div>

    <!-- TOC Slide Drawer -->
    <aside
      v-if="showToc"
      class="absolute top-12 bottom-0 left-0 w-72 border-r shadow-xl z-30 flex flex-col select-none"
      :class="themeClasses.panel"
    >
      <div class="p-3 border-b border-current/10 flex items-center gap-2">
        <div class="relative flex-1">
          <Search class="w-3.5 h-3.5 opacity-50 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            v-model="tocSearch"
            type="text"
            placeholder="搜索章节..."
            class="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-black/5 focus:outline-none"
          />
        </div>
        <button
          v-if="book.bookType === 'online'"
          @click="loadBook(true)"
          class="p-1.5 rounded-lg hover:bg-black/10"
          title="刷新目录"
        >
          <RefreshCw class="w-3.5 h-3.5" />
        </button>
      </div>
      <div class="flex-1 overflow-y-auto py-1">
        <button
          v-for="ch in filteredToc"
          :key="ch.index"
          @click="openChapter(ch.index)"
          :aria-current="ch.index === currentIndex ? 'step' : undefined"
          class="w-full text-left flex gap-2 px-4 py-2 text-xs transition hover:bg-black/5"
          :class="ch.index === currentIndex ? 'font-bold text-amber-600 bg-amber-500/10' : 'opacity-85'"
        >
          <span class="flex-1 truncate">{{ ch.title }}</span>
          <span v-if="ch.vip" class="text-[10px] tracking-wide text-amber-600 font-semibold">VIP</span>
        </button>
      </div>
    </aside>

    <!-- Reader Style Popover -->
    <div
      v-if="showStylePanel"
      class="absolute top-12 right-4 w-72 rounded-2xl border shadow-2xl p-4 z-30 space-y-4 text-xs select-none"
      :class="themeClasses.panel"
    >
      <div>
        <div class="font-semibold mb-2 opacity-75">阅读主题</div>
        <div class="grid grid-cols-4 gap-2">
          <button
            v-for="t in [
              { id: 'paper', label: '宣纸', cls: 'bg-[#f6f1e6] text-[#312921]' },
              { id: 'light', label: '纯白', cls: 'bg-white text-stone-800' },
              { id: 'green', label: '护眼', cls: 'bg-[#e3f0df] text-[#243825]' },
              { id: 'dark', label: '暗夜', cls: 'bg-[#17171a] text-[#c9c9d1]' },
            ]"
            :key="t.id"
            @click="patchSetting('theme', t.id)"
            class="py-2 rounded-lg border text-center font-medium transition"
            :class="[
              t.cls,
              settings.theme === t.id ? 'ring-2 ring-amber-500 border-amber-500' : 'border-black/15',
            ]"
          >
            {{ t.label }}
          </button>
        </div>
      </div>

      <div>
        <div class="font-semibold mb-2 opacity-75">字体选择</div>
        <div class="grid grid-cols-3 gap-2">
          <button
            v-for="f in [
              { id: 'serif', label: '宋体' },
              { id: 'sans', label: '黑体' },
              { id: 'kaiti', label: '楷体' },
            ]"
            :key="f.id"
            @click="patchSetting('fontFamily', f.id)"
            class="py-1.5 rounded-lg border transition"
            :class="
              settings.fontFamily === f.id
                ? 'border-amber-500 bg-amber-500/15 font-semibold'
                : 'border-current/15 hover:bg-black/5'
            "
          >
            {{ f.label }}
          </button>
        </div>
      </div>

      <div>
        <div class="flex justify-between mb-1">
          <span class="opacity-75">字号大小</span>
          <span class="font-mono">{{ settings.fontSize }}px</span>
        </div>
        <input
          type="range"
          min="13"
          max="30"
          :value="settings.fontSize"
          @input="patchSetting('fontSize', Number(($event.target as HTMLInputElement).value))"
          class="w-full accent-amber-600"
        />
      </div>

      <div>
        <div class="flex justify-between mb-1">
          <span class="opacity-75">行距</span>
          <span class="font-mono">{{ settings.lineHeight.toFixed(1) }}</span>
        </div>
        <input
          type="range"
          min="1.4"
          max="2.5"
          step="0.1"
          :value="settings.lineHeight"
          @input="patchSetting('lineHeight', Number(($event.target as HTMLInputElement).value))"
          class="w-full accent-amber-600"
        />
      </div>

      <div>
        <div class="flex justify-between mb-1">
          <span class="opacity-75">正文宽度</span>
          <span class="font-mono">{{ settings.maxWidth }}px</span>
        </div>
        <input
          type="range"
          min="480"
          max="1080"
          step="20"
          :value="settings.maxWidth"
          @input="patchSetting('maxWidth', Number(($event.target as HTMLInputElement).value))"
          class="w-full accent-amber-600"
        />
      </div>

      <div class="pt-2 border-t border-current/10 text-[11px] opacity-60 leading-relaxed">
        快捷键：← / → 切换章节 · Space 翻页 · {{ settings.bossKey }} 老板键瞬间隐身
      </div>
    </div>
  </div>
</template>
