<script lang="ts">
interface SharedObserverPool {
  ctor: typeof IntersectionObserver
  observer: IntersectionObserver
  callbacks: WeakMap<Element, () => void>
  count: number
}

let activePool: SharedObserverPool | null = null

function supportsIntersectionObserver(): boolean {
  if (typeof IntersectionObserver !== 'function') return false
  const observe = IntersectionObserver.prototype?.observe
  if (typeof observe !== 'function') return false
  // happy-dom 暴露了未实现的空壳 IntersectionObserver，其 observe() 永远不会触发回调。
  const source = Function.prototype.toString.call(observe)
  return !/^\s*(?:function\s+)?observe\s*\([^)]*\)\s*\{\s*(?:\/\/[^\r\n]*\s*)*\}\s*$/.test(source)
}

function releasePoolIfIdle(pool: SharedObserverPool) {
  if (pool.count === 0 && activePool === pool) {
    pool.observer.disconnect()
    activePool = null
  }
}

function getSharedObserverPool(): SharedObserverPool | null {
  if (!supportsIntersectionObserver()) return null
  if (!activePool || activePool.ctor !== IntersectionObserver) {
    activePool?.observer.disconnect()
    const pool: SharedObserverPool = {
      ctor: IntersectionObserver,
      callbacks: new WeakMap<Element, () => void>(),
      count: 0,
      observer: null as unknown as IntersectionObserver,
    }
    pool.observer = new IntersectionObserver(
      (entries) => {
        if (activePool !== pool) return
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const callback = pool.callbacks.get(entry.target)
          if (callback) {
            pool.callbacks.delete(entry.target)
            pool.count = Math.max(0, pool.count - 1)
            pool.observer.unobserve(entry.target)
            callback()
          }
        }
        releasePoolIfIdle(pool)
      },
      { rootMargin: '160px' },
    )
    activePool = pool
  }
  return activePool
}

function observeSharedTarget(element: Element, onIntersect: () => void): (() => void) | null {
  const pool = getSharedObserverPool()
  if (!pool) return null
  let active = true
  pool.callbacks.set(element, () => {
    active = false
    onIntersect()
  })
  pool.count += 1
  pool.observer.observe(element)
  return () => {
    if (!active) return
    active = false
    if (pool.callbacks.delete(element)) {
      pool.count = Math.max(0, pool.count - 1)
    }
    pool.observer.unobserve(element)
    releasePoolIfIdle(pool)
  }
}
</script>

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

const thumbnailUrl = ref<string>()
const rootEl = ref<Element | null>(null)
const isNearViewport = ref(!props.lazy || !supportsIntersectionObserver())
let loadGeneration = 0
let stopObserving: (() => void) | null = null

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

function unobserveCurrent() {
  stopObserving?.()
  stopObserving = null
}

watch(
  () => [props.lazy, rootEl.value, isNearViewport.value, thumbnailUrl.value] as const,
  ([lazy, element, visible, currentUrl]) => {
    unobserveCurrent()
    if (!lazy || !supportsIntersectionObserver()) {
      isNearViewport.value = true
      return
    }
    if (visible || !element || currentUrl) return
    const stop = observeSharedTarget(element, () => {
      stopObserving = null
      isNearViewport.value = true
    })
    if (!stop) {
      isNearViewport.value = true
      return
    }
    stopObserving = stop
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
  unobserveCurrent()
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
