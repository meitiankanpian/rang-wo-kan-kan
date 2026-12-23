<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Search,
  Loader2,
  BookPlus,
  BookOpen,
  Globe,
  RefreshCw,
  X,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  SlidersHorizontal,
} from 'lucide-vue-next'
import BookCover from './BookCover.vue'
import { SHUQI_ID } from '../types'
import type { SearchResult, SourceSearchStatus } from '../types'

const props = defineProps<{
  initialKeyword?: string
  shuqiEnabled: boolean
  recommendations: SearchResult[]
  recommendationsError: string
  loadingRecommendations: boolean
  searching: boolean
  results: SearchResult[]
  statuses: SourceSearchStatus[]
  enabledSourceCount: number
  shelfBookUrls: Set<string>
}>()

const emit = defineEmits<{
  (e: 'recommend'): void
  (e: 'clear'): void
  (e: 'search', keyword: string): void
  (e: 'add-book', item: SearchResult): void
  (e: 'read-now', item: SearchResult): void
  (e: 'go-sources'): void
}>()

const onlyShuqi = defineModel<boolean>('onlyShuqi', { required: true })
const keyword = ref(props.initialKeyword || '')
const selectedSourceId = ref<string>('all')

watch(
  () => props.initialKeyword,
  (val) => {
    if (val && val !== keyword.value) {
      keyword.value = val
    }
  },
)

const hotKeywords = computed(() => props.shuqiEnabled
  ? ['剑来', '万世至尊', '都市', '悬疑', '种田', '红楼梦']
  : ['红楼梦', '三国演义', '西游记', '聊斋志异', '水浒传', 'Sherlock Holmes'])
const recommending = computed(() => props.shuqiEnabled && !props.searching && !props.statuses.length)
watch(recommending, show => {
  if (show && !props.recommendationsError) emit('recommend')
}, { immediate: true })

const batch = ref(0)
const picks = computed(() => props.recommendations.slice(batch.value * 6, batch.value * 6 + 6))
function clearSearch() {
  keyword.value = ''
  selectedSourceId.value = 'all'
  emit('clear')
}
function selectScope(shuqi: boolean) {
  if (onlyShuqi.value === shuqi) return
  onlyShuqi.value = shuqi
  if (keyword.value.trim()) doSearch()
}

const filteredResults = computed(() => {
  if (selectedSourceId.value === 'all') return props.results
  return props.results.filter((r) => r.sourceId === selectedSourceId.value)
})

