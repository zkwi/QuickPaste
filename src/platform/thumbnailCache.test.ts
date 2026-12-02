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
})
