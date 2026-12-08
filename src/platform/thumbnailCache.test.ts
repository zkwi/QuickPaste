import { flushPromises, mount } from '@vue/test-utils'
import ClipImageThumbnail from '../components/ClipImageThumbnail.vue'
import {
  clearClipThumbnailCache,
  createClipThumbnailCache,
} from './thumbnailCache'

const loadNativeClipThumbnailMock = vi.hoisted(() => vi.fn())

vi.mock('./history', async (importOriginal) => ({
  ...await importOriginal<typeof import('./history')>(),
  loadNativeClipThumbnail: loadNativeClipThumbnailMock,
}))

describe('clip thumbnail LRU cache', () => {
  beforeEach(() => {
    clearClipThumbnailCache()
    loadNativeClipThumbnailMock.mockReset().mockResolvedValue(null)
  })

  it('deduplicates concurrent loads and caches hits across calls', async () => {
    let resolveLoad: ((value: string | null) => void) | undefined
    const loader = vi.fn(() => new Promise<string | null>((resolve) => {
      resolveLoad = resolve
    }))
    const cache = createClipThumbnailCache(loader, 4)

    const first = cache.load('clip-1', 'hash-1')
    const second = cache.load('clip-1', 'hash-1')
    expect(loader).toHaveBeenCalledTimes(1)

    resolveLoad?.('data:image/png;base64,MQ==')
    await expect(Promise.all([first, second])).resolves.toEqual([
      'data:image/png;base64,MQ==',
      'data:image/png;base64,MQ==',
    ])

    expect(cache.getCached('clip-1', 'hash-1')).toBe('data:image/png;base64,MQ==')
    await expect(cache.load('clip-1', 'hash-1')).resolves.toBe('data:image/png;base64,MQ==')
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('evicts the least recently used entry when exceeding capacity', async () => {
    const loader = vi.fn(async (id: string) => `data:image/png;base64,${id}`)
    const cache = createClipThumbnailCache(loader, 2)

    await cache.load('clip-1', 'h1')
    await cache.load('clip-2', 'h2')
    // Touch clip-1 so clip-2 becomes the least recently used item.
    expect(cache.getCached('clip-1', 'h1')).toBe('data:image/png;base64,clip-1')

    await cache.load('clip-3', 'h3')

    expect(cache.size()).toBe(2)
    expect(cache.getCached('clip-1', 'h1')).toBe('data:image/png;base64,clip-1')
    expect(cache.getCached('clip-2', 'h2')).toBeUndefined()
    expect(cache.getCached('clip-3', 'h3')).toBe('data:image/png;base64,clip-3')
  })

  it('prevents stale in-flight results from repopulating cache after clear or evict', async () => {
    let resolveFirst: ((value: string | null) => void) | undefined
    let resolveSecond: ((value: string | null) => void) | undefined
    const loader = vi.fn()
      .mockImplementationOnce(() => new Promise<string | null>((resolve) => {
        resolveFirst = resolve
      }))
      .mockImplementationOnce(() => new Promise<string | null>((resolve) => {
        resolveSecond = resolve
      }))
    const cache = createClipThumbnailCache(loader, 4)

    const p1 = cache.load('clip-a', 'ha')
    cache.clear()
    resolveFirst?.('data:image/png;base64,stale-a')
    await p1
    expect(cache.getCached('clip-a', 'ha')).toBeUndefined()

    const p2 = cache.load('clip-b', 'hb')
    cache.evictByClipId('clip-b')
    resolveSecond?.('data:image/png;base64,stale-b')
    await p2
    expect(cache.getCached('clip-b', 'hb')).toBeUndefined()

    // Evicting during an in-flight load also lets a fresh concurrent reload populate cache cleanly.
    let resolveThird: ((value: string | null) => void) | undefined
    loader.mockImplementationOnce(() => new Promise<string | null>((resolve) => {
      resolveThird = resolve
    }))
    const p3 = cache.load('clip-c', 'hc')
    cache.evict('clip-c', 'hc')
    loader.mockResolvedValueOnce('data:image/png;base64,fresh-c')
    const p4 = cache.load('clip-c', 'hc')
    await expect(p4).resolves.toBe('data:image/png;base64,fresh-c')
    resolveThird?.('data:image/png;base64,stale-c')
    await p3
    expect(cache.getCached('clip-c', 'hc')).toBe('data:image/png;base64,fresh-c')
  })

  it('shares cached thumbnails across ClipImageThumbnail remounts and evicts on image error', async () => {
    const thumb = 'data:image/png;base64,shared-thumb'
    loadNativeClipThumbnailMock.mockResolvedValue(thumb)

    const first = mount(ClipImageThumbnail, {
      props: { clipId: 'img-1', imageHash: 'a'.repeat(64) },
    })
    await flushPromises()
    const firstImg = first.get('img')
    expect(firstImg.attributes('src')).toBe(thumb)
    expect(firstImg.attributes('decoding')).toBe('async')
    expect(firstImg.attributes('loading')).toBe('lazy')
    expect(loadNativeClipThumbnailMock).toHaveBeenCalledTimes(1)
    first.unmount()

    // Remounting another instance resolves synchronously from shared LRU without a second IPC call.
    const second = mount(ClipImageThumbnail, {
      props: { clipId: 'img-1', imageHash: 'a'.repeat(64), lazy: false },
    })
    const secondImg = second.get('img')
    expect(secondImg.attributes('src')).toBe(thumb)
    expect(secondImg.attributes('loading')).toBeUndefined()
    expect(loadNativeClipThumbnailMock).toHaveBeenCalledTimes(1)

    // Image load failure evicts the broken thumbnail entry so a future mount retries IPC.
    await secondImg.trigger('error')
    expect(second.find('img').exists()).toBe(false)
    second.unmount()

    const replacement = 'data:image/png;base64,reloaded-thumb'
    loadNativeClipThumbnailMock.mockResolvedValueOnce(replacement)
    const third = mount(ClipImageThumbnail, {
      props: { clipId: 'img-1', imageHash: 'a'.repeat(64) },
    })
    await flushPromises()
    expect(loadNativeClipThumbnailMock).toHaveBeenCalledTimes(2)
    expect(third.get('img').attributes('src')).toBe(replacement)
    third.unmount()
  })

  it('defers lazy thumbnail IPC with IntersectionObserver (rootMargin 160px) and falls back when unavailable', async () => {
    const observedInstances: Array<{
      options?: IntersectionObserverInit
      targets: Element[]
      disconnected: boolean
      trigger: (isIntersecting: boolean) => void
    }> = []

    class FakeIntersectionObserver {
      private callback: IntersectionObserverCallback
      private record: (typeof observedInstances)[number]

      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.callback = callback
        this.record = {
          options,
          targets: [],
          disconnected: false,
          trigger: (isIntersecting: boolean) => {
            this.callback(
              this.record.targets.map((target) => ({ isIntersecting, target } as IntersectionObserverEntry)),
              this as unknown as IntersectionObserver,
            )
          },
        }
        observedInstances.push(this.record)
      }

      observe(target: Element) {
        this.record.targets.push(target)
      }

      unobserve(target: Element) {
        this.record.targets = this.record.targets.filter((candidate) => candidate !== target)
      }

      disconnect() {
        this.record.disconnected = true
      }

      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
    try {
      const thumb = 'data:image/png;base64,observed-thumb'
      loadNativeClipThumbnailMock.mockResolvedValue(thumb)

      const lazyWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'lazy-img', imageHash: 'b'.repeat(64) },
      })
      await flushPromises()

      expect(loadNativeClipThumbnailMock).not.toHaveBeenCalled()
      expect(observedInstances).toHaveLength(1)
      expect(observedInstances[0].options).toEqual({ rootMargin: '160px' })
      expect(observedInstances[0].targets).toHaveLength(1)

      // Offscreen notification keeps IPC deferred.
      observedInstances[0].trigger(false)
      await flushPromises()
      expect(loadNativeClipThumbnailMock).not.toHaveBeenCalled()

      // Entering the 160px margin triggers IPC once and disconnects the observer.
      observedInstances[0].trigger(true)
      await flushPromises()
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledTimes(1)
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledWith('lazy-img')
      expect(lazyWrapper.get('img').attributes('src')).toBe(thumb)
      expect(observedInstances[0].disconnected).toBe(true)
      lazyWrapper.unmount()

      // Cached thumbnail resolves synchronously without allocating a new observer.
      const cachedWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'lazy-img', imageHash: 'b'.repeat(64) },
      })
      expect(cachedWrapper.get('img').attributes('src')).toBe(thumb)
      expect(observedInstances).toHaveLength(1)
      cachedWrapper.unmount()

      // Unmounting an offscreen thumbnail before intersection disconnects cleanly without IPC.
      const offscreenWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'offscreen-img', imageHash: 'c'.repeat(64) },
      })
      await flushPromises()
      expect(observedInstances).toHaveLength(2)
      offscreenWrapper.unmount()
      expect(observedInstances[1].disconnected).toBe(true)
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledTimes(1)

      // Non-lazy mode (e.g. hover preview) loads immediately without waiting for intersection.
      const eagerWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'eager-img', imageHash: 'd'.repeat(64), lazy: false },
      })
      await flushPromises()
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledWith('eager-img')
      expect(eagerWrapper.get('img').attributes('src')).toBe(thumb)
      eagerWrapper.unmount()

      // Missing IntersectionObserver falls back to direct loading.
      vi.stubGlobal('IntersectionObserver', undefined)
      const fallbackWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'fallback-img', imageHash: 'e'.repeat(64) },
      })
      await flushPromises()
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledWith('fallback-img')
      expect(fallbackWrapper.get('img').attributes('src')).toBe(thumb)
      fallbackWrapper.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shares a single IntersectionObserver across multiple lazy thumbnails and disconnects once idle', async () => {
    interface SharedObserverRecord {
      targets: Element[]
      disconnected: boolean
      triggerTarget: (target: Element, isIntersecting: boolean) => void
    }
    const records: SharedObserverRecord[] = []
    class SharedFakeIntersectionObserver {
      readonly root = null
      readonly rootMargin = '160px'
      readonly thresholds = [0]
      private readonly record: SharedObserverRecord

      constructor(callback: IntersectionObserverCallback) {
        const record: SharedObserverRecord = {
          targets: [],
          disconnected: false,
          triggerTarget: (target, isIntersecting) => {
            callback(
              [{
                target,
                isIntersecting,
                intersectionRatio: isIntersecting ? 1 : 0,
              } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            )
          },
        }
        this.record = record
        records.push(record)
      }

      observe(target: Element) {
        this.record.targets.push(target)
      }

      unobserve(target: Element) {
        this.record.targets = this.record.targets.filter((candidate) => candidate !== target)
      }

      disconnect() {
        this.record.disconnected = true
      }

      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    vi.stubGlobal('IntersectionObserver', SharedFakeIntersectionObserver)
    try {
      loadNativeClipThumbnailMock.mockImplementation(async (clipId: string) => `data:image/png;base64,${clipId}`)
      const wrappers = ['shared-1', 'shared-2', 'shared-3'].map((clipId, index) => mount(ClipImageThumbnail, {
        props: { clipId, imageHash: String(index + 1).repeat(64) },
      }))
      await flushPromises()

      expect(records).toHaveLength(1)
      expect(records[0].targets).toHaveLength(3)
      expect(records[0].disconnected).toBe(false)
      expect(loadNativeClipThumbnailMock).not.toHaveBeenCalled()

      // Only the intersecting thumbnail loads; the shared observer stays active for remaining targets.
      const firstTarget = records[0].targets[0]
      records[0].triggerTarget(firstTarget, true)
      await flushPromises()
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledTimes(1)
      expect(loadNativeClipThumbnailMock).toHaveBeenCalledWith('shared-1')
      expect(records[0].targets).toHaveLength(2)
      expect(records[0].disconnected).toBe(false)

      // Unmounting remaining wrappers drops ref-count to 0 and disconnects the shared observer.
      for (const item of wrappers) item.unmount()
      expect(records[0].targets).toHaveLength(0)
      expect(records[0].disconnected).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('isolates cleanup when IntersectionObserver is replaced so stale unmounts cannot disconnect a newer pool', async () => {
    interface PoolRecord {
      unobserved: Element[]
      disconnected: boolean
    }
    const createObserverClass = (record: PoolRecord) => class IsolatedFakeObserver {
      readonly root = null
      readonly rootMargin = '160px'
      readonly thresholds = [0]
      observe(_target: Element) { void _target }
      unobserve(target: Element) { record.unobserved.push(target) }
      disconnect() { record.disconnected = true }
      takeRecords(): IntersectionObserverEntry[] { return [] }
    }

    const firstRecord: PoolRecord = { unobserved: [], disconnected: false }
    const secondRecord: PoolRecord = { unobserved: [], disconnected: false }
    try {
      vi.stubGlobal('IntersectionObserver', createObserverClass(firstRecord))
      const firstWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'iso-1', imageHash: 'a'.repeat(64) },
      })
      await flushPromises()

      vi.stubGlobal('IntersectionObserver', createObserverClass(secondRecord))
      const secondWrapper = mount(ClipImageThumbnail, {
        props: { clipId: 'iso-2', imageHash: 'b'.repeat(64) },
      })
      await flushPromises()
      expect(firstRecord.disconnected).toBe(true)
      expect(secondRecord.disconnected).toBe(false)

      // Unmounting the wrapper from the replaced pool must not touch or disconnect the active second pool.
      firstWrapper.unmount()
      expect(secondRecord.unobserved).toHaveLength(0)
      expect(secondRecord.disconnected).toBe(false)

      secondWrapper.unmount()
      expect(secondRecord.disconnected).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
