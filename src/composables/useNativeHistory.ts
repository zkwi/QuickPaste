import { nextTick, ref, type Ref } from 'vue'
import type { ClipboardItem, LoadedClipboardItem } from '../domain/clipboard'
import { historyQueryKey, type HistoryPage, type HistoryQuery } from '../domain/historyQuery'
import { loadNativeClipPayload, queryNativeHistory } from '../platform/history'

export interface NativeQueryDescriptor {
  query: HistoryQuery
  impossible: boolean
}

export function descriptorQueryKey(descriptor: NativeQueryDescriptor): string {
  const baseKey = historyQueryKey(descriptor.query)
  return descriptor.impossible ? `impossible:${baseKey}` : baseKey
}

interface UseNativeHistoryOptions {
  nativeRuntime: boolean
  nativeSettingsReady: Ref<boolean>
  historyState: Ref<'loading' | 'ready' | 'error'>
  items: Ref<ClipboardItem[]>
  currentDescriptor: (cursor?: string) => NativeQueryDescriptor | null
  isFrozen: () => boolean
  flush: () => Promise<boolean>
  isUnmounted: () => boolean
  deferRefresh: (force: boolean) => void
  prepareRefresh: (force: boolean) => boolean | null
  onPayloadsInvalidated: () => void
  onQueryStarted: () => void
  applyPage: (
    page: HistoryPage,
    append: boolean,
    generation: number,
    queryKey: string,
    resolvedUpsertIds: string[],
  ) => Promise<boolean>
}

const HISTORY_RETRY_ATTEMPTS = 3
const HISTORY_RETRY_DELAY_MS = 200
const HISTORY_LOAD_TIMEOUT_MS = 1_400
const NATIVE_SEARCH_DEBOUNCE_MS = 120
const SEARCH_LOADING_INDICATOR_DELAY_MS = 120

