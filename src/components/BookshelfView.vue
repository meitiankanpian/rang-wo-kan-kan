<script setup lang="ts">
import { computed, ref } from 'vue'
import { BookOpen, FolderPlus, Search, Trash2, Clock, Sparkles } from 'lucide-vue-next'
import BookCover from './BookCover.vue'
import type { ShelfBook } from '../types'

const props = defineProps<{
  books: ShelfBook[]
  loading: boolean
}>()

const emit = defineEmits<{
  (e: 'open-book', book: ShelfBook): void
  (e: 'remove-book', bookId: string): void
  (e: 'import-local'): void
  (e: 'go-search'): void
}>()

const filterQuery = ref('')

const filteredBooks = computed(() => {
  const q = filterQuery.value.trim().toLowerCase()
  if (!q) return props.books
  return props.books.filter(
    (b) =>
      b.title.toLowerCase().includes(q) ||
      b.author.toLowerCase().includes(q) ||
      b.sourceName.toLowerCase().includes(q),
  )
})

function formatProgress(book: ShelfBook): string {
  if (book.totalChapters <= 0) return '尚未开始'
  const pct = Math.min(100, Math.round(((book.currentChapterIndex + 1) / book.totalChapters) * 100))
  return `${pct}% · 第 ${book.currentChapterIndex + 1}/${book.totalChapters} 章`
}

function progressPercent(book: ShelfBook): number {
  if (book.totalChapters <= 0) return 0
  return Math.min(100, Math.round(((book.currentChapterIndex + 1) / book.totalChapters) * 100))
}

function formatLastRead(ts: number): string {
  if (!ts) return ''
  const diff = Math.floor(Date.now() / 1000) - ts
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  return `${Math.floor(diff / 86400)} 天前`
}
</script>

<template>
  <div class="h-full flex flex-col">
    <!-- Header Bar -->
    <div class="px-4 md:px-8 pt-4 md:pt-6 pb-4 flex flex-wrap items-center justify-between gap-3 border-b border-stone-200/70">
      <div>
        <h1 class="text-xl md:text-2xl font-bold text-stone-800 tracking-tight">我的书架</h1>
        <p class="text-xs text-stone-500 mt-0.5">
          共收藏 {{ books.length }} 本书 · 点击封面继续阅读
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="relative">
          <Search class="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            v-model="filterQuery"
            type="text"
            placeholder="筛选书架..."
            class="pl-9 pr-3 py-1.5 text-sm rounded-lg border border-stone-200 bg-white/80 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 w-44 transition"
          />
        </div>

        <button
          @click="emit('import-local')"
          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-medium bg-white border border-stone-200 text-stone-700 hover:bg-stone-50 hover:border-stone-300 shadow-sm transition"
        >
          <FolderPlus class="w-4 h-4 text-amber-600" />
          导入本地 TXT/EPUB
        </button>

        <button
          @click="emit('go-search')"
          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 shadow-sm transition"
        >
          <Sparkles class="w-4 h-4 text-amber-400" />
          在线搜书
        </button>
      </div>
    </div>

    <!-- Content Area -->
    <div class="flex-1 overflow-y-auto px-8 py-6">
      <div v-if="loading" class="h-64 flex items-center justify-center text-stone-400 text-sm">
        正在加载书架...
      </div>

      <!-- Empty State -->
      <div
        v-else-if="books.length === 0"
        class="h-full min-h-[420px] flex flex-col items-center justify-center text-center max-w-md mx-auto"
      >
        <div class="w-16 h-16 rounded-2xl bg-amber-100/80 flex items-center justify-center mb-4 shadow-inner">
          <BookOpen class="w-8 h-8 text-amber-700" />
        </div>
        <h2 class="text-lg font-semibold text-stone-800">书架还是空的</h2>
        <p class="text-sm text-stone-500 mt-1.5 leading-relaxed">
          在线搜索书名或作者，也可以从电脑导入 TXT 或 EPUB。
        </p>
        <div class="flex items-center gap-3 mt-6">
          <button
            @click="emit('go-search')"
            class="px-5 py-2.5 rounded-xl text-sm font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 shadow transition"
          >
            去在线搜书
          </button>
          <button
            @click="emit('import-local')"
            class="px-5 py-2.5 rounded-xl text-sm font-medium bg-white border border-stone-200 text-stone-700 hover:bg-stone-50 shadow-sm transition"
          >
            导入本地小说
          </button>
        </div>
      </div>

      <!-- Books Grid -->
      <div
        v-else
        class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6"
      >
        <div
          v-for="book in filteredBooks"
          :key="book.id"
          class="group flex flex-col bg-white rounded-xl p-3 border border-stone-200/70 shadow-sm hover:shadow-md hover:border-amber-300/80 hover:-translate-y-0.5 transition-all cursor-pointer relative"
          @click="emit('open-book', book)"
        >
          <!-- Remove button -->
          <button
            @click.stop="emit('remove-book', book.id)"
            title="移出书架"
            class="opacity-0 group-hover:opacity-100 absolute top-2 right-2 z-20 p-1.5 rounded-lg bg-black/55 text-white/90 hover:bg-red-600 transition"
          >
            <Trash2 class="w-3.5 h-3.5" />
          </button>

          <!-- Source badge -->
          <span
            class="absolute top-4 left-4 z-20 px-1.5 py-0.5 text-[10px] font-medium rounded bg-black/50 backdrop-blur-sm text-amber-50"
          >
            {{ book.bookType === 'local' ? '本地' : '在线' }}
          </span>

          <BookCover
            :title="book.title"
            :author="book.author"
            :cover-url="book.coverUrl"
          />

          <div class="mt-3 flex-1 flex flex-col justify-between">
            <div>
              <h3 class="font-semibold text-sm text-stone-800 truncate" :title="book.title">
                {{ book.title }}
              </h3>
              <p class="text-xs text-stone-500 truncate mt-0.5">
                {{ book.author || '未知作者' }} · {{ book.sourceName }}
              </p>
            </div>

            <div class="mt-3">
              <div class="h-1.5 w-full bg-stone-100 rounded-full overflow-hidden">
                <div
                  class="h-full bg-amber-600 rounded-full transition-all"
                  :style="{ width: `${progressPercent(book)}%` }"
                />
              </div>
              <div class="flex items-center justify-between mt-1.5 text-[11px] text-stone-400">
                <span class="truncate">{{ formatProgress(book) }}</span>
                <span v-if="book.lastReadAt" class="shrink-0 inline-flex items-center gap-0.5 ml-1">
                  <Clock class="w-3 h-3" />
                  {{ formatLastRead(book.lastReadAt) }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
