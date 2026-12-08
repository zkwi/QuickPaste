<script setup lang="ts">
import { Image as ImageIcon } from 'lucide-vue-next'
import { onBeforeUnmount, ref, watch, type ComponentPublicInstance } from 'vue'
import {
  evictClipThumbnail,
  getCachedClipThumbnail,
  loadSharedClipThumbnail,
} from '../platform/thumbnailCache'

const props = withDefaults(defineProps<{
  clipId: string
  imageUrl?: string
  imageHash?: string
  lazy?: boolean
}>(), {
  lazy: true,
})

function supportsIntersectionObserver(): boolean {
  if (typeof IntersectionObserver !== 'function') return false
  const observe = IntersectionObserver.prototype?.observe
  if (typeof observe !== 'function') return false
  // happy-dom 暴露了未实现的空壳 IntersectionObserver，其 observe() 永远不会触发回调。
  const source = Function.prototype.toString.call(observe)
  return !/^\s*(?:function\s+)?observe\s*\([^)]*\)\s*\{\s*(?:\/\/[^\r\n]*\s*)*\}\s*$/.test(source)
}

const thumbnailUrl = ref<string>()
const rootEl = ref<Element | null>(null)
const isNearViewport = ref(!props.lazy || !supportsIntersectionObserver())
let loadGeneration = 0
let observer: IntersectionObserver | null = null

function setRootElement(element: Element | ComponentPublicInstance | null) {
  if (!element) {
    rootEl.value = null
    return
  }
  if (element instanceof Element) {
    rootEl.value = element
    return
  }
  rootEl.value = element.$el instanceof Element ? element.$el : null
}

function disconnectObserver() {
  observer?.disconnect()
  observer = null
}

watch(
  () => [props.lazy, rootEl.value, isNearViewport.value, thumbnailUrl.value] as const,
  ([lazy, element, visible, currentUrl]) => {
    disconnectObserver()
    if (!lazy || !supportsIntersectionObserver()) {
      isNearViewport.value = true
      return
    }
    if (visible || !element || currentUrl) return
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          isNearViewport.value = true
          disconnectObserver()
        }
      },
      { rootMargin: '160px' },
    )
    observer.observe(element)
  },
  { immediate: true },
)

watch(
  () => [props.clipId, props.imageUrl, props.imageHash, props.lazy, isNearViewport.value] as const,
  async () => {
    const generation = ++loadGeneration
    if (props.imageUrl) {
      thumbnailUrl.value = props.imageUrl
      return
    }
    const cached = getCachedClipThumbnail(props.clipId, props.imageHash)
    if (cached) {
      thumbnailUrl.value = cached
      return
    }
    thumbnailUrl.value = undefined
    if (props.lazy && !isNearViewport.value) return
    const thumbnail = await loadSharedClipThumbnail(props.clipId, props.imageHash)
    if (generation === loadGeneration) thumbnailUrl.value = thumbnail ?? undefined
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  loadGeneration += 1
  disconnectObserver()
})

function handleImageError() {
  if (!props.imageUrl) evictClipThumbnail(props.clipId, props.imageHash)
  thumbnailUrl.value = undefined
}
</script>

<template>
  <img
    v-if="thumbnailUrl"
    :ref="setRootElement"
    :src="thumbnailUrl"
    alt=""
    aria-hidden="true"
    draggable="false"
    decoding="async"
    :loading="lazy ? 'lazy' : undefined"
    @error="handleImageError"
  />
  <ImageIcon v-else :ref="setRootElement" :size="18" aria-hidden="true" />
</template>
