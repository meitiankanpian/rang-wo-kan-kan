<script setup lang="ts">
import { ref } from 'vue'
import {
  Plus,
  Upload,
  Download,
  RotateCcw,
  Trash2,
  Edit3,
  Play,
  Loader2,
  CheckCircle2,
  XCircle,
  X,
} from 'lucide-vue-next'
import { api } from '../api'
import type { BookSource, SourceTestResult } from '../types'

const props = defineProps<{
  sources: BookSource[]
}>()

const emit = defineEmits<{
  (e: 'refresh'): void
  (e: 'toast', msg: string): void
}>()

const showEditor = ref(false)
const showImportModal = ref(false)
const importText = ref('')
const importing = ref(false)

const testingId = ref<string | null>(null)
const testKeyword = ref('红楼梦')
const testResult = ref<{ sourceName: string; result: SourceTestResult } | null>(null)

function createEmptySource(): BookSource {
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
    ruleTocTitle: '@text',
    ruleTocLink: '@href',
    ruleContent: '',
    ruleContentReplace: '',
    headersJson: '',
    createdAt: 0,
  }
}

const form = ref<BookSource>(createEmptySource())

function openCreate() {
  form.value = createEmptySource()
  showEditor.value = true
}

function openEdit(src: BookSource) {
  form.value = { ...src }
  showEditor.value = true
}

async function saveForm() {
  if (!form.value.name.trim()) {
    emit('toast', '请填写书源名称')
    return
  }
  try {
    await api.saveSource(form.value)
    showEditor.value = false
    emit('refresh')
    emit('toast', `已保存书源：${form.value.name}`)
  } catch (e: any) {
    emit('toast', `保存失败：${e}`)
  }
}

async function toggleEnabled(src: BookSource) {
  try {
    await api.toggleSource(src.id, !src.enabled)
    emit('refresh')
  } catch (e: any) {
    emit('toast', `切换失败：${e}`)
  }
}

async function removeSource(src: BookSource) {
  try {
    await api.deleteSource(src.id)
    emit('refresh')
    emit('toast', `已删除书源：${src.name}`)
  } catch (e: any) {
    emit('toast', `删除失败：${e}`)
  }
}

async function runTest(src: BookSource) {
  testingId.value = src.id
  testResult.value = null
  try {
    const res = await api.testBookSource(src, testKeyword.value)
    testResult.value = { sourceName: src.name, result: res }
  } catch (e: any) {
    emit('toast', `测试出错：${e}`)
  } finally {
    testingId.value = null
  }
}

async function doImportJson() {
  if (!importText.value.trim()) return
  importing.value = true
  try {
    const summary = await api.importSourcesJson(importText.value)
    emit('toast', summary.message)
    importText.value = ''
    showImportModal.value = false
    emit('refresh')
  } catch (e: any) {
    emit('toast', `导入失败：${e}`)
  } finally {
    importing.value = false
  }
}

async function doExportJson() {
  try {
    const json = await api.exportSourcesJson()
    await navigator.clipboard.writeText(json)
    emit('toast', '已将全部书源 JSON 复制到剪贴板！')
  } catch (e: any) {
    emit('toast', `导出失败：${e}`)
  }
}

async function doResetDefaults() {
  try {
    await api.resetDefaultSources()
    emit('refresh')
    emit('toast', '已恢复内置默认书源')
  } catch (e: any) {
    emit('toast', `操作失败：${e}`)
  }
}

function sourceTypeLabel(t: string): string {
  const map: Record<string, string> = {
    shuqi: '书旗网页版',
    wikisource: '维基文库 API',
    gutendex: '古登堡 API',
    opds: 'OPDS 书库',
    html: '自定义网页规则',
    json_api: '自定义 JSON API',
  }
  return map[t] || t
}
</script>

