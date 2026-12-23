<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  title: string
  author?: string
  coverUrl?: string
  compact?: boolean
}>()

const imgFailed = ref(false)

const palettes = [
  'from-stone-800 via-stone-700 to-amber-900',
  'from-emerald-900 via-teal-800 to-stone-800',
  'from-slate-800 via-indigo-950 to-slate-900',
  'from-rose-950 via-amber-950 to-stone-900',
  'from-amber-900 via-orange-950 to-stone-900',
  'from-cyan-950 via-slate-800 to-zinc-900',
]

const gradientClass = computed(() => {
  let hash = 0
  for (let i = 0; i < props.title.length; i++) {
    hash = (hash * 31 + props.title.charCodeAt(i)) | 0
  }
  return palettes[Math.abs(hash) % palettes.length]
})

const shortTitle = computed(() => {
  const t = props.title.trim()
  return t.length > 14 ? t.slice(0, 14) + '…' : t
})
</script>

<template>
  <div
    class="relative overflow-hidden rounded-lg shadow-md select-none shrink-0 bg-stone-800"
    :class="compact ? 'w-14 h-20' : 'w-full aspect-[3/4]'"
  >
    <img
      v-if="coverUrl && !imgFailed"
      :src="coverUrl"
      :alt="title"
      class="w-full h-full object-cover"
      @error="imgFailed = true"
    />
    <div
      v-else
      class="w-full h-full bg-gradient-to-br flex flex-col justify-between p-3 text-amber-50 relative"
      :class="gradientClass"
    >
      <!-- Subtle book spine crease -->
      <div class="absolute inset-y-0 left-0 w-2.5 bg-gradient-to-r from-black/35 via-white/10 to-transparent" />
      <!-- Decorative inner border -->
      <div
        v-if="!compact"
        class="absolute inset-2.5 border border-amber-200/20 rounded pointer-events-none"
      />
      <div class="relative z-10 pl-1.5 pt-1">
        <div
          class="font-serif font-semibold leading-snug tracking-wide text-amber-50/95"
          :class="compact ? 'text-[10px] line-clamp-3' : 'text-sm line-clamp-3'"
        >
          {{ shortTitle }}
        </div>
      </div>
      <div
        v-if="!compact && author"
        class="relative z-10 pl-1.5 pb-0.5 text-[11px] text-amber-200/75 truncate"
      >
        {{ author }}
      </div>
    </div>
  </div>
</template>