function doSearch(customKw?: string) {
  const q = (customKw ?? keyword.value).trim()
  if (!q) return
  if (props.shuqiEnabled && /^https:\/\/(www|t)\.shuqi\.com\/book\//.test(q)) onlyShuqi.value = true
  keyword.value = q
  selectedSourceId.value = 'all'
  emit('search', q)
}
</script>

<template>
  <div class="h-full flex flex-col">
    <!-- Search Header -->
    <div class="px-4 md:px-8 pt-4 md:pt-6 pb-4 md:pb-5 border-b border-stone-200/70 bg-gradient-to-b from-amber-50/40 to-transparent">
      <div class="flex items-center justify-between mb-4">
        <div>
          <h1 class="text-2xl font-bold text-stone-800 tracking-tight">在线搜书</h1>
          <p class="text-xs text-stone-500 mt-0.5">
            {{ shuqiEnabled ? '可直接阅读书旗公开的免费章节，VIP 章节需前往书旗。' : `已启用 ${enabledSourceCount} 个书源` }}
          </p>
        </div>
        <button
          @click="emit('go-sources')"
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-stone-200 text-stone-600 hover:text-stone-900 hover:border-stone-300 shadow-sm transition"
        >
          <SlidersHorizontal class="w-3.5 h-3.5 text-amber-600" />
          书源管理
        </button>
      </div>

      <div v-if="shuqiEnabled" class="mb-3 flex gap-1 bg-stone-200/60 p-1 rounded-lg w-fit text-xs">
        <button
          v-for="mode in [true, false]" :key="String(mode)" type="button"
          class="rounded-md px-4 py-1.5 transition" :aria-pressed="mode === onlyShuqi"
          :class="mode === onlyShuqi ? 'bg-white text-stone-900 font-semibold shadow-sm' : 'text-stone-500 hover:text-stone-900'"
          @click="selectScope(mode)"
        >{{ mode ? '书旗小说' : '全部书源' }}</button>
      </div>

      <!-- Search Input Box -->
      <form @submit.prevent="doSearch()" class="flex items-center gap-2.5 max-w-3xl">
        <div class="relative flex-1">
          <Search class="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            v-model="keyword"
            type="text"
            :placeholder="shuqiEnabled && onlyShuqi ? '搜书名、作者，或粘贴书旗书籍链接' : '输入书名、作者或关键词'"
            autofocus
            class="w-full pl-10 pr-10 py-2.5 rounded-xl border border-stone-300/90 bg-white text-sm text-stone-800 shadow-sm focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 transition"
          />
          <button v-if="keyword || statuses.length" type="button" title="清空搜索" @click="clearSearch"
            class="absolute top-1/2 -translate-y-1/2 right-3 p-1 text-stone-400 hover:text-stone-800">
            <X class="w-4 h-4" />
          </button>
        </div>
        <button
          type="submit"
          :disabled="searching || !keyword.trim()"
          class="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 disabled:opacity-50 shadow-sm transition shrink-0"
        >
          <Loader2 v-if="searching" class="w-4 h-4 animate-spin" />
          <Search v-else class="w-4 h-4" />
          {{ searching ? '搜索中…' : shuqiEnabled && onlyShuqi ? '搜书旗' : '搜索' }}
        </button>
      </form>

      <!-- Quick Hot Tags -->
      <div class="flex items-center flex-wrap gap-1.5 mt-3">
        <span class="text-xs text-stone-400 mr-1">试试搜：</span>
        <button
          v-for="tag in hotKeywords"
          :key="tag"
          @click="doSearch(tag)"
          class="px-2.5 py-0.5 rounded-full text-xs bg-stone-100 hover:bg-amber-100 text-stone-600 hover:text-amber-800 transition"
        >
          {{ tag }}
        </button>
      </div>

      <!-- Per-Source Search Status Pills -->
      <div v-if="statuses.length > 1" class="flex items-center flex-wrap gap-2 mt-4">
        <button
          @click="selectedSourceId = 'all'"
          class="px-2.5 py-1 rounded-lg text-xs font-medium border transition"
          :class="
            selectedSourceId === 'all'
              ? 'bg-stone-800 text-white border-stone-800'
              : 'bg-white text-stone-600 border-stone-200 hover:border-stone-300'
          "
        >
          全部结果 ({{ results.length }})
        </button>

        <button
          v-for="st in statuses"
          :key="st.sourceId"
          @click="selectedSourceId = st.sourceId"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition"
          :class="
            selectedSourceId === st.sourceId
              ? 'bg-amber-600 text-white border-amber-600'
              : 'bg-white text-stone-600 border-stone-200 hover:border-stone-300'
          "
          :title="st.error || `耗时 ${st.elapsedMs}ms`"
        >
          <AlertCircle v-if="st.error" class="w-3.5 h-3.5 text-rose-500" />
          <CheckCircle2 v-else class="w-3.5 h-3.5 text-emerald-500" />
          <span>{{ st.sourceName }}</span>
          <span class="opacity-75">({{ st.count }})</span>
        </button>
      </div>
    </div>

    <!-- Search Results -->
    <div class="flex-1 overflow-y-auto px-8 py-6">
      <div v-if="searching" class="h-64 flex flex-col items-center justify-center gap-3 text-stone-500">
        <Loader2 class="w-7 h-7 animate-spin text-amber-600" />
        <p class="text-sm">{{ onlyShuqi && shuqiEnabled ? '正在搜索书旗…' : '正在搜索已启用的书源…' }}</p>
      </div>

      <section v-else-if="recommending" class="max-w-5xl">
        <div class="flex items-center justify-between mb-4">
          <h2 class="font-semibold text-lg">书旗推荐</h2>
          <button v-if="recommendations.length > 6" @click="batch = (batch + 1) % Math.ceil(recommendations.length / 6)"
            class="flex items-center gap-1.5 text-xs text-stone-500 hover:text-amber-700">
            <RefreshCw class="w-3.5 h-3.5" /> 换一批
          </button>
        </div>
        <div v-if="loadingRecommendations" class="text-sm text-stone-500 flex items-center gap-2 py-6">
          <Loader2 class="w-4 h-4 animate-spin" /> 正在加载推荐…
        </div>
        <div v-else-if="recommendationsError" class="text-sm text-stone-500">
          {{ recommendationsError }}
          <button class="ml-2 text-amber-700" @click="emit('recommend')">重试</button>
        </div>
        <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <button v-for="book in picks" :key="book.bookUrl" @click="emit('read-now', book)"
            class="group min-w-0 flex gap-4 items-center text-left bg-white border border-stone-200/80 rounded-xl p-4 hover:border-amber-400 hover:shadow-sm transition">
            <div class="w-[76px] shrink-0">
              <BookCover :title="book.title" :author="book.author" :cover-url="book.coverUrl" />
            </div>
            <div class="min-w-0 flex-1">
              <h3 class="font-semibold text-[15px] leading-5 line-clamp-2" :title="book.title">{{ book.title }}</h3>
              <p class="text-xs text-stone-500 mt-1 truncate">{{ book.author }} · {{ book.latestChapter }}</p>
              <p class="text-xs text-stone-500 mt-2 line-clamp-2 leading-relaxed">{{ book.intro }}</p>
              <span class="mt-2 inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                {{ shelfBookUrls.has(SHUQI_ID + '::' + book.bookUrl) ? '继续阅读' : '立即阅读' }}
                <ArrowRight class="w-3.5 h-3.5 group-hover:translate-x-1 transition" />
              </span>
            </div>
          </button>
        </div>
      </section>

      <div v-else-if="statuses.length === 0" class="h-64 flex flex-col items-center justify-center text-center gap-3">
        <Globe class="w-7 h-7 text-stone-500" />
        <p class="text-sm text-stone-600">{{ enabledSourceCount ? '输入书名或作者开始搜索' : '请先在书源管理里启用书源' }}</p>
      </div>

      <div
        v-else-if="filteredResults.length === 0"
        class="h-64 flex flex-col items-center justify-center text-center text-stone-500"
      >
        <p class="text-sm font-medium text-stone-700">{{ statuses.find(s => s.error && (selectedSourceId === 'all' || s.sourceId === selectedSourceId))?.error || '没有找到相关书籍' }}</p>
        <p class="text-xs text-stone-400 mt-1">
          可以试试其他书名或作者。
        </p>
      </div>

      <div v-else class="space-y-3 max-w-4xl">
        <div
          v-for="(item, idx) in filteredResults"
          :key="`${item.sourceId}-${item.bookUrl}-${idx}`"
          class="flex items-start gap-4 p-4 rounded-xl bg-white border border-stone-200/80 hover:border-amber-300 hover:shadow-sm transition"
        >
          <BookCover
            :title="item.title"
            :author="item.author"
            :cover-url="item.coverUrl"
            compact
          />

          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <h3 class="font-semibold text-base text-stone-800 truncate">
                {{ item.title }}
              </h3>
              <span class="shrink-0 px-2 py-0.5 text-[11px] font-medium rounded-md bg-amber-50 text-amber-800 border border-amber-200/60">
                {{ item.sourceName }}
              </span>
            </div>

            <p class="text-xs text-stone-500 mt-1">
              作者：{{ item.author || '未知' }}
              <span v-if="item.latestChapter" class="ml-3 text-stone-400">
                {{ item.latestChapter }}
              </span>
            </p>

            <p v-if="item.intro" class="text-xs text-stone-500 mt-2 line-clamp-2 leading-relaxed">
              {{ item.intro }}
            </p>
          </div>

          <div class="flex flex-col gap-2 shrink-0">
            <button
              @click="emit('read-now', item)"
              class="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 transition"
            >
              <BookOpen class="w-3.5 h-3.5" />
              {{ shelfBookUrls.has(item.sourceId + '::' + item.bookUrl) ? '继续阅读' : '立即阅读' }}
            </button>

            <button
              v-if="shelfBookUrls.has(`${item.sourceId}::${item.bookUrl}`)"
              disabled
              class="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200"
            >
              <CheckCircle2 class="w-3.5 h-3.5" />
              已在书架
            </button>
            <button
              v-else
              @click="emit('add-book', item)"
              class="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white text-stone-700 border border-stone-200 hover:bg-stone-50 transition"
            >
              <BookPlus class="w-3.5 h-3.5 text-amber-600" />
              加入书架
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
