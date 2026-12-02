import { loadNativeClipThumbnail } from './history'

export const DEFAULT_THUMBNAIL_CACHE_LIMIT = 160

export type ThumbnailLoader = (clipId: string) => Promise<string | null>

export interface ClipThumbnailCache {
  getCached: (clipId: string, imageHash?: string) => string | undefined
  load: (clipId: string, imageHash?: string) => Promise<string | null>
  evict: (clipId: string, imageHash?: string) => void
  evictByClipId: (clipId: string) => void
  clear: () => void
  size: () => number
}

function makeThumbnailKey(clipId: string, imageHash?: string): string {
  return `${clipId}:${imageHash ?? ''}`
}

export function createClipThumbnailCache(
  loader: ThumbnailLoader = loadNativeClipThumbnail,
  maxEntries = DEFAULT_THUMBNAIL_CACHE_LIMIT,
): ClipThumbnailCache {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0
    ? maxEntries
    : DEFAULT_THUMBNAIL_CACHE_LIMIT
  const cache = new Map<string, string>()
  const pending = new Map<string, Promise<string | null>>()
  let clearGeneration = 0

  function touch(key: string, value: string): string {
    cache.delete(key)
    cache.set(key, value)
    return value
  }

  function store(key: string, value: string): void {
    if (cache.has(key)) {
      touch(key, value)
      return
    }
    while (cache.size >= limit) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      cache.delete(oldestKey)
    }
    cache.set(key, value)
  }

  function getCached(clipId: string, imageHash?: string): string | undefined {
    const key = makeThumbnailKey(clipId, imageHash)
    const value = cache.get(key)
    return value === undefined ? undefined : touch(key, value)
  }

  function load(clipId: string, imageHash?: string): Promise<string | null> {
    const key = makeThumbnailKey(clipId, imageHash)
    const cached = cache.get(key)
    if (cached !== undefined) return Promise.resolve(touch(key, cached))

    const existing = pending.get(key)
    if (existing) return existing

    const requestClearGeneration = clearGeneration
    let rawRequest: Promise<string | null>
    try {
      rawRequest = Promise.resolve(loader(clipId))
    } catch {
      rawRequest = Promise.resolve(null)
    }
    const request = rawRequest
      .then((thumbnail) => {
        if (thumbnail
          && clearGeneration === requestClearGeneration
          && pending.get(key) === request) {
          store(key, thumbnail)
        }
        return thumbnail ?? null
      })
      .catch(() => null)
      .finally(() => {
        if (pending.get(key) === request) pending.delete(key)
      })
    pending.set(key, request)
    return request
  }

  function evict(clipId: string, imageHash?: string): void {
    const key = makeThumbnailKey(clipId, imageHash)
    cache.delete(key)
    pending.delete(key)
  }

  function evictByClipId(clipId: string): void {
    const prefix = `${clipId}:`
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix)) cache.delete(key)
    }
    for (const key of [...pending.keys()]) {
      if (key.startsWith(prefix)) pending.delete(key)
    }
  }

  function clear(): void {
    clearGeneration += 1
    cache.clear()
    pending.clear()
  }

  return {
    getCached,
    load,
    evict,
    evictByClipId,
    clear,
    size: () => cache.size,
  }
}

const sharedClipThumbnailCache = createClipThumbnailCache((clipId) => loadNativeClipThumbnail(clipId))

export function getCachedClipThumbnail(clipId: string, imageHash?: string): string | undefined {
  return sharedClipThumbnailCache.getCached(clipId, imageHash)
}

export function loadSharedClipThumbnail(clipId: string, imageHash?: string): Promise<string | null> {
  return sharedClipThumbnailCache.load(clipId, imageHash)
}

export function evictClipThumbnail(clipId: string, imageHash?: string): void {
  sharedClipThumbnailCache.evict(clipId, imageHash)
}

export function evictClipThumbnailById(clipId: string): void {
  sharedClipThumbnailCache.evictByClipId(clipId)
}

export function clearClipThumbnailCache(): void {
  sharedClipThumbnailCache.clear()
}