<template>
  <div class="h-full flex flex-col">
    <!-- Header -->
    <div class="px-8 pt-6 pb-4 flex items-center justify-between gap-4 border-b border-stone-200/70">
      <div>
        <h1 class="text-2xl font-bold text-stone-800 tracking-tight">书源管理</h1>
        <p class="text-xs text-stone-500 mt-0.5">
          支持通用网页 CSS 选择器、JSON API、OPDS，以及一键导入 Legado 书源 JSON
        </p>
      </div>

      <div class="flex items-center gap-2">
        <input
          v-model="testKeyword"
          type="text"
          placeholder="测试关键词"
          title="点击书源上的测试按钮时使用的搜索词"
          class="px-2.5 py-1.5 text-xs rounded-lg border border-stone-200 bg-white w-28 focus:outline-none focus:border-amber-500"
        />
        <button
          @click="showImportModal = true"
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-600 text-white hover:bg-amber-700 shadow-sm transition"
        >
          <Upload class="w-3.5 h-3.5" />
          导入 JSON / Legado 书源
        </button>
        <button
          @click="openCreate"
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-stone-900 text-amber-50 hover:bg-stone-800 shadow-sm transition"
        >
          <Plus class="w-3.5 h-3.5" />
          新建书源
        </button>
        <button
          @click="doExportJson"
          title="复制全部书源 JSON 到剪贴板"
          class="p-1.5 rounded-lg bg-white border border-stone-200 text-stone-600 hover:bg-stone-50 transition"
        >
          <Download class="w-4 h-4" />
        </button>
        <button
          @click="doResetDefaults"
          title="恢复内置默认书源"
          class="p-1.5 rounded-lg bg-white border border-stone-200 text-stone-600 hover:bg-stone-50 transition"
        >
          <RotateCcw class="w-4 h-4" />
        </button>
      </div>
    </div>

    <!-- Test Result Banner -->
    <div
      v-if="testResult"
      class="mx-8 mt-4 p-4 rounded-xl border text-xs"
      :class="
        testResult.result.ok
          ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
          : 'bg-rose-50/80 border-rose-200 text-rose-900'
      "
    >
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2 font-medium">
          <CheckCircle2 v-if="testResult.result.ok" class="w-4 h-4 text-emerald-600" />
          <XCircle v-else class="w-4 h-4 text-rose-600" />
          <span>[{{ testResult.sourceName }}] {{ testResult.result.message }}（耗时 {{ testResult.result.elapsedMs }}ms）</span>
        </div>
        <button @click="testResult = null" class="p-1 hover:opacity-70">
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
      <div v-if="testResult.result.sampleResults.length > 0" class="mt-2.5 grid grid-cols-2 gap-2">
        <div
          v-for="(item, idx) in testResult.result.sampleResults"
          :key="idx"
          class="px-2.5 py-1.5 rounded-lg bg-white/80 border border-emerald-200/60 truncate"
        >
          <span class="font-semibold">{{ item.title }}</span>
          <span class="text-stone-500 ml-1.5">{{ item.author }}</span>
        </div>
      </div>
    </div>

    <!-- Sources List -->
    <div class="flex-1 overflow-y-auto px-8 py-5 space-y-3">
      <div
        v-for="src in sources"
        :key="src.id"
        class="p-4 rounded-xl bg-white border border-stone-200/80 flex items-center justify-between gap-4 hover:border-stone-300 transition"
      >
        <div class="flex items-center gap-3.5 min-w-0">
          <!-- Toggle Switch -->
          <button
            @click="toggleEnabled(src)"
            class="w-10 h-5 rounded-full transition-colors relative shrink-0"
            :class="src.enabled ? 'bg-amber-600' : 'bg-stone-300'"
            :title="src.enabled ? '点击停用' : '点击启用'"
          >
            <span
              class="block w-4 h-4 rounded-full bg-white shadow transform transition-transform absolute top-0.5"
              :class="src.enabled ? 'translate-x-5' : 'translate-x-0.5'"
            />
          </button>

          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <h3 class="font-semibold text-sm text-stone-800 truncate">{{ src.name }}</h3>
              <span class="px-2 py-0.5 rounded text-[11px] bg-stone-100 text-stone-600 shrink-0">
                {{ sourceTypeLabel(src.sourceType) }}
              </span>
              <span class="px-2 py-0.5 rounded text-[11px] bg-amber-50 text-amber-700 shrink-0">
                {{ src.groupName }}
              </span>
            </div>
            <p class="text-xs text-stone-400 truncate mt-1 font-mono">
              {{ src.searchUrl || src.baseUrl }}
            </p>
          </div>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            @click="runTest(src)"
            :disabled="testingId === src.id"
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-stone-100 text-stone-700 hover:bg-amber-100 hover:text-amber-900 transition"
          >
            <Loader2 v-if="testingId === src.id" class="w-3.5 h-3.5 animate-spin" />
            <Play v-else class="w-3.5 h-3.5" />
            测试
          </button>
          <button
            v-if="src.sourceType !== 'shuqi'"
            @click="openEdit(src)"
            class="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-800 transition"
            title="编辑规则"
          >
            <Edit3 class="w-4 h-4" />
          </button>
          <button
            @click="removeSource(src)"
            class="p-1.5 rounded-lg text-stone-400 hover:bg-rose-50 hover:text-rose-600 transition"
            title="删除书源"
          >
            <Trash2 class="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>

    <!-- Import JSON Modal -->
    <div
      v-if="showImportModal"
      class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-6"
      @click.self="showImportModal = false"
    >
      <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-stone-200">
        <div class="px-6 py-4 border-b border-stone-200 flex items-center justify-between">
          <div>
            <h3 class="font-semibold text-base text-stone-800">批量导入书源 JSON</h3>
            <p class="text-xs text-stone-500 mt-0.5">
              支持本软件导出的 JSON 格式，也兼容常见 Legado（阅读 APP）书源 JSON 数组自动转换
            </p>
          </div>
          <button @click="showImportModal = false" class="p-1 rounded-lg hover:bg-stone-100">
            <X class="w-4 h-4 text-stone-500" />
          </button>
        </div>
        <div class="p-6">
          <textarea
            v-model="importText"
            rows="10"
            placeholder='粘贴 JSON 书源数组，例如：[{"bookSourceName": "...", "bookSourceUrl": "...", ...}]'
            class="w-full p-3 text-xs font-mono rounded-xl border border-stone-300 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
          />
          <div class="flex justify-end gap-2.5 mt-4">
            <button
              @click="showImportModal = false"
              class="px-4 py-2 rounded-lg text-xs font-medium bg-stone-100 text-stone-700 hover:bg-stone-200"
            >
              取消
            </button>
            <button
              @click="doImportJson"
              :disabled="importing || !importText.trim()"
              class="px-5 py-2 rounded-lg text-xs font-medium bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {{ importing ? '导入中...' : '确认导入' }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Source Editor Modal -->
    <div
      v-if="showEditor"
      class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-6"
      @click.self="showEditor = false"
    >
      <div class="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden border border-stone-200">
        <div class="px-6 py-4 border-b border-stone-200 flex items-center justify-between shrink-0">
          <h3 class="font-semibold text-base text-stone-800">
            {{ form.id ? '编辑书源规则' : '新建书源' }}
          </h3>
          <button @click="showEditor = false" class="p-1 rounded-lg hover:bg-stone-100">
            <X class="w-4 h-4 text-stone-500" />
          </button>
        </div>

        <div class="p-6 overflow-y-auto space-y-4 text-xs">
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-stone-600 font-medium mb-1">书源名称 *</label>
              <input v-model="form.name" class="w-full px-3 py-2 rounded-lg border border-stone-300" placeholder="例如：我的小说站" />
            </div>
            <div>
              <label class="block text-stone-600 font-medium mb-1">书源类型</label>
              <select v-model="form.sourceType" class="w-full px-3 py-2 rounded-lg border border-stone-300 bg-white">
                <option value="html">自定义网页规则 (CSS 选择器)</option>
                <option value="json_api">自定义 JSON API</option>
                <option value="opds">OPDS 标准电子书库</option>
                <option value="wikisource">维基文库 MediaWiki</option>
                <option value="gutendex">古登堡 Gutendex</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-3 gap-3">
            <div class="col-span-2">
              <label class="block text-stone-600 font-medium mb-1">站点根地址 (baseUrl)</label>
              <input v-model="form.baseUrl" class="w-full px-3 py-2 rounded-lg border border-stone-300 font-mono" placeholder="https://example.com" />
            </div>
            <div>
              <label class="block text-stone-600 font-medium mb-1">网页编码</label>
              <select v-model="form.charset" class="w-full px-3 py-2 rounded-lg border border-stone-300 bg-white">
                <option value="auto">自动识别 (推荐)</option>
                <option value="utf-8">UTF-8</option>
                <option value="gbk">GBK / GB18030</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-4 gap-3">
            <div class="col-span-3">
              <label class="block text-stone-600 font-medium mb-1">搜索地址模板（用 <code class="text-amber-700">&#123;&#123;key&#125;&#125;</code> 表示关键词）</label>
              <input v-model="form.searchUrl" class="w-full px-3 py-2 rounded-lg border border-stone-300 font-mono" placeholder="https://example.com/search?q={{key}}" />
            </div>
            <div>
              <label class="block text-stone-600 font-medium mb-1">请求方式</label>
              <select v-model="form.searchMethod" class="w-full px-3 py-2 rounded-lg border border-stone-300 bg-white">
                <option value="GET">GET</option>
                <option value="POST">POST</option>
              </select>
            </div>
          </div>

          <div v-if="form.searchMethod === 'POST'">
            <label class="block text-stone-600 font-medium mb-1">POST 请求体模板（支持 &#123;&#123;key&#125;&#125;）</label>
            <input v-model="form.searchBody" class="w-full px-3 py-2 rounded-lg border border-stone-300 font-mono" placeholder="searchkey={{key}}" />
          </div>

          <template v-if="form.sourceType === 'html' || form.sourceType === 'json_api'">
            <div class="pt-2 border-t border-stone-200">
              <p class="font-semibold text-stone-700 mb-2">
                搜索结果解析规则（CSS 写法支持 <code class="text-amber-700">选择器@属性</code> 及 <code class="text-amber-700">||</code> 回退）
              </p>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label class="block text-stone-500 mb-1">结果列表选择器</label>
                  <input v-model="form.ruleSearchList" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder=".book-list .item" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">书名规则</label>
                  <input v-model="form.ruleSearchName" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="h3 a@text" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">书籍链接规则</label>
                  <input v-model="form.ruleSearchUrl" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="h3 a@href" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">作者规则</label>
                  <input v-model="form.ruleSearchAuthor" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder=".author@text" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">封面图规则（可选）</label>
                  <input v-model="form.ruleSearchCover" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="img@data-src||img@src" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">简介规则（可选）</label>
                  <input v-model="form.ruleSearchIntro" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder=".intro@text" />
                </div>
              </div>
            </div>

            <div class="pt-2 border-t border-stone-200">
              <p class="font-semibold text-stone-700 mb-2">目录与正文解析规则</p>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label class="block text-stone-500 mb-1">目录页跳转规则（若详情页非目录页则填）</label>
                  <input v-model="form.ruleTocUrl" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="留空表示详情页即目录页" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">目录列表选择器</label>
                  <input v-model="form.ruleTocList" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="#list dd a" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">章节名规则</label>
                  <input v-model="form.ruleTocTitle" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="@text" />
                </div>
                <div>
                  <label class="block text-stone-500 mb-1">章节链接规则</label>
                  <input v-model="form.ruleTocLink" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="@href" />
                </div>
                <div class="col-span-2">
                  <label class="block text-stone-500 mb-1">正文内容选择器</label>
                  <input v-model="form.ruleContent" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="#content" />
                </div>
                <div class="col-span-2">
                  <label class="block text-stone-500 mb-1">正文正则净化（每行一条正则，匹配文字将被清除）</label>
                  <textarea v-model="form.ruleContentReplace" rows="2" class="w-full px-3 py-1.5 rounded-lg border border-stone-300 font-mono" placeholder="请收藏本站.*" />
                </div>
              </div>
            </div>
          </template>
        </div>

        <div class="px-6 py-4 border-t border-stone-200 flex justify-end gap-2.5 shrink-0 bg-stone-50">
          <button
            @click="showEditor = false"
            class="px-4 py-2 rounded-lg text-xs font-medium bg-white border border-stone-200 text-stone-700 hover:bg-stone-100"
          >
            取消
          </button>
          <button
            @click="saveForm"
            class="px-5 py-2 rounded-lg text-xs font-medium bg-stone-900 text-amber-50 hover:bg-stone-800"
          >
            保存书源
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
