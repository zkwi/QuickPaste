<script setup lang="ts">
import { Image as ImageIcon } from 'lucide-vue-next'
import { ref, watch } from 'vue'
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
let loadGeneration = 0

watch(
  () => [props.clipId, props.imageUrl, props.imageHash] as const,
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
    const thumbnail = await loadSharedClipThumbnail(props.clipId, props.imageHash)
    if (generation === loadGeneration) thumbnailUrl.value = thumbnail ?? undefined
  },
  { immediate: true },
)

function handleImageError() {
  if (!props.imageUrl) evictClipThumbnail(props.clipId, props.imageHash)
  thumbnailUrl.value = undefined
}
</script>

<template>
  <img
    v-if="thumbnailUrl"
    :src="thumbnailUrl"
    alt=""
    aria-hidden="true"
    draggable="false"
    decoding="async"
    :loading="lazy ? 'lazy' : undefined"
    @error="handleImageError"
  />
  <ImageIcon v-else :size="18" aria-hidden="true" />
</template>