export function useNativeHistory(options: UseNativeHistoryOptions) {
  const nextCursor = ref<string | undefined>(undefined)
  const totalCount = ref(options.items.value.length)
  const pageLoading = ref(false)
  const refreshGeneration = ref<number | null>(null)
  const searching = ref(false)
  const pendingUpserts = new Map<string, ClipboardItem>()
  const hydratedPayloads = new Map<string, { generation: number; item: LoadedClipboardItem }>()
  const pendingPayloadLoads = new Map<string, { generation: number; promise: Promise<LoadedClipboardItem | null> }>()
  let generation = 0
  const appliedQueryKey = ref('')
  let refreshQueued = false
  let refreshForced = false
  let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined
  let searchIndicatorTimer: ReturnType<typeof setTimeout> | undefined
  let activeQueryPromise: Promise<boolean> | null = null
  const abortQueryWaiters = new Set<() => void>()

  function abortActiveQueryWaits() {
    for (const abort of [...abortQueryWaiters]) abort()
    abortQueryWaiters.clear()
  }

  function clearSearchIndicator() {
    if (searchIndicatorTimer) clearTimeout(searchIndicatorTimer)
    searchIndicatorTimer = undefined
    searching.value = false
  }

  function scheduleSearchIndicator(requestGeneration: number) {
    clearSearchIndicator()
    if (options.historyState.value !== 'ready') return
    searchIndicatorTimer = setTimeout(() => {
      searchIndicatorTimer = undefined
      if (!options.isUnmounted() && refreshGeneration.value === requestGeneration) {
        searching.value = true
      }
    }, SEARCH_LOADING_INDICATOR_DELAY_MS)
  }

  function invalidatePayloads() {
    options.onPayloadsInvalidated()
    hydratedPayloads.clear()
    pendingPayloadLoads.clear()
  }

  function invalidateQuery() {
    generation += 1
    pageLoading.value = false
    refreshGeneration.value = null
    abortActiveQueryWaits()
    clearSearchIndicator()
    invalidatePayloads()
    return generation
  }

  function isCurrentGeneration(candidate: number) {
    return candidate === generation
  }

  function cachedPayload(clip: ClipboardItem): LoadedClipboardItem | null {
    if (clip.payloadLoaded !== false) return clip
    if (!options.nativeRuntime) return null
    const cached = hydratedPayloads.get(clip.id)
    return cached?.generation === generation ? cached.item : null
  }

  async function resolvePayload(clip: ClipboardItem): Promise<LoadedClipboardItem | null> {
    const available = cachedPayload(clip)
    if (available) return available

    const requestGeneration = generation
    const pending = pendingPayloadLoads.get(clip.id)
    if (pending?.generation === requestGeneration) return pending.promise
    const promise = (async () => {
      const result = await loadNativeClipPayload(clip.id)
      if (options.isUnmounted()
        || requestGeneration !== generation
        || !options.items.value.some((candidate) => candidate.id === clip.id)) return null
      if (result.status !== 'loaded') return null
      hydratedPayloads.set(clip.id, { generation: requestGeneration, item: result.item })
      return result.item
    })()
    pendingPayloadLoads.set(clip.id, { generation: requestGeneration, promise })
    try {
      return await promise
    } finally {
      const current = pendingPayloadLoads.get(clip.id)
      if (current?.promise === promise) pendingPayloadLoads.delete(clip.id)
    }
  }

  function waitOrAbort(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      const finish = (elapsed: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        abortQueryWaiters.delete(onAbort)
        resolve(elapsed)
      }
      const onAbort = () => finish(false)
      const timer = setTimeout(() => finish(true), ms)
      abortQueryWaiters.add(onAbort)
    })
  }

  async function queryWithRetry(
    nativeQuery: HistoryQuery,
    requestGeneration?: number,
  ): Promise<HistoryPage | null> {
    const isStale = () => options.isUnmounted()
      || (requestGeneration !== undefined && requestGeneration !== generation)
    for (let attempt = 0; attempt < HISTORY_RETRY_ATTEMPTS; attempt += 1) {
      if (isStale()) return null
      let timeout: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const timedOut = new Promise<null>((resolve) => {
        const finish = () => {
          if (timeout) clearTimeout(timeout)
          timeout = undefined
          if (onAbort) {
            abortQueryWaiters.delete(onAbort)
            onAbort = undefined
          }
          resolve(null)
        }
        onAbort = finish
        abortQueryWaiters.add(finish)
        timeout = setTimeout(finish, HISTORY_LOAD_TIMEOUT_MS)
      })
      const loaded = await Promise.race([queryNativeHistory(nativeQuery), timedOut])
      if (timeout) clearTimeout(timeout)
      if (onAbort) abortQueryWaiters.delete(onAbort)
      if (isStale()) return null
      if (loaded !== null) return loaded
      if (attempt < HISTORY_RETRY_ATTEMPTS - 1) {
        const elapsed = await waitOrAbort(HISTORY_RETRY_DELAY_MS)
        if (!elapsed || isStale()) return null
      }
    }
    return null
  }

  function applyPageState(page: HistoryPage, queryKey: string) {
    nextCursor.value = page.nextCursor
    totalCount.value = page.totalCount
    appliedQueryKey.value = queryKey
  }

  async function runQuery(append = false, force = false): Promise<boolean> {
    if (options.isFrozen()) {
      options.deferRefresh(force)
      return false
    }
    const cursor = append ? nextCursor.value : undefined
    const descriptor = options.currentDescriptor(cursor)
    if (!descriptor || append && (!cursor || pageLoading.value)) return false

    const requestedKey = descriptorQueryKey(descriptor)
    const samePage = requestedKey === appliedQueryKey.value && refreshGeneration.value === null
    if (append && !samePage) return false
    if (!append && !force && options.historyState.value === 'ready' && samePage) return true
    const requestGeneration = append ? generation : ++generation
    if (!append) {
      abortActiveQueryWaits()
      refreshGeneration.value = requestGeneration
      scheduleSearchIndicator(requestGeneration)
      invalidatePayloads()
      options.onQueryStarted()
      // 游标与已显示的页面一起替换。取消在途搜索时，原列表仍可继续翻页。
      pageLoading.value = false
    } else {
      pageLoading.value = true
    }

    const execute = (async () => {
      try {
        const flushed = await options.flush()
        if (options.isUnmounted() || requestGeneration !== generation) return false
        const latestDescriptor = options.currentDescriptor()
        if (!latestDescriptor || descriptorQueryKey(latestDescriptor) !== requestedKey || !flushed) return false
        const resolvedUpsertIds = [...pendingUpserts.keys()]
        if (descriptor.impossible) {
          return options.applyPage({ items: [], totalCount: 0 }, false, requestGeneration, requestedKey, resolvedUpsertIds)
        }
        const page = await queryWithRetry(descriptor.query, requestGeneration)
        if (options.isUnmounted() || requestGeneration !== generation) return false
        const currentDescriptor = options.currentDescriptor()
        if (!currentDescriptor || descriptorQueryKey(currentDescriptor) !== requestedKey) return false
        if (!page) {
          options.historyState.value = 'error'
          return false
        }
        return options.applyPage(page, append, requestGeneration, requestedKey, resolvedUpsertIds)
      } finally {
        if (append && requestGeneration === generation) pageLoading.value = false
        if (!append && refreshGeneration.value === requestGeneration) {
          refreshGeneration.value = null
          clearSearchIndicator()
        }
      }
    })()

    if (!append) {
      activeQueryPromise = execute
      void execute.finally(() => {
        if (activeQueryPromise === execute) activeQueryPromise = null
      })
    }
    return execute
  }

  function hasPendingSearch(): boolean {
    if (!options.nativeRuntime || options.historyState.value !== 'ready') return false
    if (searchDebounceTimer !== undefined || refreshQueued || refreshGeneration.value !== null) {
      return true
    }
    const descriptor = options.currentDescriptor()
    if (!descriptor) return false
    return descriptorQueryKey(descriptor) !== appliedQueryKey.value
  }

  async function settlePendingSearch(): Promise<boolean> {
    if (!options.nativeRuntime) return true
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (options.isUnmounted() || options.isFrozen() || options.historyState.value !== 'ready') {
        return false
      }
      if (searchDebounceTimer !== undefined || refreshQueued) {
        const shouldForce = refreshForced
        cancelSearchRefresh()
        refreshQueued = false
        refreshForced = false
        const completed = await runQuery(false, shouldForce)
        if (!completed && !hasPendingSearch()) return false
        continue
      }
      if (activeQueryPromise) {
        await activeQueryPromise
        continue
      }
      const descriptor = options.currentDescriptor()
      if (!descriptor) return true
      if (descriptorQueryKey(descriptor) === appliedQueryKey.value) return true
      const completed = await runQuery(false, false)
      if (!completed) return false
    }
    const descriptor = options.currentDescriptor()
    return Boolean(descriptor
      && descriptorQueryKey(descriptor) === appliedQueryKey.value
      && refreshGeneration.value === null)
  }

  function cancelSearchRefresh() {
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
    searchDebounceTimer = undefined
    if (options.isUnmounted()) {
      abortActiveQueryWaits()
      clearSearchIndicator()
    }
  }

  function scheduleSearchRefresh() {
    cancelSearchRefresh()
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = undefined
      queueRefresh()
    }, NATIVE_SEARCH_DEBOUNCE_MS)
  }

  function queueRefresh(force = false) {
    cancelSearchRefresh()
    if (!options.nativeRuntime || !options.nativeSettingsReady.value || options.historyState.value === 'error') return
    const preparedForce = options.prepareRefresh(force)
    if (preparedForce === null) return
    refreshForced ||= preparedForce
    if (refreshQueued) return
    refreshQueued = true
    void nextTick(() => {
      if (!refreshQueued) return
      refreshQueued = false
      const shouldForce = refreshForced
      refreshForced = false
      if (!options.isUnmounted()) void runQuery(false, shouldForce)
    })
  }

  return {
    nextCursor,
    totalCount,
    pageLoading,
    refreshGeneration,
    searching,
    appliedQueryKey,
    pendingUpserts,
    invalidateQuery,
    isCurrentGeneration,
    cachedPayload,
    resolvePayload,
    queryWithRetry,
    applyPageState,
    runQuery,
    hasPendingSearch,
    settlePendingSearch,
    cancelSearchRefresh,
    scheduleSearchRefresh,
    queueRefresh,
  }
}
