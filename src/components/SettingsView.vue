<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { Keyboard, Eye, Sparkles, Check, RefreshCw, DownloadCloud } from 'lucide-vue-next'
import { useUpdater } from '../composables/useUpdater'
import type { ReaderSettings } from '../types'

const props = defineProps<{
  settings: ReaderSettings
}>()

const emit = defineEmits<{
  (e: 'save', s: ReaderSettings): void
  (e: 'toast', msg: string): void
}>()

const {
  currentVersion,
  checking,
  availableUpdate,
  downloading,
  downloadProgress,
  statusText,
  loadVersion,
  checkForUpdates,
  installUpdateAndRelaunch,
} = useUpdater()

onMounted(() => {
  loadVersion()
})

async function handleManualCheck() {
  const res = await checkForUpdates(false)
  if (res.message) emit('toast', res.message)
}

const draft = ref<ReaderSettings>({ ...props.settings })

watch(
  () => props.settings,
  (val) => {
    draft.value = { ...val }
  },
  { deep: true },
)

const presetBossKeys = [
  'CommandOrControl+Shift+H',
  'CommandOrControl+Shift+Space',
  'Alt+Space',
  'CommandOrControl+Alt+M',
]

function save() {
  emit('save', { ...draft.value })
}
</script>

<template>
  <div class="h-full flex flex-col">
    <div class="px-8 pt-6 pb-4 border-b border-stone-200/70">
      <h1 class="text-2xl font-bold text-stone-800 tracking-tight">偏好设置</h1>
      <p class="text-xs text-stone-500 mt-0.5">定制「让我看看」的阅读体验与 Mac 摸鱼快捷键</p>
    </div>

    <div class="flex-1 overflow-y-auto px-8 py-6 max-w-2xl space-y-6">
      <!-- Boss Key Card -->
      <section class="p-5 rounded-2xl bg-white border border-stone-200/80 space-y-4">
        <div class="flex items-center gap-2 text-stone-800 font-semibold text-sm">
          <Keyboard class="w-4 h-4 text-amber-600" />
          Mac 全局老板键（一键隐身 / 呼出）
        </div>
        <p class="text-xs text-stone-500 leading-relaxed">
          无论当前焦点在哪个应用，按下全局老板键都会瞬间隐藏或重新呼出「让我看看」窗口。
        </p>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="k in presetBossKeys"
            :key="k"
            @click="draft.bossKey = k"
            class="px-3 py-1.5 rounded-lg text-xs font-mono border transition"
            :class="
              draft.bossKey === k
                ? 'bg-stone-900 text-amber-50 border-stone-900'
                : 'bg-stone-50 text-stone-600 border-stone-200 hover:border-stone-300'
            "
          >
            {{ k }}
          </button>
        </div>
      </section>

      <!-- Stealth Mode Card -->
      <section class="p-5 rounded-2xl bg-white border border-stone-200/80 space-y-4">
        <div class="flex items-center gap-2 text-stone-800 font-semibold text-sm">
          <Eye class="w-4 h-4 text-amber-600" />
          摸鱼小窗 & 自动预加载
        </div>

        <div>
          <div class="flex justify-between text-xs mb-1.5">
            <span class="text-stone-600">摸鱼模式文字透明度</span>
            <span class="font-mono text-stone-500">{{ Math.round(draft.stealthOpacity * 100) }}%</span>
          </div>
          <input
            v-model.number="draft.stealthOpacity"
            type="range"
            min="0.4"
            max="1"
            step="0.02"
            class="w-full accent-amber-600"
          />
        </div>

        <label class="flex items-center justify-between pt-2 border-t border-stone-100 cursor-pointer">
          <div>
            <div class="text-xs font-medium text-stone-700">自动后台预加载下一章</div>
            <div class="text-[11px] text-stone-400">阅读当前章节时自动缓存下一章到本地数据库，翻页零等待</div>
          </div>
          <input v-model="draft.autoPreload" type="checkbox" class="w-4 h-4 accent-amber-600" />
        </label>
      </section>

      <!-- About & Auto Update Card -->
      <section class="p-5 rounded-2xl bg-amber-50/60 border border-amber-200/60 space-y-3">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2 text-amber-900 font-semibold text-sm">
            <Sparkles class="w-4 h-4 text-amber-600" />
            关于「让我看看」v{{ currentVersion }}
          </div>
          <button
            @click="handleManualCheck"
            :disabled="checking || downloading"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-amber-300/80 text-amber-900 hover:bg-amber-100/60 disabled:opacity-50 transition"
          >
            <RefreshCw class="w-3.5 h-3.5" :class="checking ? 'animate-spin' : ''" />
            {{ checking ? '检查中...' : '检查更新' }}
          </button>
        </div>

        <p class="text-xs text-amber-900/75 leading-relaxed">
          基于 Vue 3 + Rust（Tauri v2）+ SQLite 构建的轻量级 macOS 独立小说阅读器。
          支持 GitHub Releases 自动热更新，数据与阅读进度 100% 保存在本机。
        </p>

        <div v-if="statusText" class="text-[11px] text-amber-800/80 font-medium">
          {{ statusText }}
        </div>

        <div v-if="availableUpdate" class="pt-2 border-t border-amber-200/70 flex items-center justify-between gap-3">
          <span class="text-xs font-semibold text-amber-950">
            可升级至 v{{ availableUpdate.version }}
          </span>
          <button
            @click="installUpdateAndRelaunch((m) => emit('toast', m))"
            :disabled="downloading"
            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 disabled:opacity-60 transition"
          >
            <DownloadCloud class="w-3.5 h-3.5" />
            {{ downloading ? `下载中 ${downloadProgress}%` : '立即下载并重启' }}
          </button>
        </div>
      </section>

      <div>
        <button
          @click="save"
          class="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 shadow transition"
        >
          <Check class="w-4 h-4" />
          保存并立即生效
        </button>
      </div>
    </div>
  </div>
</template>
