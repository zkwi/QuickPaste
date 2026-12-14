import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import App from './App.vue'
import { encodeHistoryCursor } from './domain/historyQuery'
import { normalizeStoredSettings } from './domain/settings'
import { clearClipThumbnailCache, getCachedClipThumbnail } from './platform/thumbnailCache'

enableAutoUnmount(afterEach)

const settingsMocks = vi.hoisted(() => ({
  getLaunchAtStartup: vi.fn(),
  loadPortableSettings: vi.fn(),
  savePortableSettings: vi.fn(),
  setCaptureExclusions: vi.fn(),
  setElevatedPasteEnabled: vi.fn(),
  setGlobalShortcut: vi.fn(),
  setLaunchAtStartup: vi.fn(),
  setScreenCaptureProtection: vi.fn(),
}))

const desktopMocks = vi.hoisted(() => ({
  cancelNativeQuit: vi.fn(),
  connectCaptureAvailability: vi.fn(),
  connectNativeClipboard: vi.fn(),
  connectQuitRequested: vi.fn(),
  connectQuickPanelSession: vi.fn(),
  connectLibraryOpenRequested: vi.fn(),
  exitNativeApp: vi.fn(),
  getNativeCaptureAvailability: vi.fn(),
  connectPasteTarget: vi.fn(),
  setNativeCapturePaused: vi.fn(),
}))

const windowMocks = vi.hoisted(() => ({
  observeWindowMaximizedState: vi.fn().mockResolvedValue(() => undefined),
  runWindowAction: vi.fn().mockResolvedValue(true),
  setOnboardingWindowActive: vi.fn().mockResolvedValue(true),
  setQuickPanelPinned: vi.fn().mockResolvedValue(true),
  setWindowMode: vi.fn().mockResolvedValue(true),
}))

const historyMocks = vi.hoisted(() => ({
  applyNativeHistoryBatch: vi.fn(),
  applyNativeHistoryMutation: vi.fn(),
  clearNativeOrdinaryHistory: vi.fn(),
  compactNativeHistoryDatabase: vi.fn(),
  commitNativeHistoryRestore: vi.fn(),
  createNativeHistoryCollection: vi.fn(),
  createNativeHistoryBackup: vi.fn(),
  deleteNativeHistoryCollection: vi.fn(),
  discardNativeHistoryRestore: vi.fn(),
  getNativeHistoryHealth: vi.fn(),
  getNativeStorageStats: vi.fn(),
  listNativeHistoryCollections: vi.fn(),
  loadNativeClipThumbnail: vi.fn(),
  loadNativeClipPayload: vi.fn(),
  loadNativeHistory: vi.fn(),
  openNativeHistoryDataDirectory: vi.fn(),
  prepareNativeHistoryRestore: vi.fn(),
  queryNativeHistory: vi.fn(),
  renameNativeHistoryCollection: vi.fn(),
  saveNativeHistorySnippet: vi.fn(),
}))

const ocrMocks = vi.hoisted(() => ({
  invalidateNativeClipboardOcr: vi.fn(),
  listNativePendingOcrImages: vi.fn(),
  markNativeClipOcrFailed: vi.fn(),
  recognizeNativeClipImage: vi.fn(),
  setNativeClipboardOcrEnabled: vi.fn(),
}))

const metricsMocks = vi.hoisted(() => ({
  acknowledgeQuickPanelFirstFrame: vi.fn(),
}))

const clipboardMocks = vi.hoisted(() => ({
  copyFiles: vi.fn().mockResolvedValue('copied'),
  copyFormats: vi.fn().mockResolvedValue(true),
  copyImage: vi.fn().mockResolvedValue(true),
  copyText: vi.fn().mockResolvedValue(true),
  pasteFiles: vi.fn().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false }),
  pasteFormats: vi.fn().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false }),
  pasteImage: vi.fn().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false }),
  pasteText: vi.fn().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false }),
}))

const systemMocks = vi.hoisted(() => ({
  openExternalLink: vi.fn().mockResolvedValue(true),
  openFilePath: vi.fn().mockResolvedValue(true),
  revealFilePath: vi.fn().mockResolvedValue(true),
  saveClipboardImage: vi.fn().mockResolvedValue('saved'),
}))

const updaterMocks = vi.hoisted(() => ({
  checkForUpdate: vi.fn(),
  connectUpdateCheckRequested: vi.fn(),
  downloadUpdate: vi.fn(),
  getCurrentVersion: vi.fn(),
  installDownloadedUpdate: vi.fn(),
}))

vi.mock('./platform/settings', () => settingsMocks)
vi.mock('./platform/desktop', () => ({
  cancelNativeQuit: desktopMocks.cancelNativeQuit,
  connectCaptureAvailability: desktopMocks.connectCaptureAvailability,
  connectCaptureState: vi.fn().mockResolvedValue(() => undefined),
    connectNativeClipboard: desktopMocks.connectNativeClipboard,
    connectPasteTarget: desktopMocks.connectPasteTarget,
    connectQuitRequested: desktopMocks.connectQuitRequested,
    connectQuickPanelSession: desktopMocks.connectQuickPanelSession,
  connectLibraryOpenRequested: desktopMocks.connectLibraryOpenRequested,
  exitNativeApp: desktopMocks.exitNativeApp,
  getNativeCaptureAvailability: desktopMocks.getNativeCaptureAvailability,
  isTauriRuntime: () => true,
  setNativeCapturePaused: desktopMocks.setNativeCapturePaused,
}))
vi.mock('./platform/history', async (importOriginal) => ({
  ...await importOriginal<typeof import('./platform/history')>(),
  ...historyMocks,
}))
vi.mock('./platform/ocr', async (importOriginal) => ({
  ...await importOriginal<typeof import('./platform/ocr')>(),
  ...ocrMocks,
}))
vi.mock('./platform/metrics', () => metricsMocks)
vi.mock('./platform/clipboard', () => clipboardMocks)
vi.mock('./platform/system', () => systemMocks)
vi.mock('./platform/window', () => windowMocks)
vi.mock('./platform/updater', () => updaterMocks)

const defaultStorageStats = {
  databaseBytes: 4096,
  walBytes: 0,
  shmBytes: 0,
  totalPhysicalBytes: 4096,
  recordCount: 0,
  pinnedCount: 0,
  permanentCount: 0,
  imageBytes: 0,
  richFormatBytes: 0,
  fileRecordCount: 0,
  logicalBytes: 0,
  oldestCopiedAt: null,
  newestCopiedAt: null,
  maxRecords: Number.MAX_SAFE_INTEGER,
  maxImageBytes: 268_435_456,
  retentionDays: 30,
}

function pendingOcrImage(id = 'ocr-image', imageHash = 'a'.repeat(64)) {
  return {
    id,
    kind: 'image',
    title: '剪贴板图片',
    content: 'data:image/png;base64,iVBORw0KGgo=',
    sourceApp: 'SnippingTool',
    copiedAt: '2026-07-19T10:00:00.000Z',
    pinned: false,
    searchTerms: [],
    formats: ['image'],
    imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    imageHash,
    ocrStatus: 'pending',
  }
}

describe('native setting reliability', () => {
  let legacyHistory: Array<Record<string, unknown>> | null = null

  afterEach(() => {
    vi.useRealTimers()
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-24T04:00:00.000Z'))
    clearClipThumbnailCache()
    localStorage.clear()
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({ onboardingCompleted: true }))
    vi.clearAllMocks()
    settingsMocks.getLaunchAtStartup.mockResolvedValue(false)
    settingsMocks.loadPortableSettings.mockReset().mockResolvedValue(undefined)
    settingsMocks.savePortableSettings.mockReset().mockResolvedValue(true)
    historyMocks.clearNativeOrdinaryHistory.mockReset().mockResolvedValue(0)
    settingsMocks.setCaptureExclusions.mockResolvedValue(true)
    settingsMocks.setElevatedPasteEnabled.mockResolvedValue(true)
    settingsMocks.setGlobalShortcut.mockResolvedValue(true)
    settingsMocks.setLaunchAtStartup.mockResolvedValue(true)
    settingsMocks.setScreenCaptureProtection.mockResolvedValue(true)
    desktopMocks.setNativeCapturePaused.mockResolvedValue(true)
    desktopMocks.cancelNativeQuit.mockResolvedValue(true)
    desktopMocks.connectCaptureAvailability.mockResolvedValue(() => undefined)
    desktopMocks.connectNativeClipboard.mockResolvedValue(() => undefined)
    desktopMocks.connectPasteTarget.mockResolvedValue(() => undefined)
    desktopMocks.connectQuitRequested.mockResolvedValue(() => undefined)
    desktopMocks.connectQuickPanelSession.mockResolvedValue(() => undefined)
    desktopMocks.connectLibraryOpenRequested.mockResolvedValue(() => undefined)
    desktopMocks.exitNativeApp.mockResolvedValue(true)
    desktopMocks.getNativeCaptureAvailability.mockResolvedValue({ available: true, initialized: true })
    windowMocks.setQuickPanelPinned.mockReset().mockResolvedValue(true)
    windowMocks.observeWindowMaximizedState.mockReset().mockResolvedValue(() => undefined)
    windowMocks.runWindowAction.mockReset().mockResolvedValue(true)
    windowMocks.setOnboardingWindowActive.mockReset().mockResolvedValue(true)
    windowMocks.setWindowMode.mockReset().mockResolvedValue(true)
    historyMocks.loadNativeHistory.mockReset().mockResolvedValue([])
    historyMocks.queryNativeHistory.mockReset().mockImplementation(async (query) => {
      if (legacyHistory === null) {
        const loaded = await historyMocks.loadNativeHistory()
        if (loaded === null) return null
        legacyHistory = loaded
      }
      const normalizedText = String(query.text ?? '').normalize('NFKC').toLocaleLowerCase().trim()
      const kinds = Array.isArray(query.kinds) ? query.kinds : []
      const sourceApps = Array.isArray(query.sourceApps) ? query.sourceApps : []
      const filtered = (legacyHistory ?? []).filter((item) => {
        const visibleText = `${item.title ?? ''}\n${item.content ?? ''}\n${item.sourceApp ?? ''}`.normalize('NFKC').toLocaleLowerCase()
        return (!normalizedText || visibleText.includes(normalizedText))
          && (kinds.length === 0 || kinds.includes(item.kind))
          && (sourceApps.length === 0 || sourceApps.includes(item.sourceApp))
          && (query.pinned === undefined || item.pinned === query.pinned)
          && (query.permanent === undefined || item.permanent === query.permanent)
      })
      const summaries = filtered.map((item) => {
        const { imageUrl: _imageUrl, html: _html, rtfBase64: _rtf, ocrText: _ocr, ...summary } = item
        return { ...summary, searchTerms: [], payloadLoaded: false }
      })
      return { items: summaries, totalCount: summaries.length }
    })
    historyMocks.loadNativeClipPayload.mockReset().mockImplementation(async (id) => {
      const item = legacyHistory?.find((candidate) => candidate.id === id)
      return item ? { status: 'loaded', item: { ...item } } : { status: 'missing' }
    })
    historyMocks.applyNativeHistoryMutation.mockReset().mockImplementation(async (mutation: {
      deleteIds: string[]
      upserts: Array<Record<string, unknown> & { id: string }>
    }) => {
      if (legacyHistory !== null) {
        const deleted = new Set(mutation.deleteIds)
        const upsertById = new Map(mutation.upserts.map((item) => [item.id, item]))
        legacyHistory = legacyHistory
          .filter((item) => !deleted.has(String(item.id)) && !upsertById.has(String(item.id)))
        legacyHistory.unshift(...mutation.upserts.map((item) => ({ ...item })))
      }
      return { prunedIds: [] }
    })
    historyMocks.applyNativeHistoryBatch.mockReset().mockResolvedValue({
      matchedCount: 1,
      changedCount: 1,
      deletedCount: 0,
      prunedIds: [],
    })
    historyMocks.listNativeHistoryCollections.mockReset().mockResolvedValue([])
    historyMocks.createNativeHistoryCollection.mockReset().mockResolvedValue(null)
    historyMocks.renameNativeHistoryCollection.mockReset().mockResolvedValue(null)
    historyMocks.deleteNativeHistoryCollection.mockReset().mockResolvedValue(null)
    historyMocks.saveNativeHistorySnippet.mockReset().mockResolvedValue(null)
    historyMocks.compactNativeHistoryDatabase.mockReset().mockResolvedValue({ ...defaultStorageStats })
    historyMocks.commitNativeHistoryRestore.mockReset().mockResolvedValue(null)
    historyMocks.createNativeHistoryBackup.mockReset().mockResolvedValue({ status: 'cancelled' })
    historyMocks.discardNativeHistoryRestore.mockReset().mockResolvedValue({ status: 'discarded' })
    historyMocks.getNativeHistoryHealth.mockReset().mockResolvedValue({ status: 'healthy' })
    historyMocks.getNativeStorageStats.mockReset().mockResolvedValue({ ...defaultStorageStats })
    historyMocks.loadNativeClipThumbnail.mockReset().mockResolvedValue(null)
    historyMocks.openNativeHistoryDataDirectory.mockReset().mockResolvedValue(true)
    historyMocks.prepareNativeHistoryRestore.mockReset().mockResolvedValue({ status: 'cancelled' })
    ocrMocks.markNativeClipOcrFailed.mockReset().mockResolvedValue({
      status: 'applied', ocrStatus: 'failed',
    })
    ocrMocks.invalidateNativeClipboardOcr.mockReset().mockResolvedValue(true)
    ocrMocks.listNativePendingOcrImages.mockReset().mockResolvedValue({ items: [] })
    ocrMocks.recognizeNativeClipImage.mockReset().mockResolvedValue({ status: 'stale' })
    ocrMocks.setNativeClipboardOcrEnabled.mockReset().mockResolvedValue(true)
    metricsMocks.acknowledgeQuickPanelFirstFrame.mockReset().mockResolvedValue(true)
    legacyHistory = null
    clipboardMocks.pasteFiles.mockReset().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false })
    clipboardMocks.pasteFormats.mockReset().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false })
    clipboardMocks.pasteImage.mockReset().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false })
    clipboardMocks.pasteText.mockReset().mockResolvedValue({ copied: true, pasted: false, requiresElevation: false })
    systemMocks.openExternalLink.mockReset().mockResolvedValue(true)
    systemMocks.openFilePath.mockReset().mockResolvedValue(true)
    systemMocks.revealFilePath.mockReset().mockResolvedValue(true)
    systemMocks.saveClipboardImage.mockReset().mockResolvedValue('saved')
    updaterMocks.checkForUpdate.mockReset().mockResolvedValue(null)
    updaterMocks.connectUpdateCheckRequested.mockReset().mockResolvedValue(() => undefined)
    updaterMocks.downloadUpdate.mockReset().mockResolvedValue(null)
    updaterMocks.getCurrentVersion.mockReset().mockResolvedValue('0.1.0')
    updaterMocks.installDownloadedUpdate.mockReset().mockResolvedValue(null)
  })

  it('actively presents first-run onboarding and exposes native drag regions above every overlay', async () => {
    localStorage.clear()
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    expect(windowMocks.setOnboardingWindowActive).toHaveBeenCalledWith(true)
    const titlebar = wrapper.get('.panel-chrome')
    const onboardingTitlebar = wrapper.get('.onboarding-header')
    expect(titlebar.attributes('data-tauri-drag-region')).toBe('deep')
    expect(onboardingTitlebar.attributes('data-tauri-drag-region')).toBe('deep')
    expect(titlebar.get('[data-testid="window-minimize"]').attributes('data-tauri-drag-region')).toBeUndefined()

    await onboardingTitlebar.get('.skip-button').trigger('click')
    expect(windowMocks.setOnboardingWindowActive).toHaveBeenLastCalledWith(false)
  })

  it('does not activate onboarding after onboarding is complete', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({ onboardingCompleted: true }))
    mount(App)
    await flushPromises()

    expect(windowMocks.setOnboardingWindowActive).not.toHaveBeenCalled()
  })

  it('optionally inserts one onboarding record without replacing history or touching the system clipboard', async () => {
    localStorage.clear()
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'existing-user-record',
      kind: 'text',
      title: '用户原有记录',
      content: '必须保留',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-20T08:00:00.000Z',
      pinned: false,
      searchTerms: [],
      formats: ['text'],
    }])
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="onboarding-next"]').trigger('click')
    await wrapper.get('[data-testid="onboarding-next"]').trigger('click')
    historyMocks.applyNativeHistoryMutation.mockClear()
    vi.mocked(clipboardMocks.copyImage).mockClear()
    vi.mocked(clipboardMocks.copyText).mockClear()
    clipboardMocks.pasteFiles.mockClear()
    clipboardMocks.pasteFormats.mockClear()
    clipboardMocks.pasteImage.mockClear()
    clipboardMocks.pasteText.mockClear()

    await wrapper.get('[data-testid="onboarding-add-sample"]').trigger('click')
    await flushPromises()

    const sampleMutation = historyMocks.applyNativeHistoryMutation.mock.calls
      .map(([mutation]) => mutation)
      .find((mutation) => mutation.upserts?.some((item: { id: string }) => item.id === 'quickpaste-onboarding-sample-v1'))
    expect(sampleMutation).toMatchObject({ deleteIds: [] })
    expect(sampleMutation.upserts[0]).toMatchObject({
      id: 'quickpaste-onboarding-sample-v1',
      kind: 'text',
      sourceApp: 'QuickPaste',
      formats: ['text'],
    })
    expect(sampleMutation.upserts[0].content).toContain('第一次快捷粘贴')
    expect(wrapper.text()).toContain('用户原有记录')
    expect(wrapper.find('[data-testid="onboarding-dialog"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="onboarding-practice"]').text()).toContain('Ctrl + Shift + V')
    expect(clipboardMocks.copyImage).not.toHaveBeenCalled()
    expect(clipboardMocks.copyText).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteFiles).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteImage).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('lets first-run users skip the sample without writing history', async () => {
    localStorage.clear()
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="onboarding-next"]').trigger('click')
    await wrapper.get('[data-testid="onboarding-next"]').trigger('click')
    historyMocks.applyNativeHistoryMutation.mockClear()

    await wrapper.get('[data-testid="onboarding-skip-sample"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="onboarding-dialog"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="onboarding-practice"]').exists()).toBe(false)
    expect(historyMocks.applyNativeHistoryMutation).not.toHaveBeenCalled()
  })

  it('defaults Windows-local OCR on, preserves explicit false, and keeps the control manager-only', async () => {
    historyMocks.loadNativeHistory.mockResolvedValueOnce([pendingOcrImage()])
    ocrMocks.listNativePendingOcrImages.mockResolvedValueOnce({
      items: [{ id: 'ocr-image', imageHash: 'a'.repeat(64) }],
    })
    const enabled = mount(App)
    await flushPromises()

    expect(ocrMocks.setNativeClipboardOcrEnabled).toHaveBeenCalledWith(true)
    expect(ocrMocks.recognizeNativeClipImage).toHaveBeenCalledWith('ocr-image', 'a'.repeat(64))
    expect(enabled.find('[data-testid="ocr-enabled-toggle"]').exists()).toBe(false)
    await enabled.get('[aria-label="打开设置"]').trigger('click')
    expect((enabled.get('[data-testid="ocr-enabled-toggle"]').element as HTMLInputElement).checked).toBe(true)
    expect(enabled.get('#ocr-setting-description').text()).toContain('不上传')
    enabled.unmount()

    vi.clearAllMocks()
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      settingsVersion: 5,
      onboardingCompleted: true,
      ocrEnabled: false,
    }))
    historyMocks.loadNativeHistory.mockResolvedValue([pendingOcrImage('disabled-image', 'b'.repeat(64))])
    historyMocks.queryNativeHistory.mockResolvedValue({
      items: [{
        ...pendingOcrImage('disabled-image', 'b'.repeat(64)),
        imageUrl: undefined,
        searchTerms: [],
        payloadLoaded: false,
      }],
      totalCount: 1,
    })
    desktopMocks.connectNativeClipboard.mockResolvedValue(() => undefined)
    desktopMocks.connectCaptureAvailability.mockResolvedValue(() => undefined)
    desktopMocks.connectPasteTarget.mockResolvedValue(() => undefined)
    desktopMocks.connectQuitRequested.mockResolvedValue(() => undefined)
    desktopMocks.connectQuickPanelSession.mockResolvedValue(() => undefined)
    desktopMocks.getNativeCaptureAvailability.mockResolvedValue({ available: true, initialized: true })
    settingsMocks.getLaunchAtStartup.mockResolvedValue(false)
    historyMocks.listNativeHistoryCollections.mockResolvedValue([])
    updaterMocks.connectUpdateCheckRequested.mockResolvedValue(() => undefined)
    updaterMocks.getCurrentVersion.mockResolvedValue('0.2.0')

    const disabled = mount(App)
    await flushPromises()
    expect(ocrMocks.setNativeClipboardOcrEnabled).toHaveBeenCalledWith(false)
    expect(ocrMocks.recognizeNativeClipImage).not.toHaveBeenCalled()
    await disabled.get('[aria-label="打开设置"]').trigger('click')
    expect((disabled.get('[data-testid="ocr-enabled-toggle"]').element as HTMLInputElement).checked).toBe(false)
    disabled.unmount()
  })

  it('keeps an explicit OCR opt-out when startup native synchronization fails', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      settingsVersion: 5,
      onboardingCompleted: true,
      ocrEnabled: false,
    }))
    historyMocks.loadNativeHistory.mockResolvedValueOnce([
      pendingOcrImage('disabled-startup-image', 'c'.repeat(64)),
    ])
    ocrMocks.setNativeClipboardOcrEnabled.mockResolvedValueOnce(false)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')

    expect(ocrMocks.setNativeClipboardOcrEnabled).toHaveBeenCalledWith(false)
    expect((wrapper.get('[data-testid="ocr-enabled-toggle"]').element as HTMLInputElement).checked)
      .toBe(false)
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}').ocrEnabled).toBe(false)
    expect(ocrMocks.listNativePendingOcrImages).not.toHaveBeenCalled()
    expect(ocrMocks.recognizeNativeClipImage).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('rolls the OCR setting back when the native gate cannot be synchronized', async () => {
    ocrMocks.setNativeClipboardOcrEnabled
      .mockReset()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const toggle = wrapper.get('[data-testid="ocr-enabled-toggle"]')
    await toggle.setValue(false)
    await flushPromises()

    expect(ocrMocks.setNativeClipboardOcrEnabled.mock.calls).toEqual([[true], [false]])
    expect((toggle.element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.text()).toContain('设置未能应用')
    wrapper.unmount()
  })

  it('persists a captured image before scheduling OCR and never sends image bytes through OCR IPC', async () => {
    const order: string[] = []
    let capture: ((payload: {
      kind: 'image'
      content: string
      capturedAt: string
      sourceApp?: string
      width: number
      height: number
      formats: ['image']
      imageHash: string
    }) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })
    historyMocks.applyNativeHistoryMutation.mockImplementation(async () => {
      order.push('persist')
      return { prunedIds: [] }
    })
    ocrMocks.recognizeNativeClipImage.mockImplementation(async () => {
      order.push('recognize')
      return { status: 'stale' }
    })

    const wrapper = mount(App)
    await flushPromises()
    order.length = 0
    historyMocks.applyNativeHistoryMutation.mockClear()
    capture?.({
      kind: 'image',
      content: 'data:image/png;base64,iVBORw0KGgo=',
      capturedAt: '2026-07-19T10:01:00.000Z',
      sourceApp: 'SnippingTool',
      width: 16,
      height: 16,
      formats: ['image'],
      imageHash: 'c'.repeat(64),
    })
    await flushPromises()

    expect(order.slice(0, 2)).toEqual(['persist', 'recognize'])
    expect(ocrMocks.recognizeNativeClipImage).toHaveBeenCalledWith(
      expect.stringMatching(/^captured-/),
      'c'.repeat(64),
    )
    expect(ocrMocks.recognizeNativeClipImage.mock.calls[0]).toHaveLength(2)
    wrapper.unmount()
  })

  it('restores native image thumbnails without hydrating full clipboard payloads', async () => {
    const thumbnail = 'data:image/png;base64,dGh1bWJuYWls'
    legacyHistory = [pendingOcrImage('thumbnail-image', 'd'.repeat(64))]
    historyMocks.loadNativeClipThumbnail.mockResolvedValueOnce(thumbnail)

    const wrapper = mount(App)
    await flushPromises()

    expect(historyMocks.loadNativeClipThumbnail).toHaveBeenCalledWith('thumbnail-image')
    expect(wrapper.get('[data-clip-id="thumbnail-image"] .kind-icon img').attributes('src')).toBe(thumbnail)
    expect(historyMocks.loadNativeClipPayload).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('hydrates the original native image for the delayed hover preview', async () => {
    vi.useFakeTimers()
    const thumbnail = 'data:image/png;base64,dGh1bWJuYWls'
    const original = 'data:image/png;base64,b3JpZ2luYWw='
    legacyHistory = [{ ...pendingOcrImage('hover-image', 'e'.repeat(64)), content: original, imageUrl: original }]
    historyMocks.loadNativeClipThumbnail.mockResolvedValue(thumbnail)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-clip-id="hover-image"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()

    expect(historyMocks.loadNativeClipPayload).toHaveBeenCalledWith('hover-image')
    expect(wrapper.get('[data-testid="clip-hover-preview-image"] img').attributes('src')).toBe(original)
    wrapper.unmount()
  })

  it('requires confirmation for permanent snippet deletion from both the button and Delete key', async () => {
    const snippet = {
      id: 'snippet-delete',
      kind: 'code',
      title: '常用脚本',
      content: 'Write-Output ok',
      sourceApp: 'QuickPaste',
      copiedAt: '2026-07-19T08:00:00.000Z',
      updatedAt: '2026-07-19T08:00:00.000Z',
      pinned: false,
      permanent: true,
      searchTerms: [],
      formats: ['text'],
    }
    historyMocks.loadNativeHistory.mockResolvedValueOnce([snippet])
    historyMocks.applyNativeHistoryBatch.mockImplementation(async (target, action) => {
      expect(target).toEqual({ mode: 'ids', ids: ['snippet-delete'] })
      expect(action).toEqual({ type: 'delete' })
      legacyHistory = []
      return { matchedCount: 1, changedCount: 1, deletedCount: 1, prunedIds: [] }
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="manager-delete-snippet-delete"]').trigger('click')
    expect(historyMocks.applyNativeHistoryBatch).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="manager-permanent-delete-confirmation"]').text())
      .toContain('常用脚本')
    expect(document.activeElement).toBe(
      wrapper.get('[data-testid="manager-cancel-delete-permanent"]').element,
    )
    await wrapper.get('[data-testid="manager-cancel-delete-permanent"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-manager-clip-id="snippet-delete"]').exists()).toBe(true)

    const row = wrapper.get('[data-manager-clip-id="snippet-delete"]')
    ;(row.element as HTMLElement).focus()
    await row.trigger('keydown', { key: 'Delete' })
    expect(historyMocks.applyNativeHistoryBatch).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="manager-permanent-delete-confirmation"]').exists()).toBe(true)

    await wrapper.get('[data-testid="manager-confirm-delete-permanent"]').trigger('click')
    await flushPromises()
    expect(historyMocks.applyNativeHistoryBatch).toHaveBeenCalledOnce()
    expect(wrapper.find('[data-manager-clip-id="snippet-delete"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('applies only OCR metadata and uses native match sources for OCR versus index badges', async () => {
    vi.useFakeTimers()
    const image = pendingOcrImage()
    historyMocks.loadNativeHistory.mockResolvedValueOnce([image])
    ocrMocks.listNativePendingOcrImages.mockResolvedValueOnce({
      items: [{ id: image.id, imageHash: image.imageHash }],
    })
    ocrMocks.recognizeNativeClipImage.mockImplementationOnce(async () => {
      if (legacyHistory?.[0]) {
        legacyHistory[0] = {
          ...legacyHistory[0],
          ocrStatus: 'completed',
          ocrText: 'secret invoice number',
        }
      }
      return { status: 'applied', ocrStatus: 'completed', ocrText: 'secret invoice number' }
    })

    const wrapper = mount(App)
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation).not.toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ imageHash: 'a'.repeat(64) })],
    }))

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="manager-ocr-status-ocr-image"]').text()).toContain('已完成')
    expect(wrapper.get('[data-testid="manager-search-input"]').attributes('placeholder')).toContain('OCR 文字')

    const { imageUrl: _imageUrl, ocrText: _ocrText, ...summary } = {
      ...image,
      ocrStatus: 'completed',
      ocrText: 'secret invoice number',
    }
    historyMocks.queryNativeHistory.mockResolvedValue({
      items: [{ ...summary, searchTerms: [], payloadLoaded: false, matchSource: 'ocr' }],
      totalCount: 1,
    })
    await wrapper.get('[data-testid="manager-search-input"]').setValue('secret')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    expect(wrapper.get('.ocr-match').text()).toContain('OCR 命中')
    expect(wrapper.find('.phonetic-match').exists()).toBe(false)

    historyMocks.queryNativeHistory.mockResolvedValue({
      items: [{ ...summary, searchTerms: [], payloadLoaded: false, matchSource: 'index' }],
      totalCount: 1,
    })
    await wrapper.get('[data-testid="manager-search-input"]').setValue('tupian')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    expect(wrapper.find('.ocr-match').exists()).toBe(false)
    expect(wrapper.get('.phonetic-match').text()).toContain('索引命中')

    historyMocks.queryNativeHistory.mockResolvedValue({
      items: [{ ...summary, searchTerms: [], payloadLoaded: false, matchSource: 'ocr' }],
      totalCount: 1,
    })
    await wrapper.get('[data-testid="library-view"] .back-button').trigger('click')
    expect(wrapper.get('[data-testid="search-input"]').attributes('placeholder')).toContain('OCR 文字')
    await wrapper.get('[data-testid="search-input"]').setValue('secret')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    expect(wrapper.get('.ocr-match').text()).toContain('OCR 命中')
    expect(wrapper.find('.phonetic-match').exists()).toBe(false)
    wrapper.unmount()
  })

  it('discards an OCR result after settings disable and leaves the stored pending record intact', async () => {
    let finishRecognition: ((value: {
      status: 'applied'
      ocrStatus: 'completed'
      ocrText: string
    }) => void) | undefined
    historyMocks.loadNativeHistory.mockResolvedValueOnce([pendingOcrImage()])
    ocrMocks.listNativePendingOcrImages.mockResolvedValueOnce({
      items: [{ id: 'ocr-image', imageHash: 'a'.repeat(64) }],
    })
    ocrMocks.recognizeNativeClipImage.mockImplementationOnce(() => new Promise((resolve) => {
      finishRecognition = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    expect(ocrMocks.recognizeNativeClipImage).toHaveBeenCalledOnce()

    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    await wrapper.get('[data-testid="ocr-enabled-toggle"]').setValue(false)
    await flushPromises()
    expect(ocrMocks.setNativeClipboardOcrEnabled).toHaveBeenLastCalledWith(false)
    finishRecognition?.({ status: 'applied', ocrStatus: 'completed', ocrText: 'must not revive' })
    await flushPromises()
    await wrapper.get('[data-testid="library-section-all"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="manager-ocr-status-ocr-image"]').text()).toContain('待处理')
    expect(historyMocks.applyNativeHistoryMutation).not.toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ ocrText: 'must not revive' })],
    }))
    wrapper.unmount()
  })

  it('checks updates on the first launch of each local day and skips same-day relaunches', async () => {
    vi.useFakeTimers()
    const firstLaunchAt = new Date(2026, 6, 23, 0, 1)
    vi.setSystemTime(firstLaunchAt)
    localStorage.setItem(
      'quickpaste-update-check-v1',
      String(new Date(2026, 6, 22, 23, 59).getTime()),
    )

    const firstLaunch = mount(App)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(15_000)
    await flushPromises()

    expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
    const recordedAt = Number(localStorage.getItem('quickpaste-update-check-v1'))
    expect(recordedAt).toBeGreaterThanOrEqual(firstLaunchAt.getTime())
    expect(localStorage.getItem('quickpaste-update-check-local-date-v1')).toBe('2026-07-23')
    firstLaunch.unmount()

    const sameDayRelaunch = mount(App)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(15_000)
    await flushPromises()

    expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
    sameDayRelaunch.unmount()
  })

  it('counts a manual update attempt as the same-day automatic check', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 23, 10, 0))

    const manualLaunch = mount(App)
    await flushPromises()
    await manualLaunch.get('[aria-label="打开设置"]').trigger('click')
    await manualLaunch.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()

    expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
    manualLaunch.unmount()

    const sameDayRelaunch = mount(App)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(15_000)
    await flushPromises()

    expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
    sameDayRelaunch.unmount()
  })

  it('falls open when the local-date cache cannot be refreshed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 23, 10, 0))
    localStorage.setItem(
      'quickpaste-update-check-v1',
      String(new Date(2026, 6, 22, 10, 0).getTime()),
    )
    localStorage.setItem('quickpaste-update-check-local-date-v1', '2026-07-22')
    const nativeSetItem = localStorage.setItem.bind(localStorage)
    let rejectDateWrites = true
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(function (
      key: string,
      value: string,
    ) {
      if (key === 'quickpaste-update-check-local-date-v1' && rejectDateWrites) {
        throw new Error('simulated localStorage failure')
      }
      return nativeSetItem(key, value)
    })

    try {
      const firstLaunch = mount(App)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(15_000)
      await flushPromises()

      expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
      rejectDateWrites = false
      expect(localStorage.getItem('quickpaste-update-check-local-date-v1')).toBeNull()
      firstLaunch.unmount()

      const sameDayRelaunch = mount(App)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(15_000)
      await flushPromises()

      expect(updaterMocks.checkForUpdate).toHaveBeenCalledTimes(2)
      sameDayRelaunch.unmount()
    } finally {
      setItem.mockRestore()
    }
  })

  it('shows a compact update status and installs only after a user check', async () => {
    updaterMocks.checkForUpdate.mockResolvedValueOnce({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      prerelease: true,
      releaseName: 'QuickPaste 0.2.0',
      releaseNotes: '交互优化',
      releaseUrl: 'https://github.com/zkwi/QuickPaste/releases/tag/v0.2.0',
      publishedAt: '2026-07-19T08:00:00Z',
      assetName: 'QuickPaste_0.2.0_x64-setup.exe',
      assetSize: 12_582_912,
      automaticInstallAvailable: true,
    })
    updaterMocks.downloadUpdate.mockImplementationOnce(async (_version, onProgress) => {
      onProgress({ phase: 'downloading', downloadedBytes: 6_291_456, totalBytes: 12_582_912, percent: 50 })
      return { token: 'prepared-token', version: '0.2.0', assetName: 'QuickPaste_0.2.0_x64-setup.exe' }
    })
    updaterMocks.installDownloadedUpdate.mockResolvedValueOnce({
      version: '0.2.0',
      assetName: 'QuickPaste_0.2.0_x64-setup.exe',
    })

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')

    expect(wrapper.get('[data-testid="current-version"]').text()).toContain('0.1.0')
    await wrapper.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="update-status"]').text()).toContain('0.2.0')
    expect(wrapper.get('.update-card').text()).not.toContain('未进行代码签名')
    expect(wrapper.get('[data-testid="install-update"]').text()).toBe('下载安装')
    expect(wrapper.get('[data-testid="update-notice"]').text()).toContain('0.2.0')

    await wrapper.get('[data-testid="update-notice-install"]').trigger('click')
    await flushPromises()
    expect(updaterMocks.downloadUpdate).toHaveBeenCalledWith('0.2.0', expect.any(Function))
    expect(updaterMocks.installDownloadedUpdate).toHaveBeenCalledWith('prepared-token')
  })

  it('explains a timed-out check, opens the official releases page, and retries once', async () => {
    updaterMocks.checkForUpdate.mockRejectedValueOnce(new Error('request timed out after 30s'))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    await wrapper.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="update-status"]').text()).toContain('检查更新超时')
    expect(wrapper.get('[data-testid="update-retry"]').text()).toBe('重试')
    expect(wrapper.get('[data-testid="update-open-releases"]').text()).toBe('打开发布页')

    await wrapper.get('[data-testid="update-open-releases"]').trigger('click')
    await flushPromises()
    expect(systemMocks.openExternalLink).toHaveBeenCalledWith('https://github.com/zkwi/QuickPaste/releases')

    let finishRetry: ((value: null) => void) | undefined
    updaterMocks.checkForUpdate.mockImplementationOnce(() => new Promise<null>((resolve) => {
      finishRetry = resolve
    }))
    const retry = wrapper.get('[data-testid="update-retry"]')
    await Promise.all([retry.trigger('click'), retry.trigger('click')])
    expect(updaterMocks.checkForUpdate).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="update-retry"]').exists()).toBe(false)
    finishRetry?.(null)
    await flushPromises()
    expect(wrapper.find('[data-testid="update-retry"]').exists()).toBe(false)
  })

  it('uses localized generic check recovery copy without exposing the raw error', async () => {
    updaterMocks.checkForUpdate.mockRejectedValueOnce(new Error('invalid release signature: internal detail'))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    await wrapper.get('[data-testid="locale-select"]').setValue('en-US')
    await wrapper.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="update-status"]').text()).toContain('Could not check for updates')
    expect(wrapper.get('[data-testid="update-status"]').text()).not.toContain('internal detail')
    expect(wrapper.get('[data-testid="update-retry"]').text()).toBe('Retry')
    expect(wrapper.get('[data-testid="update-open-releases"]').text()).toBe('Open releases')
  })

  it('keeps manual check recovery visible when the pending automatic check timer elapses', async () => {
    vi.useFakeTimers()
    updaterMocks.checkForUpdate.mockRejectedValueOnce(new Error('network is unreachable'))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    await wrapper.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()

    expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-testid="update-retry"]').text()).toBe('重试')

    await vi.advanceTimersByTimeAsync(15_000)
    await flushPromises()

    expect(updaterMocks.checkForUpdate).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-testid="update-retry"]').text()).toBe('重试')
    expect(wrapper.get('[data-testid="update-open-releases"]').text()).toBe('打开发布页')
  })

  it('recovers from an unreachable download without duplicate retries and allows dismissing the notice', async () => {
    updaterMocks.checkForUpdate.mockResolvedValueOnce({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      prerelease: false,
      releaseName: 'QuickPaste 0.2.0',
      releaseNotes: 'Recovery UX',
      releaseUrl: 'https://github.com/zkwi/QuickPaste/releases/tag/v0.2.0',
      publishedAt: '2026-07-19T08:00:00Z',
      assetName: 'QuickPaste_0.2.0_x64-setup.exe',
      assetSize: 12_582_912,
      automaticInstallAvailable: true,
    })
    updaterMocks.downloadUpdate.mockRejectedValueOnce(new Error('network is unreachable'))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    await wrapper.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="install-update"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="update-status"]').text()).toContain('无法连接 GitHub 下载安装包')
    expect(wrapper.get('[data-testid="update-notice"]').text()).toContain('重试')
    await wrapper.get('[data-testid="update-notice-dismiss"]').trigger('click')
    expect(wrapper.find('[data-testid="update-notice"]').exists()).toBe(false)

    let finishDownload: ((value: null) => void) | undefined
    updaterMocks.downloadUpdate.mockImplementationOnce(() => new Promise<null>((resolve) => {
      finishDownload = resolve
    }))
    const retry = wrapper.get('[data-testid="update-retry"]')
    await Promise.all([retry.trigger('click'), retry.trigger('click')])
    expect(updaterMocks.downloadUpdate).toHaveBeenCalledTimes(2)
    finishDownload?.(null)
    await flushPromises()
  })

  it('downloads first and refuses to launch the installer when the latest history cannot be saved', async () => {
    vi.useFakeTimers()
    updaterMocks.checkForUpdate.mockResolvedValueOnce({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      prerelease: true,
      releaseName: 'QuickPaste 0.2.0',
      releaseNotes: '交互优化',
      releaseUrl: 'https://github.com/zkwi/QuickPaste/releases/tag/v0.2.0',
      publishedAt: '2026-07-19T08:00:00Z',
      assetName: 'QuickPaste_0.2.0_x64-setup.exe',
      assetSize: 12_582_912,
      automaticInstallAvailable: true,
    })
    updaterMocks.downloadUpdate.mockResolvedValueOnce({
      token: 'prepared-token',
      version: '0.2.0',
      assetName: 'QuickPaste_0.2.0_x64-setup.exe',
    })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'clip-before-update',
      kind: 'text',
      title: '更新前待保存',
      content: '更新前待保存',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-19T08:00:00Z',
      pinned: false,
      searchTerms: [],
    }])

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-clip-before-update"]').trigger('click')
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="check-update"]').trigger('click')
    await flushPromises()

    historyMocks.applyNativeHistoryMutation.mockClear()
    historyMocks.applyNativeHistoryMutation.mockResolvedValue(null)
    await wrapper.get('[data-testid="install-update"]').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(500)
    await flushPromises()

    expect(updaterMocks.downloadUpdate).toHaveBeenCalledOnce()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalled()
    expect(updaterMocks.installDownloadedUpdate).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="update-status"]').text()).toContain('历史仍未保存')
  })

  it.each([
    ['launch-at-startup-toggle', settingsMocks.setLaunchAtStartup],
    ['capture-protection-toggle', settingsMocks.setScreenCaptureProtection],
    ['elevated-paste-toggle', settingsMocks.setElevatedPasteEnabled],
  ])('rolls back %s when Windows rejects the native change', async (testId, nativeSetter) => {
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const toggle = wrapper.get(`[data-testid="${testId}"]`)
    const initialValue = (toggle.element as HTMLInputElement).checked
    nativeSetter.mockClear()
    nativeSetter.mockResolvedValueOnce(false)

    await toggle.setValue(!initialValue)
    await flushPromises()

    expect((toggle.element as HTMLInputElement).checked).toBe(initialValue)
    expect(wrapper.get('[role="alert"]').text()).toContain('设置未能应用')
  })

  it('reports an initialization sync failure instead of silently showing success', async () => {
    settingsMocks.setScreenCaptureProtection.mockResolvedValueOnce(false)

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('设置未能应用')
  })

  it('keeps the window available to screenshots by default', async () => {
    mount(App)
    await flushPromises()

    expect(settingsMocks.setScreenCaptureProtection).toHaveBeenCalledWith(false)
  })

  it('restores capture protection only after the user has opted in on the current settings version', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      settingsVersion: 2,
      onboardingCompleted: true,
      hideDuringSharing: true,
    }))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')

    expect(settingsMocks.setScreenCaptureProtection).toHaveBeenCalledWith(true)
    expect((wrapper.get('[data-testid="capture-protection-toggle"]').element as HTMLInputElement).checked).toBe(true)
  })

  it('keeps native settings read-only until Windows initialization finishes', async () => {
    let finishInitialization: ((enabled: boolean) => void) | undefined
    settingsMocks.getLaunchAtStartup.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      finishInitialization = resolve
    }))
    const wrapper = mount(App)

    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    expect(wrapper.get('.settings-content').attributes('aria-busy')).toBe('true')
    expect(wrapper.get('[data-testid="launch-at-startup-toggle"]').attributes()).toHaveProperty('disabled')

    finishInitialization?.(false)
    await flushPromises()

    expect(wrapper.get('.settings-content').attributes('aria-busy')).toBe('false')
    expect(wrapper.get('[data-testid="launch-at-startup-toggle"]').attributes()).not.toHaveProperty('disabled')
  })

  it('keeps shortcut recording disabled until initial native registration settles', async () => {
    let finishShortcutRegistration: ((applied: boolean) => void) | undefined
    settingsMocks.setGlobalShortcut.mockImplementationOnce(() => new Promise((resolve) => {
      finishShortcutRegistration = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const recorder = wrapper.get('[data-testid="shortcut-recorder"]')

    expect(recorder.attributes('disabled')).toBeDefined()

    finishShortcutRegistration?.(true)
    await flushPromises()
    expect(recorder.attributes('disabled')).toBeUndefined()
  })

  it('restores the persisted quick-panel pin state in the native window layer', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      quickPanelPinned: true,
    }))

    const wrapper = mount(App)
    await flushPromises()

    expect(windowMocks.setQuickPanelPinned).toHaveBeenCalledWith(true)
    expect(wrapper.get('[data-testid="pin-quick-panel"]').attributes('aria-pressed')).toBe('true')
  })

  it('serializes rapid quick-panel pin changes', async () => {
    const wrapper = mount(App)
    await flushPromises()
    windowMocks.setQuickPanelPinned.mockClear()
    let finishPinChange: ((applied: boolean) => void) | undefined
    windowMocks.setQuickPanelPinned.mockImplementationOnce(() => new Promise((resolve) => {
      finishPinChange = resolve
    }))
    const pin = wrapper.get('[data-testid="pin-quick-panel"]')

    await pin.trigger('click')
    await pin.trigger('click')

    expect(windowMocks.setQuickPanelPinned).toHaveBeenCalledTimes(1)
    expect(pin.attributes('disabled')).toBeDefined()

    finishPinChange?.(true)
    await flushPromises()
    expect(pin.attributes('disabled')).toBeUndefined()
  })

  it('keeps the current view when Windows rejects a window-mode transition', async () => {
    const wrapper = mount(App)
    await flushPromises()
    windowMocks.setWindowMode.mockResolvedValueOnce(false)

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="search-input"]').exists()).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toContain('窗口布局')
  })

  it('keeps recording paused and preserves exclusions when native startup synchronization fails', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      capturePaused: true,
      hideDuringSharing: false,
      elevatedPasteEnabled: false,
      excludedApps: ['KeePassXC'],
    }))
    desktopMocks.setNativeCapturePaused.mockResolvedValue(false)
    settingsMocks.setScreenCaptureProtection.mockResolvedValue(false)
    settingsMocks.setElevatedPasteEnabled.mockResolvedValue(false)
    settingsMocks.setCaptureExclusions.mockResolvedValue(false)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')

    expect((wrapper.get('[data-testid="capture-protection-toggle"]').element as HTMLInputElement).checked).toBe(false)
    expect((wrapper.get('[data-testid="elevated-paste-toggle"]').element as HTMLInputElement).checked).toBe(true)
    await wrapper.get('[data-testid="open-sensitive-apps"]').trigger('click')
    expect(wrapper.findAll('.sensitive-app-row')).toHaveLength(1)
    expect(desktopMocks.setNativeCapturePaused).toHaveBeenCalledWith(true)
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}')).toMatchObject({
      capturePaused: true,
      hideDuringSharing: false,
      elevatedPasteEnabled: true,
      excludedApps: ['KeePassXC'],
    })
  })

  it('uses an empty native database as truth without rewriting unchanged history', async () => {
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'stale-local-item',
      kind: 'text',
      title: '不应恢复',
      content: 'stale',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-18T09:00:00.000Z',
      pinned: false,
      searchTerms: [],
    }]))

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.text()).not.toContain('不应恢复')
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith({
      upserts: [],
      deleteIds: [],
      policy: { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 30 },
    })
    expect(wrapper.get('[data-testid="empty-history"]').text()).toContain('复制任意内容')
    expect(wrapper.find('[data-testid="no-results"]').exists()).toBe(false)
  })

  it('keeps a successful native history load with Rust empty file lists read-only', async () => {
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'rust-text-record',
      kind: 'text',
      title: '原生文本',
      content: '来自 SQLite 的文本',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-19T03:00:00.000Z',
      pinned: false,
      searchTerms: [],
      formats: ['text'],
      omittedFormats: ['html', 'rtf'],
      files: [],
      payloadLoaded: true,
      permanent: false,
      updatedAt: '2026-07-19T03:00:00.000Z',
    }])

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.find('[data-testid="history-error"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('原生文本')
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('writes only the local startup normalization delta after a successful native load', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      retentionDays: '7',
    }))
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'expired', kind: 'text', title: '过期记录', content: 'expired', sourceApp: 'Notepad',
      copiedAt: '2020-01-01T00:00:00.000Z', pinned: false, searchTerms: [],
    }, {
      id: 'permanent-expired', kind: 'text', title: '永久记录', content: 'permanent', sourceApp: 'Notepad',
      copiedAt: '2020-01-01T00:00:00.000Z', pinned: false, permanent: true, searchTerms: [],
    }, {
      id: 'current', kind: 'text', title: '当前记录', content: 'current', sourceApp: 'Notepad',
      copiedAt: new Date().toISOString(), pinned: false, searchTerms: [],
    }])

    const wrapper = mount(App)
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith({
      upserts: [],
      deleteIds: ['expired'],
      policy: expect.objectContaining({ maxRecords: Number.MAX_SAFE_INTEGER, retentionDays: 7 }),
    })
    wrapper.unmount()
  })

  it('shows loading separately from an empty clipboard history', async () => {
    historyMocks.loadNativeHistory.mockImplementationOnce(() => new Promise(() => undefined))

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.get('[data-testid="history-loading"]').text()).toContain('正在读取')
    expect(wrapper.find('[data-testid="no-results"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('buffers clipboard captures that arrive while native history is still loading', async () => {
    let capture: ((payload: {
      kind: 'text'
      content: string
      capturedAt: string
      sourceApp?: string
    }) => void) | undefined
    let finishHistoryLoad: ((items: Array<Record<string, unknown>>) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })
    historyMocks.loadNativeHistory.mockImplementationOnce(() => new Promise((resolve) => {
      finishHistoryLoad = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    expect(capture).toBeTypeOf('function')

    capture?.({
      kind: 'text',
      content: '冷启动期间复制的内容',
      capturedAt: '2026-07-18T10:01:00.000Z',
      sourceApp: 'Notepad',
    })
    finishHistoryLoad?.([{
      id: 'persisted-before-startup',
      kind: 'text',
      title: '已保存内容',
      content: '历史库中的内容',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-18T10:00:00.000Z',
      pinned: false,
      searchTerms: [],
    }])
    await flushPromises()

    expect(wrapper.text()).toContain('冷启动期间复制的内容')
    expect(wrapper.text()).toContain('已保存内容')
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith({
      upserts: [expect.objectContaining({ content: '冷启动期间复制的内容' })],
      deleteIds: [],
      policy: expect.objectContaining({ maxRecords: Number.MAX_SAFE_INTEGER, retentionDays: 30 }),
    })
  })

  it('keeps retention read-only while native history loading is unresolved', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      retentionDays: 'forever',
    }))
    historyMocks.loadNativeHistory.mockImplementation(() => new Promise(() => undefined))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const retention = wrapper.get('[data-testid="retention-select"]')

    expect(retention.attributes()).toHaveProperty('disabled')
    expect(retention.attributes('aria-describedby')).toBe('retention-description')
    expect(wrapper.get('#retention-description').text()).toContain('历史仍在加载')
    ;(retention.element as HTMLSelectElement).value = '7'
    await retention.trigger('change')
    await wrapper.vm.$nextTick()

    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}').retentionDays).toBe('forever')
    expect(wrapper.find('[data-testid="retention-change-dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps native history read-only after bounded loading retries fail', async () => {
    vi.useFakeTimers()
    let capture: ((payload: {
      kind: 'text'
      content: string
      capturedAt: string
      sourceApp?: string
    }) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })
    historyMocks.loadNativeHistory.mockResolvedValue(null)

    const wrapper = mount(App)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()

    capture?.({
      kind: 'text',
      content: '加载失败后复制的新内容',
      capturedAt: '2026-07-18T10:00:00.000Z',
      sourceApp: 'Notepad',
    })
    await flushPromises()

    expect(historyMocks.loadNativeHistory).toHaveBeenCalledTimes(3)
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-testid="history-error"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="history-error"]').text()).toContain('为保护现有数据，本次运行不会写入历史')
  })

  it('keeps retention read-only after native history loading fails', async () => {
    vi.useFakeTimers()
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      retentionDays: 'forever',
    }))
    historyMocks.loadNativeHistory.mockResolvedValue(null)

    const wrapper = mount(App)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const retention = wrapper.get('[data-testid="retention-select"]')

    expect(retention.attributes()).toHaveProperty('disabled')
    expect(wrapper.get('#retention-description').text()).toContain('历史读取失败')
    ;(retention.element as HTMLSelectElement).value = '7'
    await retention.trigger('change')
    await wrapper.vm.$nextTick()

    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}').retentionDays).toBe('forever')
    expect(wrapper.find('[data-testid="retention-change-dialog"]').exists()).toBe(false)
  })

  it('keeps a legacy policy and its data when the native retention mutation fails, then commits on retry', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      settingsVersion: 6,
      onboardingCompleted: true,
      historyPolicy: { maxRecords: 500, maxImageBytes: 268_435_456, retentionDays: null },
    }))
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'legacy-expired', kind: 'text', title: '旧版保留记录', content: 'keep until commit', sourceApp: 'Notepad',
      copiedAt: '2020-01-01T00:00:00.000Z', pinned: false, searchTerms: [],
    }])

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const retention = wrapper.get('[data-testid="retention-select"]')
    await retention.setValue('7')
    expect(wrapper.find('[data-testid="retention-change-dialog"]').exists()).toBe(true)

    historyMocks.applyNativeHistoryMutation.mockReset().mockResolvedValueOnce(null)
    await wrapper.get('[data-testid="confirm-retention-change"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="retention-change-error"]').text()).toContain('当前历史未更改')
    expect((retention.element as HTMLSelectElement).value).toBe('forever')
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}').historyPolicy)
      .toMatchObject({ maxRecords: Number.MAX_SAFE_INTEGER, retentionDays: null })
    expect(legacyHistory?.some((item) => item.id === 'legacy-expired')).toBe(true)

    historyMocks.applyNativeHistoryMutation.mockImplementationOnce(async () => {
      legacyHistory = legacyHistory?.filter((item) => item.id !== 'legacy-expired') ?? []
      return { prunedIds: ['legacy-expired'] }
    })
    await wrapper.get('[data-testid="confirm-retention-change"]').trigger('click')
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenLastCalledWith({
      upserts: [],
      deleteIds: [],
      policy: {
        maxRecords: Number.MAX_SAFE_INTEGER,
        maxImageBytes: 268_435_456,
        retentionDays: 7,
      },
    })
    expect(wrapper.find('[data-testid="retention-change-dialog"]').exists()).toBe(false)
    expect(retention.findAll('option').map((option) => option.attributes('value')))
      .toEqual(['7', '30', '90'])
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}').historyPolicy)
      .toMatchObject({ maxRecords: Number.MAX_SAFE_INTEGER, retentionDays: 7 })
  })

  it('times out a hung history load and lets the user recover in place', async () => {
    vi.useFakeTimers()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      historyMocks.loadNativeHistory.mockImplementationOnce(() => new Promise(() => undefined))
    }
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'recovered', kind: 'text', title: '已恢复历史', content: 'recovered', sourceApp: 'Notepad',
      copiedAt: new Date().toISOString(), pinned: false, searchTerms: [], color: '#337C74',
    }])

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()

    expect(historyMocks.loadNativeHistory).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="history-error"]').text()).toContain('暂时无法读取历史')
    expect(wrapper.get('[data-testid="history-retry"]').text()).toContain('重新加载')

    const retry = wrapper.get('[data-testid="history-retry"]')
    ;(retry.element as HTMLElement).focus()
    await retry.trigger('click')
    await flushPromises()

    expect(historyMocks.loadNativeHistory).toHaveBeenCalledTimes(4)
    expect(wrapper.text()).toContain('已恢复历史')
    expect(wrapper.find('[data-testid="history-error"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="search-input"]').element)
    wrapper.unmount()
  })

  it('starts every global quick-panel invocation with a clean transient session', async () => {
    let targetChanged: ((target: { sourceApp: string; elevated: boolean }) => void) | undefined
    let quickPanelInvoked: (() => void) | undefined
    desktopMocks.connectPasteTarget.mockImplementation(async (callback) => {
      targetChanged = callback
      return () => undefined
    })
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([
      {
        id: 'first', kind: 'text', title: '第一条', content: 'first', sourceApp: 'Notepad',
        copiedAt: '2026-07-18T10:00:00.000Z', pinned: false, searchTerms: [],
      },
      {
        id: 'second', kind: 'image', title: '第二条图片', content: 'second', sourceApp: 'Snipping Tool',
        copiedAt: '2026-07-18T09:00:00.000Z', pinned: false, searchTerms: [], imageUrl: 'data:image/png;base64,AA==',
      },
    ])
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="filter-image"]').trigger('click')
    await wrapper.get('[data-testid="search-input"]').setValue('second')
    const list = wrapper.get('.clip-list').element as HTMLElement
    list.scrollTop = 120

    targetChanged?.({ sourceApp: 'WeChat', elevated: false })
    await wrapper.vm.$nextTick()

    expect((wrapper.get('[data-testid="search-input"]').element as HTMLInputElement).value).toBe('second')
    expect(wrapper.get('[data-testid="filter-image"]').attributes('aria-pressed')).toBe('true')

    quickPanelInvoked?.()
    await wrapper.vm.$nextTick()

    expect((wrapper.get('[data-testid="search-input"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-clip-id="first"]').classes()).toContain('is-selected')
    expect((wrapper.get('.clip-list').element as HTMLElement).scrollTop).toBe(0)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="search-input"]').element)
    wrapper.unmount()
  })

  it('opens the manager and settings directly on native tray requests', async () => {
    let trayRequested: ((section: 'all' | 'settings') => void) | undefined
    const disconnect = vi.fn()
    desktopMocks.connectLibraryOpenRequested.mockImplementationOnce(async (handler) => {
      trayRequested = handler
      return disconnect
    })
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    expect(trayRequested).toBeDefined()
    trayRequested?.('settings')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-settings"]').attributes('aria-current')).toBe('page')
    expect(windowMocks.setWindowMode).toHaveBeenCalledWith('library')
    expect(wrapper.find('[data-testid="search-input"]').exists()).toBe(false)

    trayRequested?.('all')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"]').attributes('aria-current')).toBe('page')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="manager-search-input"]').element)
    wrapper.unmount()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('acknowledges only the current quick session after Vue flushes and one animation frame', async () => {
    let quickPanelInvoked: ((session: {
      sessionId: number
      sourceApp: string
      elevated: boolean
    }) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })
    const frames: FrameRequestCallback[] = []
    const animationFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })

    const wrapper = mount(App)
    await flushPromises()

    quickPanelInvoked?.({ sessionId: 21, sourceApp: 'Notepad', elevated: false })
    quickPanelInvoked?.({ sessionId: 22, sourceApp: 'Terminal', elevated: false })
    await wrapper.vm.$nextTick()
    await Promise.resolve()
    expect(metricsMocks.acknowledgeQuickPanelFirstFrame).not.toHaveBeenCalled()
    expect(frames).toHaveLength(2)

    frames.shift()?.(16)
    await flushPromises()
    expect(metricsMocks.acknowledgeQuickPanelFirstFrame).not.toHaveBeenCalled()

    frames.shift()?.(32)
    await flushPromises()
    expect(metricsMocks.acknowledgeQuickPanelFirstFrame).toHaveBeenCalledOnce()
    expect(metricsMocks.acknowledgeQuickPanelFirstFrame).toHaveBeenCalledWith(22)

    quickPanelInvoked?.({ sessionId: 22, sourceApp: 'Terminal', elevated: false })
    await wrapper.vm.$nextTick()
    await Promise.resolve()
    frames.shift()?.(48)
    await flushPromises()
    expect(metricsMocks.acknowledgeQuickPanelFirstFrame).toHaveBeenCalledOnce()

    wrapper.unmount()
    animationFrame.mockRestore()
  })

  it('subscribes to new quick-panel sessions before a slow history load finishes', async () => {
    let quickPanelInvoked: (() => void) | undefined
    historyMocks.loadNativeHistory.mockImplementation(() => new Promise(() => undefined))
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })

    const wrapper = mount(App)
    await flushPromises()

    expect(desktopMocks.connectQuickPanelSession).toHaveBeenCalledOnce()
    expect(quickPanelInvoked).toEqual(expect.any(Function))
    wrapper.unmount()
  })

  it('retries transient lifecycle subscription failures', async () => {
    desktopMocks.connectQuickPanelSession
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(() => undefined)
    desktopMocks.connectPasteTarget
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(() => undefined)

    const wrapper = mount(App)
    await flushPromises()

    expect(desktopMocks.connectQuickPanelSession).toHaveBeenCalledTimes(2)
    expect(desktopMocks.connectPasteTarget).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.feedback-toast').exists()).toBe(false)
  })

  it('keeps the session target visible after five minutes', async () => {
    vi.useFakeTimers()
    const sourceAppIcon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3voZ8QAAAABJRU5ErkJggg=='
    let quickPanelInvoked: ((session: { sessionId: number; sourceApp: string; sourceAppIcon?: string; elevated: boolean }) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })

    const wrapper = mount(App)
    await flushPromises()
    quickPanelInvoked?.({ sessionId: 4, sourceApp: 'WeChat', sourceAppIcon, elevated: true })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('WeChat')
    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('管理员')
    expect(wrapper.get('[data-testid="paste-target"] .source-app-icon img').attributes('src')).toBe(sourceAppIcon)

    await vi.advanceTimersByTimeAsync(5 * 60 * 1_000)
    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('WeChat')
    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('管理员')
  })

  it('updates and clears a pinned target from native events without re-invoking the panel', async () => {
    vi.useFakeTimers()
    let pasteTargetChanged: ((target: {
      sessionId: number
      sourceApp: string
      sourceAppIcon?: string
      elevated: boolean
    }) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockResolvedValue(null)
    desktopMocks.connectPasteTarget.mockImplementation(async (callback) => {
      pasteTargetChanged = callback
      return () => undefined
    })

    const wrapper = mount(App)
    await flushPromises()
    pasteTargetChanged?.({
      sessionId: 11,
      sourceApp: 'Windows Terminal',
      sourceAppIcon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3voZ8QAAAABJRU5ErkJggg==',
      elevated: true,
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('Windows Terminal')

    await vi.advanceTimersByTimeAsync(5 * 60 * 1_000)
    pasteTargetChanged?.({ sessionId: 11, sourceApp: 'Notepad', elevated: false })
    pasteTargetChanged?.({ sessionId: 10, sourceApp: 'Older app', elevated: true })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('Notepad')
    expect(wrapper.get('[data-testid="paste-target"]').text()).not.toContain('管理员')
    expect(wrapper.find('[data-testid="paste-target"] .source-app-icon img').exists()).toBe(false)
    pasteTargetChanged?.({ sessionId: 11, sourceApp: '', elevated: false })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="paste-target"]').text()).toContain('当前应用')
  })

  it('does not let an older manager transition overwrite a newer quick-panel invocation', async () => {
    let quickPanelInvoked: (() => void) | undefined
    let finishManagerTransition: ((applied: boolean) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })
    windowMocks.setWindowMode.mockImplementationOnce(() => new Promise((resolve) => {
      finishManagerTransition = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(true)

    quickPanelInvoked?.()
    await wrapper.vm.$nextTick()
    finishManagerTransition?.(false)
    await flushPromises()

    expect(wrapper.find('[data-testid="search-input"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(false)
    expect(wrapper.find('.feedback-toast').exists()).toBe(false)
  })

  it('blocks titlebar actions until the native window-mode transition has settled', async () => {
    let finishModeChange: ((completed: boolean) => void) | undefined
    windowMocks.setWindowMode.mockImplementationOnce(() => new Promise((resolve) => {
      finishModeChange = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.vm.$nextTick()
    const maximize = wrapper.get('[data-testid="window-toggle-maximize"]')

    expect(maximize.attributes('disabled')).toBeDefined()
    await maximize.trigger('click')
    expect(windowMocks.runWindowAction).not.toHaveBeenCalled()

    finishModeChange?.(true)
    await flushPromises()
    expect(maximize.attributes('disabled')).toBeUndefined()
  })

  it('keeps the manager shell and restore control synchronized with the native maximized state', async () => {
    let reportMaximized: ((maximized: boolean) => void) | undefined
    windowMocks.observeWindowMaximizedState.mockImplementationOnce(async (listener) => {
      reportMaximized = listener
      listener(false)
      return () => undefined
    })

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="window-toggle-maximize"]').attributes('aria-label')).toBe('最大化窗口')
    expect(wrapper.get('.app-stage').classes()).not.toContain('is-window-maximized')

    reportMaximized?.(true)
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[data-testid="window-toggle-maximize"]').attributes('aria-label')).toBe('还原窗口')
    expect(wrapper.get('.app-stage').classes()).toContain('is-window-maximized')
  })

  it('keeps paste fallback feedback bound to the target captured before the native call', async () => {
    let targetChanged: ((target: { sourceApp: string; elevated: boolean }) => void) | undefined
    let finishPaste: ((result: { copied: boolean; pasted: boolean; requiresElevation: boolean }) => void) | undefined
    desktopMocks.connectPasteTarget.mockImplementation(async (callback) => {
      targetChanged = callback
      return () => undefined
    })
    clipboardMocks.pasteText.mockImplementationOnce(() => new Promise((resolve) => {
      finishPaste = resolve
    }))
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'target-race', kind: 'text', title: '目标竞态', content: 'target race', sourceApp: 'Notepad',
      copiedAt: new Date().toISOString(), pinned: false, searchTerms: [],
    }])

    const wrapper = mount(App)
    await flushPromises()
    targetChanged?.({ sourceApp: 'WeChat', elevated: false })
    await wrapper.vm.$nextTick()

    await wrapper.get('[data-clip-id="target-race"] .clip-primary').trigger('dblclick')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledWith('target race')

    targetChanged?.({ sourceApp: '', elevated: false })
    finishPaste?.({ copied: true, pasted: false, requiresElevation: false })
    await flushPromises()

    expect(wrapper.get('.feedback-toast').text()).toContain('WeChat')
  })

  it('keeps focus and shows the clipboard change reason when paste is blocked', async () => {
    clipboardMocks.pasteText.mockResolvedValueOnce({
      copied: false, pasted: false, requiresElevation: false, panelHidden: false, clipboardChanged: true,
    })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'blocked-paste', kind: 'text', title: 'Synthetic text', content: 'fixture',
      sourceApp: 'Notepad', copiedAt: new Date().toISOString(), pinned: false, searchTerms: [],
    }])
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    await search.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(document.activeElement).toBe(search.element)
    expect(wrapper.get('.feedback-toast').text()).toContain('剪贴板已被其他应用更新')
  })

  it('shows the source error when a file disappeared after capture', async () => {
    clipboardMocks.copyFiles.mockResolvedValueOnce('missing')
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'missing-source', kind: 'file', title: 'Synthetic file', content: 'fixture',
      sourceApp: 'Explorer', copiedAt: new Date().toISOString(), pinned: false, searchTerms: [],
      formats: ['files'], files: [{ path: 'C:\\Fixtures\\gone.txt', name: 'gone.txt', exists: true, directory: false }],
    }])
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="search-input"]').trigger('keydown', { key: 'c', ctrlKey: true })
    await flushPromises()
    expect(clipboardMocks.copyFiles).toHaveBeenCalled()
    expect(wrapper.get('.feedback-toast').text()).toContain('源文件已不存在')
    expect(windowMocks.runWindowAction).not.toHaveBeenCalled()
  })

  it('does not leak feedback from an earlier paste into a newly invoked quick session', async () => {
    let quickPanelInvoked: (() => void) | undefined
    let finishPaste: ((result: { copied: boolean; pasted: boolean; requiresElevation: boolean }) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })
    clipboardMocks.pasteText.mockImplementationOnce(() => new Promise((resolve) => {
      finishPaste = resolve
    }))
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'old-session-paste', kind: 'text', title: '旧会话粘贴', content: 'old session', sourceApp: 'Notepad',
      copiedAt: new Date().toISOString(), pinned: false, searchTerms: [],
    }])

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-clip-id="old-session-paste"] .clip-primary').trigger('dblclick')
    await flushPromises()

    quickPanelInvoked?.()
    await wrapper.get('[data-clip-id="old-session-paste"] .clip-primary').trigger('dblclick')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledTimes(1)

    finishPaste?.({ copied: true, pasted: false, requiresElevation: false })
    await flushPromises()

    expect(wrapper.find('.feedback-toast').exists()).toBe(false)

    await wrapper.get('[data-clip-id="old-session-paste"] .clip-primary').trigger('dblclick')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledTimes(2)
  })

  it('does not leak copy feedback from the manager into a newly invoked quick session', async () => {
    let quickPanelInvoked: (() => void) | undefined
    let finishCopy: ((copied: boolean) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementation(async (callback) => {
      quickPanelInvoked = callback
      return () => undefined
    })
    clipboardMocks.copyText.mockImplementationOnce(() => new Promise((resolve) => {
      finishCopy = resolve
    }))
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'old-session-copy', kind: 'text', title: '旧会话复制', content: 'old copy', sourceApp: 'Notepad',
      copiedAt: new Date().toISOString(), pinned: false, searchTerms: [],
    }])

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-copy-old-session-copy"]').trigger('click')
    await flushPromises()

    quickPanelInvoked?.()
    finishCopy?.(true)
    await flushPromises()

    expect(wrapper.find('.feedback-toast').exists()).toBe(false)
  })

  it('serializes rapid native setting changes so the latest choice wins', async () => {
    let finishFirst: ((result: boolean) => void) | undefined
    settingsMocks.setLaunchAtStartup.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      finishFirst = resolve
    }))
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const toggle = wrapper.get('[data-testid="launch-at-startup-toggle"]')
    settingsMocks.setLaunchAtStartup.mockClear()

    await toggle.setValue(true)
    await toggle.setValue(false)
    await flushPromises()

    expect(settingsMocks.setLaunchAtStartup).toHaveBeenCalledTimes(1)
    finishFirst?.(true)
    await flushPromises()

    expect(settingsMocks.setLaunchAtStartup.mock.calls).toEqual([[true], [false]])
    expect((toggle.element as HTMLInputElement).checked).toBe(false)
  })

  it('preserves the stored launch preference when initialization cannot read Windows state', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      launchAtStartup: true,
    }))
    settingsMocks.getLaunchAtStartup.mockResolvedValueOnce(null)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')

    expect((wrapper.get('[data-testid="launch-at-startup-toggle"]').element as HTMLInputElement).checked).toBe(true)
  })

  it('does not display an unregistered default shortcut when both registrations fail', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      globalShortcut: 'Ctrl+Alt+K',
    }))
    settingsMocks.setGlobalShortcut.mockResolvedValue(false)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')

    expect(settingsMocks.setGlobalShortcut.mock.calls).toEqual([
      ['Ctrl+Alt+K'],
      ['Ctrl+Shift+V'],
    ])
    expect(wrapper.get('[data-testid="shortcut-recorder"]').text()).toContain('Ctrl + Alt + K')
    expect(wrapper.get('[data-testid="shortcut-recorder"]').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('[data-testid="shortcut-status"]').text()).toContain('当前快捷键未启用')
    expect(wrapper.get('[role="alert"]').text()).toContain('组合键不可用')
  })

  it('rolls back excluded apps when native synchronization fails', async () => {
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    await wrapper.get('[data-testid="open-sensitive-apps"]').trigger('click')
    settingsMocks.setCaptureExclusions.mockClear()
    settingsMocks.setCaptureExclusions.mockResolvedValueOnce(false)

    const initialRows = wrapper.findAll('.sensitive-app-row').length
    await wrapper.get('.sensitive-app-row button').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.sensitive-app-row')).toHaveLength(initialRows)
    expect(wrapper.get('[role="alert"]').text()).toContain('设置未能应用')
  })

  it('shows native capture initialization failure without adding a pause control to the chrome', async () => {
    desktopMocks.getNativeCaptureAvailability.mockResolvedValueOnce({ available: false, initialized: true })

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.get('.capture-state').text()).toContain('记录不可用')
    expect(wrapper.find('[data-testid="capture-toggle"]').exists()).toBe(false)
    expect(wrapper.get('[role="status"]').text()).toContain('无法监听系统剪贴板')
  })

  it('exposes clipboard event subscription failure even when native initialization succeeded', async () => {
    desktopMocks.connectNativeClipboard.mockResolvedValueOnce(null)

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.get('.capture-state').text()).toContain('记录不可用')
    expect(wrapper.find('[data-testid="capture-toggle"]').exists()).toBe(false)
  })

  it('exposes capture-health event subscription failure', async () => {
    desktopMocks.connectCaptureAvailability.mockResolvedValueOnce(null)

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.get('.capture-state').text()).toContain('记录不可用')
    expect(wrapper.find('[data-testid="capture-toggle"]').exists()).toBe(false)
  })

  it('removes an image-byte-pruned row and clears quick preview and context state', async () => {
    vi.useFakeTimers()
    let finishMutation: ((result: { prunedIds: string[] }) => void) | undefined
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'keeper', kind: 'text', title: '保留记录', content: 'keep', sourceApp: 'Notepad',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [],
    }, {
      id: 'capacity-image', kind: 'image', title: '容量图片', content: '', sourceApp: 'Snipping Tool',
      copiedAt: '2026-07-19T09:00:00.000Z', pinned: false, searchTerms: [],
      imageUrl: 'data:image/png;base64,aW1hZ2U=',
    }])
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    historyMocks.applyNativeHistoryMutation.mockReset()
      .mockImplementationOnce(() => new Promise<{ prunedIds: string[] }>((resolve) => { finishMutation = resolve }))
      .mockResolvedValue({ prunedIds: [] })
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-keeper"]').trigger('click')
    await vi.advanceTimersByTimeAsync(180)
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    await wrapper.get('.back-button').trigger('click')

    await wrapper.get('[data-testid="preview-clip-capacity-image"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="preview-panel"]').trigger('contextmenu', { clientX: 20, clientY: 20 })
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(true)

    finishMutation?.({ prunedIds: ['capacity-image'] })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(200)
    await flushPromises()

    expect(wrapper.find('[data-clip-id="capacity-image"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
    expect(wrapper.get('[data-clip-id="keeper"]').classes()).toContain('is-selected')
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('persists a pin made in the same tick as a capacity-pruned callback', async () => {
    vi.useFakeTimers()
    let finishMutation: ((result: { prunedIds: string[] }) => void) | undefined
    const mutationResult = new Promise<{ prunedIds: string[] }>((resolve) => { finishMutation = resolve })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'first-change', kind: 'text', title: '首个变更', content: 'first', sourceApp: 'Notepad',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [],
    }, {
      id: 'capacity-pruned', kind: 'image', title: '容量裁剪', content: '', sourceApp: 'Snipping Tool',
      copiedAt: '2026-07-19T09:00:00.000Z', pinned: false, searchTerms: [],
      imageUrl: 'data:image/png;base64,aW1hZ2U=',
    }, {
      id: 'immediate-pin', kind: 'text', title: '紧接固定', content: 'next', sourceApp: 'Notepad',
      copiedAt: '2026-07-19T08:00:00.000Z', pinned: false, searchTerms: [],
    }])
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.applyNativeHistoryMutation.mockReset()
      .mockReturnValueOnce(mutationResult)
      .mockResolvedValue({ prunedIds: [] })
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-first-change"]').trigger('click')
    await vi.advanceTimersByTimeAsync(180)
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()

    const pinImmediately = mutationResult.then(() => (
      wrapper.get('[data-testid="manager-pin-immediate-pin"]').trigger('click')
    ))
    finishMutation?.({ prunedIds: ['capacity-pruned'] })
    await pinImmediately
    await flushPromises()
    await vi.advanceTimersByTimeAsync(180)
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledTimes(2)
    expect(historyMocks.applyNativeHistoryMutation.mock.calls[1]?.[0]).toEqual({
      upserts: [expect.objectContaining({ id: 'immediate-pin', pinned: true })],
      deleteIds: [],
      policy: expect.objectContaining({ maxRecords: Number.MAX_SAFE_INTEGER, retentionDays: 30 }),
    })
    expect(wrapper.find('[data-clip-id="capacity-pruned"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="manager-pin-immediate-pin"]').attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('repairs manager selection when a visible capacity-pruned row disappears', async () => {
    vi.useFakeTimers()
    let finishMutation: ((result: { prunedIds: string[] }) => void) | undefined
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'manager-keeper', kind: 'text', title: '管理器保留', content: 'keep', sourceApp: 'Notepad',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [],
    }, {
      id: 'manager-pruned', kind: 'image', title: '管理器裁剪', content: '', sourceApp: 'Snipping Tool',
      copiedAt: '2026-07-19T09:00:00.000Z', pinned: false, searchTerms: [],
      imageUrl: 'data:image/png;base64,aW1hZ2U=',
    }])
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    historyMocks.applyNativeHistoryMutation.mockReset()
      .mockImplementationOnce(() => new Promise<{ prunedIds: string[] }>((resolve) => { finishMutation = resolve }))
      .mockResolvedValue({ prunedIds: [] })
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-manager-keeper"]').trigger('click')
    await vi.advanceTimersByTimeAsync(180)
    await flushPromises()
    await wrapper.get('[data-manager-clip-id="manager-pruned"]').trigger('focus')

    finishMutation?.({ prunedIds: ['manager-pruned'] })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(200)
    await flushPromises()

    expect(wrapper.find('[data-manager-clip-id="manager-pruned"]').exists()).toBe(false)
    expect(wrapper.get('[data-manager-clip-id="manager-keeper"]').attributes('aria-current')).toBe('true')
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('accepts an empty result object while flushing the latest history before quit', async () => {
    let requestQuit: (() => void) | undefined
    desktopMocks.connectQuitRequested.mockImplementation(async (callback: () => void) => {
      requestQuit = callback
      return () => undefined
    })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'clip-1',
      kind: 'text',
      title: '待固定',
      content: 'quit flush',
      sourceApp: 'Notepad',
      copiedAt: new Date().toISOString(),
      pinned: false,
      searchTerms: [],
    }])
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.applyNativeHistoryMutation.mockClear()

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-clip-1"]').trigger('click')
    requestQuit?.()
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith({
      upserts: [expect.objectContaining({ id: 'clip-1', pinned: true })],
      deleteIds: [],
      policy: expect.objectContaining({ maxRecords: Number.MAX_SAFE_INTEGER, retentionDays: 30 }),
    })
    expect(desktopMocks.exitNativeApp).toHaveBeenCalledOnce()
    expect(desktopMocks.cancelNativeQuit).not.toHaveBeenCalled()
    expect(wrapper.find('[data-manager-clip-id="clip-1"]').exists()).toBe(true)
  })

  it('does not acknowledge a tray quit when bounded history flush retries keep failing', async () => {
    vi.useFakeTimers()
    let requestQuit: (() => void) | undefined
    desktopMocks.connectQuitRequested.mockImplementation(async (callback: () => void) => {
      requestQuit = callback
      return () => undefined
    })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'clip-1',
      kind: 'text',
      title: '待固定',
      content: 'quit retry failure',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-18T10:00:00.000Z',
      pinned: false,
      searchTerms: [],
    }])
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.applyNativeHistoryMutation.mockClear()
    historyMocks.applyNativeHistoryMutation.mockResolvedValue(null)

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-clip-1"]').trigger('click')
    requestQuit?.()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledTimes(3)
    expect(desktopMocks.exitNativeApp).not.toHaveBeenCalled()
    expect(desktopMocks.cancelNativeQuit).toHaveBeenCalledOnce()
    expect(wrapper.get('[role="alert"]').text()).toContain('历史仍未保存')
  })

  it('stops waiting before the native quit fallback when history saving hangs', async () => {
    vi.useFakeTimers()
    let requestQuit: (() => void) | undefined
    desktopMocks.connectQuitRequested.mockImplementation(async (callback: () => void) => {
      requestQuit = callback
      return () => undefined
    })
    historyMocks.loadNativeHistory.mockResolvedValueOnce([{
      id: 'clip-1',
      kind: 'text',
      title: '待固定',
      content: 'hung quit flush',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-18T10:00:00.000Z',
      pinned: false,
      searchTerms: [],
    }])
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.applyNativeHistoryMutation.mockClear()
    historyMocks.applyNativeHistoryMutation.mockImplementation(() => new Promise<{ prunedIds: string[] } | null>(() => undefined))

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-pin-clip-1"]').trigger('click')
    requestQuit?.()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(3_100)
    await flushPromises()

    expect(desktopMocks.exitNativeApp).not.toHaveBeenCalled()
    expect(desktopMocks.cancelNativeQuit).toHaveBeenCalledOnce()
    expect(wrapper.get('[role="alert"]').text()).toContain('历史仍未保存')
  })

  it('queries canonical native summaries instead of loading the full history array', async () => {
    historyMocks.queryNativeHistory.mockReset().mockResolvedValueOnce({
      items: [{
        id: 'summary-1',
        kind: 'text',
        title: '摘要',
        content: 'short summary',
        sourceApp: 'Notepad',
        copiedAt: '2026-07-19T10:00:00.000Z',
        pinned: false,
        searchTerms: [],
        payloadLoaded: false,
      }],
      totalCount: 123,
    })

    const wrapper = mount(App)
    await flushPromises()

    expect(historyMocks.queryNativeHistory).toHaveBeenCalledWith({
      text: '',
      kinds: [],
      sourceApps: [],
      collection: { mode: 'any' },
      limit: 50,
    })
    expect(historyMocks.loadNativeHistory).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('摘要')
    expect(wrapper.get('[data-testid="quick-history-page-status"]').text()).toContain('已加载 1 条，共 123 条匹配')
  })

  it('uses the content summary for a native pinyin index match', async () => {
    vi.useFakeTimers()
    const title = '厦门为什么没有成为超级城市？'
    const content = `${title} 厦门经历了明显的阶段演变，这直接决定了城市的发展路径。`
    historyMocks.queryNativeHistory.mockReset()
      .mockResolvedValueOnce({ items: [], totalCount: 0 })
      .mockResolvedValue({
        items: [{
          id: 'pinyin-summary', kind: 'text', title, content, sourceApp: 'Google Chrome',
          copiedAt: '2026-07-22T05:00:00.000Z', pinned: false, searchTerms: [],
          payloadLoaded: false, matchSource: 'index',
        }],
        totalCount: 1,
      })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="search-input"]').setValue('xiamen')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    const row = wrapper.get('[data-clip-id="pinyin-summary"]')
    expect(row.get('.clip-content-text').text()).toBe(content)
    expect(row.get('.phonetic-match').text()).toContain('索引命中')
    wrapper.unmount()
  })

  it('ignores an older native query after a newer input result has rendered', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValueOnce({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    let finishOld: ((page: Record<string, unknown>) => void) | undefined
    let finishNew: ((page: Record<string, unknown>) => void) | undefined
    historyMocks.queryNativeHistory.mockImplementation((nativeQuery) => new Promise((resolve) => {
      if (nativeQuery.text === 'old') finishOld = resolve
      if (nativeQuery.text === 'new') finishNew = resolve
    }))

    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('old')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    await search.setValue('new')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    finishNew?.({
      items: [{ id: 'new', kind: 'text', title: '最新结果', content: 'new', sourceApp: 'Editor', copiedAt: '2026-07-19T10:01:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }],
      totalCount: 1,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('最新结果')

    finishOld?.({
      items: [{ id: 'old', kind: 'text', title: '过期结果', content: 'old', sourceApp: 'Editor', copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }],
      totalCount: 1,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('最新结果')
    expect(wrapper.text()).not.toContain('过期结果')
  })

  it('debounces rapid quick-search text changes for 120ms and queries only the final value', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('中')
    await vi.advanceTimersByTimeAsync(80)
    await search.setValue('中文')
    await vi.advanceTimersByTimeAsync(119)
    expect(historyMocks.queryNativeHistory.mock.calls.filter(([query]) => query.text)).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query.text)
      .filter(Boolean)).toEqual(['中文'])
  })

  it('debounces manager search independently and resets its pending timer', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    const search = wrapper.get('[data-testid="manager-search-input"]')
    await search.setValue('旧')
    await vi.advanceTimersByTimeAsync(60)
    await search.setValue('最终')
    await vi.advanceTimersByTimeAsync(119)
    expect(historyMocks.queryNativeHistory.mock.calls.filter(([query]) => query.text)).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query.text)
      .filter(Boolean)).toEqual(['最终'])
  })

  it('keeps filter refresh immediate and cancels an obsolete pending text refresh', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    await wrapper.get('[data-testid="search-input"]').setValue('图片')
    await wrapper.get('[data-testid="filter-image"]').trigger('click')
    await flushPromises()
    const matchingCalls = () => historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query)
      .filter((query) => query.text === '图片')
    expect(matchingCalls()).toEqual([expect.objectContaining({ text: '图片', kinds: ['image'] })])

    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    expect(matchingCalls()).toHaveLength(1)
  })

  it('keeps a forced capture refresh immediate and cancels an obsolete pending text refresh', async () => {
    vi.useFakeTimers()
    let capture: ((payload: {
      kind: 'text'
      content: string
      capturedAt: string
      sourceApp?: string
    }) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    await wrapper.get('[data-testid="search-input"]').setValue('捕获')
    capture?.({
      kind: 'text',
      content: '捕获后的立即刷新',
      capturedAt: '2026-07-21T10:00:00.000Z',
      sourceApp: 'Notepad',
    })
    await flushPromises()
    const matchingCalls = () => historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query)
      .filter((query) => query.text === '捕获')
    expect(matchingCalls()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    expect(matchingCalls()).toHaveLength(1)
  })

  it('disposes a pending native search refresh when the app unmounts', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    await wrapper.get('[data-testid="search-input"]').setValue('卸载前')
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    expect(historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query.text)
      .filter(Boolean)).toEqual([])
  })

  it('keeps selection, scroll and manager checkboxes when IME is dismissed without a change', async () => {
    vi.useFakeTimers()
    legacyHistory = ['first', 'second'].map((text, i) => ({
      id: text, kind: 'text', title: text, content: text, sourceApp: 'Editor',
      copiedAt: `2026-07-24T0${3 - i}:00:00.000Z`, pinned: false, formats: ['text'], searchTerms: [],
    }))
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const quick = wrapper.get('[data-testid="search-input"]')
    await quick.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    const list = wrapper.get('.clip-list').element
    list.scrollTop = 148
    historyMocks.queryNativeHistory.mockClear()
    await quick.trigger('compositionstart')
    await quick.setValue('pin')
    await quick.setValue('')
    await quick.trigger('compositionend')
    await vi.advanceTimersByTimeAsync(150)
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()
    expect(wrapper.get('[data-clip-id="second"]').classes()).toContain('is-selected')
    expect(list.scrollTop).toBe(148)

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    const manager = wrapper.get('[data-testid="manager-search-input"]')
    await wrapper.get('[data-manager-clip-id="second"]').trigger('keydown', { key: ' ' })
    const managerList = wrapper.get('.manager-list').element
    managerList.scrollTop = 130
    historyMocks.queryNativeHistory.mockClear()
    await manager.trigger('compositionstart')
    await manager.setValue('han')
    await manager.setValue('')
    await manager.trigger('compositionend')
    await vi.advanceTimersByTimeAsync(150)
    expect(managerList.scrollTop).toBe(130)
    expect(wrapper.get<HTMLInputElement>('[data-testid="manager-select-second"]').element.checked).toBe(true)
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()
  })

  it('does not query intermediate Chinese IME values and queries compositionend immediately', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    const search = wrapper.get('[data-testid="search-input"]')
    await search.trigger('compositionstart')
    await search.setValue('中')
    await search.setValue('中文')
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls.filter(([query]) => query.text)).toEqual([])

    await search.trigger('compositionend')
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query.text)
      .filter(Boolean)).toEqual(['中文'])
  })

  it('cancels an already scheduled text query when IME composition starts and queries immediately on compositionend', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('普通输入')
    await vi.advanceTimersByTimeAsync(60)
    await search.trigger('compositionstart')
    await search.setValue('组合输入')
    await vi.advanceTimersByTimeAsync(121)
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls.filter(([query]) => query.text)).toEqual([])

    await search.trigger('compositionend')
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls
      .map(([query]) => query.text)
      .filter(Boolean)).toEqual(['组合输入'])
  })

  it('hydrates a native summary before formatted paste and never pastes summary content directly', async () => {
    historyMocks.queryNativeHistory.mockReset().mockResolvedValueOnce({
      items: [{
        id: 'rich-summary', kind: 'text', title: '富文本摘要', content: 'summary only', sourceApp: 'Word',
        copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], formats: ['text', 'html'], payloadLoaded: false,
      }],
      totalCount: 1,
    })
    let finishPayload: ((result: Record<string, unknown>) => void) | undefined
    historyMocks.loadNativeClipPayload.mockReset().mockImplementation(() => new Promise((resolve) => {
      finishPayload = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-clip-id="rich-summary"] .clip-primary').trigger('dblclick')
    await flushPromises()

    expect(historyMocks.loadNativeClipPayload).toHaveBeenCalledWith('rich-summary')
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()

    finishPayload?.({
      status: 'loaded',
      item: {
        id: 'rich-summary', kind: 'text', title: '富文本', content: 'full text', sourceApp: 'Word',
        copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], formats: ['text', 'html'], html: '<b>full</b>',
      },
    })
    await flushPromises()
    expect(clipboardMocks.pasteFormats).toHaveBeenCalledWith('full text', '<b>full</b>', undefined)
  })

  it('hydrates a native link summary before running its manager system action', async () => {
    historyMocks.queryNativeHistory.mockReset().mockResolvedValueOnce({
      items: [{
        id: 'link-summary', kind: 'link', title: '链接摘要', content: 'https://example.com/summary', sourceApp: 'Edge',
        copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], formats: ['text'], payloadLoaded: false,
      }],
      totalCount: 1,
    })
    historyMocks.loadNativeClipPayload.mockReset().mockResolvedValueOnce({
      status: 'loaded',
      item: {
        id: 'link-summary', kind: 'link', title: '完整链接', content: 'https://example.com/full', sourceApp: 'Edge',
        copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], formats: ['text'], payloadLoaded: true,
      },
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-manager-clip-id="link-summary"]').trigger('contextmenu', { clientX: 20, clientY: 20 })
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-open-link"]').trigger('click')
    await flushPromises()

    expect(historyMocks.loadNativeClipPayload).toHaveBeenCalledWith('link-summary')
    expect(systemMocks.openExternalLink).toHaveBeenCalledWith('https://example.com/full')
    expect(systemMocks.openExternalLink).not.toHaveBeenCalledWith('https://example.com/summary')
    wrapper.unmount()
  })

  it('ignores an old keyset page after filters start a new native query', async () => {
    historyMocks.queryNativeHistory.mockReset().mockResolvedValueOnce({
      items: [{ id: 'first', kind: 'text', title: '第一页', content: 'first', sourceApp: 'Editor', copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }],
      nextCursor: 'MTc1MjkxOTIwMDAwMApmaXJzdA==',
      totalCount: 3,
    })
    const wrapper = mount(App)
    await flushPromises()

    let finishPage: ((page: Record<string, unknown>) => void) | undefined
    historyMocks.queryNativeHistory.mockImplementation((nativeQuery) => {
      if (nativeQuery.cursor === 'MTc1MjkxOTIwMDAwMApmaXJzdA==') {
        return new Promise((resolve) => { finishPage = resolve })
      }
      return Promise.resolve({
        items: [{ id: 'images', kind: 'image', title: '图片新查询', content: 'image', sourceApp: 'Snip', copiedAt: '2026-07-19T10:02:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }],
        totalCount: 1,
      })
    })

    await wrapper.get('[data-testid="history-load-more"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="filter-image"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('图片新查询')

    finishPage?.({
      items: [{ id: 'stale-page', kind: 'text', title: '旧分页', content: 'stale', sourceApp: 'Editor', copiedAt: '2026-07-19T09:59:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }],
      totalCount: 3,
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧分页')
  })

  it('does not cache or open a stale payload after a new query replaces its summary', async () => {
    vi.useFakeTimers()
    const summaryA = { id: 'payload-a', kind: 'text', title: '摘要 A', content: 'summary a', sourceApp: 'Editor', copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }
    const summaryB = { id: 'payload-b', kind: 'text', title: '摘要 B', content: 'summary b', sourceApp: 'Editor', copiedAt: '2026-07-19T10:01:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }
    historyMocks.queryNativeHistory.mockReset().mockImplementation(async (query) => (
      query.text === 'b'
        ? { items: [summaryB], totalCount: 1 }
        : { items: [summaryA], totalCount: 1 }
    ))
    let finishPayload: ((result: Record<string, unknown>) => void) | undefined
    historyMocks.loadNativeClipPayload.mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { finishPayload = resolve }))
      .mockResolvedValueOnce({ status: 'missing' })

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="preview-clip-payload-a"]').trigger('click')
    await wrapper.get('[data-clip-id="payload-a"] .clip-primary').trigger('dblclick')
    await flushPromises()
    expect(historyMocks.loadNativeClipPayload).toHaveBeenCalledOnce()
    await wrapper.get('[data-testid="search-input"]').setValue('b')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    finishPayload?.({
      status: 'loaded',
      item: { ...summaryA, title: '完整 A', content: 'full a', payloadLoaded: true },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('摘要 B')
    expect(wrapper.text()).not.toContain('完整 A')
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()

    await wrapper.get('[data-testid="search-input"]').setValue('')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    await wrapper.get('[data-testid="preview-clip-payload-a"]').trigger('click')
    await flushPromises()
    expect(historyMocks.loadNativeClipPayload).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(false)
  })

  it('migrates existing WebView settings when the portable file is absent', async () => {
    settingsMocks.loadPortableSettings.mockResolvedValue(null)
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true, singleClickPaste: true, theme: 'dark',
    }))
    mount(App)
    await flushPromises()
    expect(settingsMocks.savePortableSettings).toHaveBeenCalledWith(expect.objectContaining({
      onboardingCompleted: true, singleClickPaste: true, theme: 'dark',
    }))
  })

  it('uses the portable settings before configuring native behavior', async () => {
    settingsMocks.loadPortableSettings.mockResolvedValue(normalizeStoredSettings({
      onboardingCompleted: true, locale: 'en-US', singleClickPaste: true, excludedApps: ['SampleEditor'],
      historyPolicy: { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 123456, retentionDays: 45 },
    }))
    const wrapper = mount(App)
    await flushPromises()
    expect(settingsMocks.setCaptureExclusions).toHaveBeenCalledWith(['SampleEditor'])
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith(expect.objectContaining({
      policy: expect.objectContaining({ maxImageBytes: 123456, retentionDays: 45 }),
    }))
    await wrapper.get('[data-testid="open-settings"]').trigger('click')
    await flushPromises()
    const toggle = wrapper.get<HTMLInputElement>('[data-testid="settings-single-click-paste"]')
    expect(toggle.element.checked).toBe(true)
    await toggle.setValue(false)
    await flushPromises()
    expect(settingsMocks.savePortableSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      singleClickPaste: false, locale: 'en-US',
    }))
  })

  it('keeps local pending settings and the committed database policy after a failed portable save', async () => {
    settingsMocks.loadPortableSettings.mockResolvedValue(normalizeStoredSettings({
      onboardingCompleted: true, excludedApps: ['OlderEditor'], retentionDays: '7',
    }))
    settingsMocks.savePortableSettings.mockResolvedValue(false)
    historyMocks.getNativeStorageStats.mockResolvedValue({
      ...defaultStorageStats, recordCount: 5, retentionDays: 90,
    })
    localStorage.setItem('quickpaste-portable-settings-pending', 'true')
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true, excludedApps: ['CurrentEditor'], retentionDays: '30',
    }))
    mount(App)
    await flushPromises()
    expect(settingsMocks.setCaptureExclusions).toHaveBeenCalledWith(['CurrentEditor'])
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith(expect.objectContaining({
      policy: expect.objectContaining({ retentionDays: 90 }),
    }))
    expect(localStorage.getItem('quickpaste-portable-settings-pending')).toBe('true')
    expect(settingsMocks.savePortableSettings).toHaveBeenCalledWith(expect.objectContaining({
      excludedApps: ['CurrentEditor'], retentionDays: '90',
    }))
  })

  it('clears ordinary history through the database after explicit confirmation and refreshes storage', async () => {
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    historyMocks.getNativeStorageStats.mockClear()
    await wrapper.get('[data-testid="clear-history"]').trigger('click')
    expect(wrapper.get('[data-testid="clear-history-dialog"]').text()).toContain('永久片段')
    expect(historyMocks.clearNativeOrdinaryHistory).not.toHaveBeenCalled()
    historyMocks.clearNativeOrdinaryHistory.mockResolvedValue(82)
    await wrapper.get('[data-testid="confirm-clear-history"]').trigger('click')
    await flushPromises()
    expect(historyMocks.clearNativeOrdinaryHistory).toHaveBeenCalledOnce()
    expect(historyMocks.getNativeStorageStats).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('82')
    expect(wrapper.find('[data-testid="clear-history-dialog"]').exists()).toBe(false)
  })

  it('waits for a dirty mutation to flush before issuing a new native query', async () => {
    vi.useFakeTimers()
    const summary = { id: 'dirty-order', kind: 'text', title: '待固定', content: 'dirty', sourceApp: 'Editor', copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [summary], totalCount: 1 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="clear-history"]').exists()).toBe(true)
    historyMocks.queryNativeHistory.mockClear()

    let finishMutation: ((result: { prunedIds: string[] } | null) => void) | undefined
    historyMocks.applyNativeHistoryMutation.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
      finishMutation = resolve
    }))
    await wrapper.get('[data-testid="manager-pin-dirty-order"]').trigger('click')
    await wrapper.get('[data-testid="manager-search-input"]').setValue('dirty')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()
    finishMutation?.({ prunedIds: [] })
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledOnce()
  })

  it('keeps current results and skips a native query when the dirty flush fails', async () => {
    vi.useFakeTimers()
    const summary = { id: 'dirty-failure', kind: 'text', title: '仍应显示', content: 'dirty', sourceApp: 'Editor', copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [summary], totalCount: 1 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    historyMocks.applyNativeHistoryMutation.mockReset().mockResolvedValueOnce(null)
    await wrapper.get('[data-testid="manager-pin-dirty-failure"]').trigger('click')
    await wrapper.get('[data-testid="manager-search-input"]').setValue('dirty')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('仍应显示')
  })

  it('builds canonical manager intersections while preserving the user search text', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    await wrapper.get('[data-testid="manager-kind-code"]').trigger('click')
    await wrapper.get('[data-testid="manager-kind-image"]').trigger('click')
    const originalSearch = '  ＴＡＵＲＩ\u3000插件  '
    await wrapper.get('[data-testid="manager-search-input"]').setValue(originalSearch)
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    expect((wrapper.get('[data-testid="manager-search-input"]').element as HTMLInputElement).value).toBe(originalSearch)
    expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith({
      text: 'tauri 插件',
      kinds: ['code', 'image'],
      sourceApps: [],
      collection: { mode: 'any' },
      limit: 50,
    })

    historyMocks.queryNativeHistory.mockClear()
    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith({
      text: 'tauri 插件',
      kinds: ['code', 'image'],
      sourceApps: [],
      collection: { mode: 'any' },
      pinned: true,
      limit: 50,
    })
    expect(wrapper.findAll('[data-manager-clip-id]')).toHaveLength(0)
  })

  it('keeps native manager filters for quick and settings detours without persisting them', async () => {
    vi.useFakeTimers()
    historyMocks.listNativeHistoryCollections.mockResolvedValueOnce([{
      id: 'collection-work',
      name: '工作',
      createdAt: '2026-07-19T10:00:00.000Z',
      updatedAt: '2026-07-19T10:00:00.000Z',
      sortOrder: 0,
    }])
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="manager-collection-collection-work"]').trigger('click')
    await wrapper.get('[data-testid="manager-kind-code"]').trigger('click')
    await wrapper.get('[data-testid="manager-search-input"]').setValue('Editor')
    await vi.advanceTimersByTimeAsync(120)
    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')
    await flushPromises()

    const expectFilters = () => {
      expect(wrapper.get('[data-testid="library-section-pinned"]').attributes('aria-current')).toBe('page')
      expect(wrapper.get('[data-testid="manager-collection-collection-work"]').attributes('aria-current')).toBe('page')
      expect(wrapper.get('[data-testid="manager-kind-code"]').attributes('aria-pressed')).toBe('true')
      expect((wrapper.get('[data-testid="manager-search-input"]').element as HTMLInputElement).value).toBe('Editor')
      expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith({
        text: 'editor',
        kinds: ['code'],
        sourceApps: [],
        collection: { mode: 'collection', id: 'collection-work' },
        pinned: true,
        limit: 50,
      })
    }
    expectFilters()

    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="settings-open-clipboard"]').trigger('click')
    await flushPromises()
    expectFilters()

    await wrapper.get('.back-button').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expectFilters()
  })

  it('ends manager composition when settings removes the composing input', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    const search = wrapper.get('[data-testid="manager-search-input"]')

    await search.trigger('compositionstart')
    await search.setValue('中')
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="settings-open-clipboard"]').trigger('click')
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    await wrapper.get('[data-testid="manager-search-input"]').setValue('中文')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    expect(historyMocks.queryNativeHistory).toHaveBeenCalledOnce()
    expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith(expect.objectContaining({ text: '中文' }))
  })

  it('does not paste a payload that returns after the app unmounts', async () => {
    const summary = { id: 'unmounted-payload', kind: 'text', title: '卸载摘要', content: 'summary', sourceApp: 'Editor', copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValueOnce({ items: [summary], totalCount: 1 })
    let finishPayload: ((result: Record<string, unknown>) => void) | undefined
    historyMocks.loadNativeClipPayload.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
      finishPayload = resolve
    }))
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-clip-id="unmounted-payload"] .clip-primary').trigger('dblclick')
    await flushPromises()
    wrapper.unmount()

    finishPayload?.({ status: 'loaded', item: { ...summary, content: 'full', payloadLoaded: true } })
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('persists an unmatched native capture without polluting the active query or selection', async () => {
    let capture: ((payload: {
      kind: 'text'
      content: string
      capturedAt: string
      sourceApp?: string
    }) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })
    const imageSummary = {
      id: 'filtered-image', kind: 'image', title: '当前图片', content: '', sourceApp: 'Snip',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], formats: ['image'], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [imageSummary], totalCount: 1 })

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="filter-image"]').trigger('click')
    await flushPromises()
    historyMocks.queryNativeHistory.mockImplementation(() => new Promise(() => undefined))
    historyMocks.applyNativeHistoryMutation.mockClear()

    capture?.({
      kind: 'text',
      content: '不匹配图片筛选的捕获',
      capturedAt: '2026-07-19T10:01:00.000Z',
      sourceApp: 'Notepad',
    })
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ content: '不匹配图片筛选的捕获' })],
    }))
    expect(wrapper.text()).not.toContain('不匹配图片筛选的捕获')
    expect(wrapper.get('[data-clip-id="filtered-image"]').classes()).toContain('is-selected')
  })

  it.each([
    [
      'uses a strictly parsed stored native policy before the first query',
      { maxRecords: 750, maxImageBytes: 134_217_728, retentionDays: 90 },
      { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 134_217_728, retentionDays: 90 },
    ],
    [
      'falls back atomically when the stored native policy has unknown keys',
      { maxRecords: 750, maxImageBytes: 134_217_728, retentionDays: 90, unexpected: true },
      { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 30 },
    ],
    [
      'round-trips a non-preset native retention policy without coercing it',
      { maxRecords: 640, maxImageBytes: 201_326_592, retentionDays: 45 },
      { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 201_326_592, retentionDays: 45 },
    ],
    [
      'round-trips zero-valued native capacity policy fields',
      { maxRecords: 0, maxImageBytes: 0, retentionDays: 0 },
      { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 0, retentionDays: 0 },
    ],
  ])('%s', async (_label, storedPolicy, expectedPolicy) => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      settingsVersion: 4,
      onboardingCompleted: true,
      historyPolicy: storedPolicy,
    }))
    const order: string[] = []
    historyMocks.applyNativeHistoryMutation.mockReset().mockImplementation(async () => {
      order.push('policy')
      return { prunedIds: [] }
    })
    historyMocks.queryNativeHistory.mockReset().mockImplementation(async () => {
      order.push('query')
      return { items: [], totalCount: 0 }
    })

    const wrapper = mount(App)
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenNthCalledWith(1, {
      upserts: [],
      deleteIds: [],
      policy: expectedPolicy,
    })
    expect(order.indexOf('policy')).toBeLessThan(order.indexOf('query'))
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}')).toMatchObject({
      historyPolicy: expectedPolicy,
      retentionDays: expectedPolicy.retentionDays === null ? 'forever' : String(expectedPolicy.retentionDays),
    })
    if (expectedPolicy.retentionDays === 45) {
      await wrapper.get('[data-testid="open-library"]').trigger('click')
      await flushPromises()
      await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
      const retention = wrapper.get('[data-testid="retention-select"]')
      expect((retention.element as HTMLSelectElement).value).toBe('45')
      expect(retention.text()).toContain('当前自定义 45 天')
      expect(retention.find('option[value="45"]').attributes()).toHaveProperty('disabled')
      expect(retention.findAll('option').map((option) => option.attributes('value')))
        .toEqual(['45', '7', '30', '90'])
    }

    wrapper.unmount()
    historyMocks.applyNativeHistoryMutation.mockClear()
    mount(App)
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenNthCalledWith(1, {
      upserts: [],
      deleteIds: [],
      policy: expectedPolicy,
    })
  })

  it('mounts storage management only inside manager settings and loads health plus exact stats', async () => {
    const wrapper = mount(App)
    await flushPromises()
    expect(wrapper.find('[data-testid="storage-manager"]').exists()).toBe(false)

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="storage-manager"]').exists()).toBe(false)

    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="storage-manager"]').exists()).toBe(true)
    expect(historyMocks.getNativeHistoryHealth).toHaveBeenCalled()
    expect(historyMocks.getNativeStorageStats).toHaveBeenCalled()
  })

  it('opens the executable-local data folder from storage settings and reports failures', async () => {
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="storage-open-directory"]').trigger('click')
    await flushPromises()
    expect(historyMocks.openNativeHistoryDataDirectory).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-testid="storage-status"]').text()).toContain('已打开数据目录')

    historyMocks.openNativeHistoryDataDirectory.mockResolvedValueOnce(false)
    await wrapper.get('[data-testid="locale-select"]').setValue('en-US')
    await wrapper.get('[data-testid="storage-open-directory"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="storage-status"]').text())
      .toContain('The data folder could not be opened')
  })

  it('keeps a custom native period current-only and changes it to a finite preset', async () => {
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      settingsVersion: 4,
      onboardingCompleted: true,
      historyPolicy: { maxRecords: 640, maxImageBytes: 201_326_592, retentionDays: 45 },
    }))
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')

    const retention = wrapper.get('[data-testid="retention-select"]')
    expect(retention.find('option[value="45"]').attributes()).toHaveProperty('disabled')
    expect(retention.findAll('option').map((option) => option.attributes('value')))
      .toEqual(['45', '7', '30', '90'])

    await retention.setValue('90')
    await flushPromises()

    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}')).toMatchObject({
      retentionDays: '90',
      historyPolicy: {
        maxRecords: Number.MAX_SAFE_INTEGER,
        maxImageBytes: 201_326_592,
        retentionDays: 90,
      },
    })
  })

  it('drains pending writes before opening a restore and rejects duplicate storage operations', async () => {
    const baseline = {
      id: 'drain-before-restore', kind: 'text', title: '待排空', content: 'pending', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [baseline], totalCount: 1 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    let finishDrain: ((result: { prunedIds: string[] }) => void) | undefined
    historyMocks.applyNativeHistoryMutation.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
      finishDrain = resolve
    }))
    await wrapper.get('[data-testid="manager-pin-drain-before-restore"]').trigger('click')
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="storage-prepare-restore"]').trigger('click')
    await wrapper.get('[data-testid="storage-backup"]').trigger('click')
    await flushPromises()

    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledOnce()
    expect(historyMocks.prepareNativeHistoryRestore).not.toHaveBeenCalled()
    expect(historyMocks.createNativeHistoryBackup).not.toHaveBeenCalled()

    finishDrain?.({ prunedIds: [] })
    await flushPromises()
    expect(historyMocks.prepareNativeHistoryRestore).toHaveBeenCalledOnce()
    expect(historyMocks.createNativeHistoryBackup).not.toHaveBeenCalled()
  })

  it('commits restore atomically, adopts all policy fields, ignores stale pages, and replays frozen captures', async () => {
    vi.useFakeTimers()
    const token = 'a'.repeat(64)
    const baseline = {
      id: 'baseline-before-restore', kind: 'text', title: '恢复前基线', content: 'baseline', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false,
    }
    const stale = {
      id: 'stale-page', kind: 'text', title: '过期查询结果', content: 'stale', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:01:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false,
    }
    const restored = {
      id: 'restored-row', kind: 'text', title: '备份恢复结果', content: 'restored', sourceApp: 'Backup',
      copiedAt: '2026-07-19T11:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false,
    }
    let finishStaleQuery: ((page: { items: typeof stale[]; totalCount: number }) => void) | undefined
    let restoreCommitted = false
    historyMocks.queryNativeHistory.mockReset().mockImplementation(async (query) => {
      if (query.text === 'stale') {
        return new Promise((resolve) => { finishStaleQuery = resolve })
      }
      return restoreCommitted
        ? { items: [restored], totalCount: 1 }
        : { items: [baseline], totalCount: 1 }
    })
    historyMocks.prepareNativeHistoryRestore.mockResolvedValueOnce({
      status: 'prepared', token, currentCount: 1, incomingCount: 1, schemaVersion: 9,
    })
    const restoredStats = {
      ...defaultStorageStats,
      recordCount: 1,
      logicalBytes: 42,
      oldestCopiedAt: restored.copiedAt,
      newestCopiedAt: restored.copiedAt,
      maxRecords: 900,
      maxImageBytes: 536_870_912,
      retentionDays: 90,
    }
    let finishCommit: ((result: Record<string, unknown>) => void) | undefined
    historyMocks.commitNativeHistoryRestore.mockImplementationOnce(() => new Promise((resolve) => {
      finishCommit = (result) => {
        restoreCommitted = true
        resolve(result)
      }
    }))
    const restoreResult = {
        status: 'restored', importedCount: 1, schemaVersion: 9,
        policy: { maxRecords: 900, maxImageBytes: 536_870_912, retentionDays: 90 },
        stats: restoredStats,
    }
    historyMocks.getNativeStorageStats.mockImplementation(async () => (
      restoreCommitted ? restoredStats : defaultStorageStats
    ))
    let capture: ((payload: { kind: 'text'; content: string; capturedAt: string; sourceApp?: string }) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="manager-search-input"]').setValue('stale')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()
    expect(finishStaleQuery).toBeTypeOf('function')

    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="storage-prepare-restore"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="storage-restore-confirmation"]').exists()).toBe(true)

    await wrapper.get('[data-testid="storage-commit-restore"]').trigger('click')
    await flushPromises()
    expect(finishCommit).toBeTypeOf('function')

    capture?.({
      kind: 'text', content: '恢复期间捕获一', capturedAt: '2026-07-19T11:01:00.000Z', sourceApp: 'Notepad',
    })
    capture?.({
      kind: 'text', content: '恢复期间捕获二', capturedAt: '2026-07-19T11:02:00.000Z', sourceApp: 'Notepad',
    })
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation.mock.calls.some(([mutation]) => (
      mutation.upserts?.some((item: { content?: string }) => item.content === '恢复期间捕获一')
      || mutation.upserts?.some((item: { content?: string }) => item.content === '恢复期间捕获二')
    ))).toBe(false)

    finishCommit?.(restoreResult)
    await flushPromises()
    finishStaleQuery?.({ items: [stale], totalCount: 1 })
    await flushPromises()

    expect(historyMocks.commitNativeHistoryRestore).toHaveBeenCalledWith(token)
    expect(ocrMocks.invalidateNativeClipboardOcr).toHaveBeenCalledOnce()
    expect(ocrMocks.invalidateNativeClipboardOcr.mock.invocationCallOrder[0])
      .toBeLessThan(historyMocks.commitNativeHistoryRestore.mock.invocationCallOrder[0])
    const replayMutations = historyMocks.applyNativeHistoryMutation.mock.calls.filter(([mutation]) => (
      mutation.upserts?.some((item: { content?: string }) => item.content === '恢复期间捕获一')
      || mutation.upserts?.some((item: { content?: string }) => item.content === '恢复期间捕获二')
    ))
    expect(replayMutations).toHaveLength(1)
    expect(replayMutations[0][0]).toEqual(expect.objectContaining({
      upserts: expect.arrayContaining([
        expect.objectContaining({ content: '恢复期间捕获一' }),
        expect.objectContaining({ content: '恢复期间捕获二' }),
      ]),
      policy: {
        maxRecords: Number.MAX_SAFE_INTEGER,
        maxImageBytes: 536_870_912,
        retentionDays: 90,
      },
    }))
    const stored = JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}')
    expect(stored.historyPolicy).toEqual({
      maxRecords: Number.MAX_SAFE_INTEGER,
      maxImageBytes: 536_870_912,
      retentionDays: 90,
    })
    expect(wrapper.text()).not.toContain('过期查询结果')
    expect(historyMocks.getNativeHistoryHealth).toHaveBeenCalled()
    expect(historyMocks.getNativeStorageStats).toHaveBeenCalled()

    const queryCountBeforeLeavingSettings = historyMocks.queryNativeHistory.mock.calls.length
    await wrapper.get('[data-testid="library-section-all"]').trigger('click')
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls.length)
      .toBeGreaterThanOrEqual(queryCountBeforeLeavingSettings + 1)
  })

  it('does not start restore when the native OCR lifecycle cannot be invalidated', async () => {
    const token = 'c'.repeat(64)
    historyMocks.prepareNativeHistoryRestore.mockResolvedValueOnce({
      status: 'prepared', token, currentCount: 1, incomingCount: 1, schemaVersion: 9,
    })
    ocrMocks.invalidateNativeClipboardOcr.mockResolvedValueOnce(false)

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="storage-prepare-restore"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="storage-commit-restore"]').trigger('click')
    await flushPromises()

    expect(ocrMocks.invalidateNativeClipboardOcr).toHaveBeenCalledOnce()
    expect(historyMocks.commitNativeHistoryRestore).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="storage-restore-confirmation"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('无法安全停止旧 OCR 任务')
  })

  it('fails closed when history changes after prepare and preserves the visible baseline plus old policy', async () => {
    const token = 'b'.repeat(64)
    const baseline = {
      id: 'baseline-on-failure', kind: 'text', title: '失败后仍保留', content: 'baseline', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, searchTerms: [], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [baseline], totalCount: 1 })
    historyMocks.prepareNativeHistoryRestore.mockResolvedValueOnce({
      status: 'prepared', token, currentCount: 1, incomingCount: 3, schemaVersion: 9,
    })
    historyMocks.commitNativeHistoryRestore.mockResolvedValueOnce(null)
    let capture: ((payload: { kind: 'text'; content: string; capturedAt: string; sourceApp?: string }) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="storage-prepare-restore"]').trigger('click')
    await flushPromises()
    capture?.({ kind: 'text', content: '失败期间捕获', capturedAt: '2026-07-19T10:02:00.000Z', sourceApp: 'Notepad' })
    await flushPromises()
    const interveningWrite = historyMocks.applyNativeHistoryMutation.mock.calls.find(([mutation]) => (
      mutation.upserts?.some((item: { content?: string }) => item.content === '失败期间捕获'
      )
    ))
    expect(interveningWrite).toBeDefined()

    await wrapper.get('[data-testid="storage-commit-restore"]').trigger('click')
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith(expect.objectContaining({
      upserts: [expect.objectContaining({ content: '失败期间捕获' })],
      policy: { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 30 },
    }))
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}').historyPolicy).toEqual({
      maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 30,
    })
    expect(wrapper.find('[data-testid="storage-restore-confirmation"]').exists()).toBe(false)

    await wrapper.get('[data-testid="library-section-all"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('失败后仍保留')
  })

  it('always releases storage busy state when a deferred capture cannot be reconstructed', async () => {
    let capture: ((payload: unknown) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementation(async (callback) => {
      capture = callback
      return () => undefined
    })
    let finishBackup: ((result: { status: 'saved' }) => void) | undefined
    historyMocks.createNativeHistoryBackup.mockImplementationOnce(() => new Promise((resolve) => {
      finishBackup = resolve
    }))

    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="storage-backup"]').trigger('click')
    await flushPromises()
    expect(wrapper.get<HTMLButtonElement>('[data-testid="storage-backup"]').element.disabled).toBe(true)

    capture?.(null)
    finishBackup?.({ status: 'saved' })
    await flushPromises()

    expect(wrapper.get<HTMLButtonElement>('[data-testid="storage-backup"]').element.disabled).toBe(false)
    expect(wrapper.get('[data-testid="storage-status"]').text()).toContain('稍后重试')
    historyMocks.getNativeStorageStats.mockClear()
    await wrapper.get('[data-testid="storage-refresh"]').trigger('click')
    await flushPromises()
    expect(historyMocks.getNativeStorageStats).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('keeps collection management in the manager and performs create, rename, filter, and delete', async () => {
    const work = {
      id: 'collection-work',
      name: '工作',
      createdAt: '2026-07-19T10:00:00.000Z',
      updatedAt: '2026-07-19T10:00:00.000Z',
      sortOrder: 0,
    }
    const renamed = { ...work, name: '项目', updatedAt: '2026-07-19T10:01:00.000Z' }
    const personal = {
      id: 'collection-personal',
      name: '个人',
      createdAt: '2026-07-19T10:02:00.000Z',
      updatedAt: '2026-07-19T10:02:00.000Z',
      sortOrder: 1,
    }
    historyMocks.listNativeHistoryCollections.mockResolvedValueOnce([work])
    historyMocks.createNativeHistoryCollection.mockResolvedValueOnce(personal)
    historyMocks.renameNativeHistoryCollection.mockResolvedValueOnce(renamed)
    historyMocks.deleteNativeHistoryCollection.mockResolvedValueOnce({ affectedCount: 2 })

    const wrapper = mount(App)
    await flushPromises()

    expect(wrapper.find('[data-testid="manager-collections"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="new-snippet"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manager-bulk-toolbar"]').exists()).toBe(false)

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="manager-collections"]').text()).toContain('工作')
    expect(wrapper.get('[data-testid="new-snippet"]').classes()).toContain('manager-primary-action')

    await wrapper.get('[data-testid="manager-collection-collection-work"]').trigger('click')
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith(expect.objectContaining({
      collection: { mode: 'collection', id: 'collection-work' },
    }))

    await wrapper.get('[data-testid="manager-create-collection"]').trigger('click')
    await wrapper.get('[data-testid="manager-collection-name"]').setValue('  个人  ')
    await wrapper.get('[data-testid="manager-save-collection"]').trigger('click')
    await flushPromises()
    expect(historyMocks.createNativeHistoryCollection).toHaveBeenCalledWith('个人')
    expect(wrapper.get('[data-testid="manager-collections"]').text()).toContain('个人')

    await wrapper.get('[data-testid="manager-rename-collection-collection-work"]').trigger('click')
    await wrapper.get('[data-testid="manager-collection-name"]').setValue(' 项目 ')
    await wrapper.get('[data-testid="manager-save-collection"]').trigger('click')
    await flushPromises()
    expect(historyMocks.renameNativeHistoryCollection).toHaveBeenCalledWith('collection-work', '项目')
    expect(wrapper.get('[data-testid="manager-collections"]').text()).toContain('项目')

    await wrapper.get('[data-testid="manager-delete-collection-collection-work"]').trigger('click')
    expect(wrapper.get('[data-testid="manager-collection-delete-confirmation"]').text()).toContain('未归类')
    await wrapper.get('[data-testid="manager-confirm-delete-collection"]').trigger('click')
    await flushPromises()
    expect(historyMocks.deleteNativeHistoryCollection).toHaveBeenCalledWith('collection-work')
    expect(wrapper.get('[data-testid="manager-collection-unfiled"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('[data-testid="manager-collections"]').text()).not.toContain('项目')
  })

  it('uses one useful manager summary instead of repeating generated titles', async () => {
    const copiedAt = '2026-07-22T00:00:00.000Z'
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({
      items: [
        {
          id: 'repeated', kind: 'text', title: '建议优化排版',
          content: '建议优化排版，将默认显示行数调整为两行，以提升信息密度',
          sourceApp: 'Chrome', copiedAt, pinned: false, searchTerms: [], payloadLoaded: false,
        },
        {
          id: 'snippet', kind: 'text', title: '常用地址', content: '上海市浦东新区',
          sourceApp: 'QuickPaste', copiedAt, pinned: true, permanent: true,
          searchTerms: [], payloadLoaded: false,
        },
        {
          id: 'image', kind: 'image', title: '剪贴板图片 · 1400 × 1013', content: '图片数据',
          sourceApp: 'Snipping Tool', copiedAt, pinned: false, searchTerms: [], payloadLoaded: false,
        },
        {
          id: 'link', kind: 'link', title: 'example.com/docs', content: 'https://example.com/docs',
          sourceApp: 'Edge', copiedAt, pinned: false, searchTerms: [], payloadLoaded: false,
        },
        {
          id: 'files', kind: 'file', title: '2 个文件', content: 'first.txt\nsecond.txt',
          files: [
            { path: 'C:\\Fixtures\\first.txt', name: 'first.txt', directory: false, exists: true },
            { path: 'C:\\Fixtures\\second.txt', name: 'second.txt', directory: false, exists: true },
          ],
          sourceApp: 'Explorer', copiedAt, pinned: false, searchTerms: [], payloadLoaded: false,
        },
      ],
      totalCount: 5,
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-manager-clip-id="repeated"] .manager-summary-text').text())
      .toBe('建议优化排版，将默认显示行数调整为两行，以提升信息密度')
    expect(wrapper.get('[data-manager-clip-id="snippet"] .manager-summary-text').text())
      .toBe('常用地址 · 上海市浦东新区')
    expect(wrapper.get('[data-manager-clip-id="image"] .manager-summary-text').text())
      .toBe('剪贴板图片 · 1400 × 1013')
    expect(wrapper.get('[data-manager-clip-id="link"] .manager-summary-text').text())
      .toBe('https://example.com/docs')
    expect(wrapper.get('[data-manager-clip-id="files"] .manager-summary-text').text())
      .toContain('2 个文件 · first.txt')
    expect(wrapper.findAll('.manager-title-text')).toHaveLength(0)
    expect(wrapper.get('[data-manager-clip-id="repeated"]').find('p').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows a title-only manager search match in the unified summary', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({
      items: [{
        id: 'named', kind: 'text', title: '专用标题', content: '正文没有查询词', sourceApp: 'QuickPaste',
        copiedAt: '2026-07-22T00:00:00.000Z', pinned: true, permanent: true,
        searchTerms: [], payloadLoaded: false,
      }],
      totalCount: 1,
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="manager-search-input"]').setValue('专用标题')
    await vi.advanceTimersByTimeAsync(120)
    await flushPromises()

    const summary = wrapper.get('[data-manager-clip-id="named"] .manager-summary-text')
    expect(summary.text()).toBe('专用标题')
    expect(summary.get('mark.search-highlight').text()).toBe('专用标题')
    wrapper.unmount()
  })

  it('keeps manager focus separate from a frozen all-matching selection and preserves failure state', async () => {
    vi.useFakeTimers()
    const newest = {
      id: 'selection-newest', kind: 'text', title: '最新', content: 'new', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:02:00.000Z', pinned: false, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    const older = {
      id: 'selection-older', kind: 'code', title: '较早', content: 'old', sourceApp: 'IDE',
      copiedAt: '2026-07-19T10:01:00.000Z', pinned: true, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({
      items: [newest, older],
      totalCount: 10_000,
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    const list = wrapper.get('.manager-list')
    const first = wrapper.get('[data-manager-clip-id="selection-newest"]')
    const second = wrapper.get('[data-manager-clip-id="selection-older"]')
    expect(list.attributes('role')).toBe('list')
    expect(list.attributes('aria-multiselectable')).toBeUndefined()
    expect(first.attributes('role')).toBe('listitem')
    expect(first.attributes('aria-selected')).toBeUndefined()
    expect(wrapper.get('[data-testid="manager-select-selection-newest"]').attributes('aria-label')).toContain('最新')
    expect((wrapper.get('[data-testid="manager-select-selection-newest"]').element as HTMLInputElement).checked).toBe(false)

    const composingSpace = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ' })
    Object.defineProperty(composingSpace, 'isComposing', { value: true })
    first.element.dispatchEvent(composingSpace)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')

    const search = wrapper.get('[data-testid="manager-search-input"]')
    const nativeInputSelectAll = new KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, key: 'a', ctrlKey: true,
    })
    search.element.dispatchEvent(nativeInputSelectAll)
    expect(nativeInputSelectAll.defaultPrevented).toBe(false)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')

    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    list.element.append(editable)
    const nativeEditableSelectAll = new KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, key: 'a', ctrlKey: true,
    })
    editable.dispatchEvent(nativeEditableSelectAll)
    expect(nativeEditableSelectAll.defaultPrevented).toBe(false)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')
    editable.remove()

    await first.trigger('focus')
    await first.trigger('keydown', { key: ' ' })
    expect((wrapper.get('[data-testid="manager-select-selection-newest"]').element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('1')

    await second.trigger('focus')
    await second.trigger('keydown', { key: ' ', shiftKey: true })
    expect((wrapper.get('[data-testid="manager-select-selection-newest"]').element as HTMLInputElement).checked).toBe(true)
    expect((wrapper.get('[data-testid="manager-select-selection-older"]').element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('2')

    await wrapper.get('[data-testid="manager-select-selection-older"]').setValue(false)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('1')

    await first.trigger('focus')
    await first.trigger('keydown', { key: 'a', ctrlKey: true })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('10000')
    await first.trigger('keydown', { key: ' ' })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('9999')

    historyMocks.applyNativeHistoryBatch.mockReset().mockResolvedValueOnce(null)
    await wrapper.get('[data-testid="manager-pin"]').trigger('click')
    await flushPromises()
    expect(historyMocks.applyNativeHistoryBatch).toHaveBeenCalledWith({
      mode: 'query',
      query: {
        text: '', kinds: [], sourceApps: [], collection: { mode: 'any' },
      },
      upperBound: { copiedAt: newest.copiedAt, id: newest.id },
      excludedIds: [newest.id],
    }, { type: 'setPinned', pinned: true })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('9999')
    expect(document.activeElement).toBe(first.element)

    await search.setValue('仍保留')
    await first.trigger('keydown', { key: ' ' })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')
    await vi.advanceTimersByTimeAsync(125)
    await flushPromises()
    await first.trigger('focus')
    await first.trigger('keydown', { key: ' ' })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('1')
    await first.trigger('keydown', { key: 'Escape' })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')
    expect((search.element as HTMLInputElement).value).toBe('仍保留')
    await first.trigger('keydown', { key: 'Escape' })
    expect((search.element as HTMLInputElement).value).toBe('')
    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(true)
    await first.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('closes a successful batch-delete confirmation and focuses the surviving visual position', async () => {
    const first = {
      id: 'batch-delete-first', kind: 'text', title: '第一条', content: 'first', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:02:00.000Z', pinned: false, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    const second = {
      id: 'batch-delete-second', kind: 'text', title: '第二条', content: 'second', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:01:00.000Z', pinned: false, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    let deleted = false
    historyMocks.queryNativeHistory.mockReset().mockImplementation(async () => ({
      items: deleted ? [second] : [first, second],
      totalCount: deleted ? 1 : 2,
    }))
    historyMocks.applyNativeHistoryBatch.mockReset().mockImplementation(async () => {
      deleted = true
      return { matchedCount: 1, changedCount: 1, deletedCount: 1, prunedIds: [] }
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    const row = wrapper.get('[data-manager-clip-id="batch-delete-first"]')
    await row.trigger('focus')
    await row.trigger('keydown', { key: ' ' })
    await wrapper.get('[data-testid="manager-delete"]').trigger('click')
    expect(wrapper.find('[data-testid="manager-delete-confirmation"]').exists()).toBe(true)

    await wrapper.get('[data-testid="manager-confirm-delete"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="manager-delete-confirmation"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')
    expect(wrapper.find('[data-manager-clip-id="batch-delete-first"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-manager-clip-id="batch-delete-second"]').element)
    wrapper.unmount()
  })

  it('clears manager selection and focuses search when the last row is deleted from its menu', async () => {
    const clip = {
      id: 'single-selected-delete', kind: 'text', title: '待删除', content: 'ordinary', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [clip], totalCount: 1 })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    const row = wrapper.get('[data-manager-clip-id="single-selected-delete"]')
    await row.trigger('focus')
    await row.trigger('keydown', { key: ' ' })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('1')

    await row.trigger('contextmenu', { clientX: 120, clientY: 90 })
    await wrapper.get('[data-testid="context-delete"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('0')
    expect(wrapper.find('[data-manager-clip-id="single-selected-delete"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="manager-search-input"]').element)
    expect(historyMocks.applyNativeHistoryBatch).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('flushes a pending row mutation before one native batch and its canonical requery', async () => {
    const clip = {
      id: 'batch-order', kind: 'text', title: '顺序', content: 'order', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [clip], totalCount: 1 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(historyMocks.queryNativeHistory).toHaveBeenCalled())
    await flushPromises()

    const order: string[] = []
    let finishFlush: ((value: { prunedIds: string[] }) => void) | undefined
    historyMocks.applyNativeHistoryMutation.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
      order.push('flush')
      finishFlush = resolve
    }))
    historyMocks.applyNativeHistoryBatch.mockReset().mockImplementationOnce(async () => {
      order.push('batch')
      return { matchedCount: 1, changedCount: 1, deletedCount: 0, prunedIds: [] }
    })
    historyMocks.queryNativeHistory.mockClear()

    await wrapper.get('[data-testid="manager-pin-batch-order"]').trigger('click')
    await wrapper.get('[data-manager-clip-id="batch-order"]').trigger('focus')
    await wrapper.get('[data-manager-clip-id="batch-order"]').trigger('keydown', { key: ' ' })
    await wrapper.get('[data-testid="manager-unpin"]').trigger('click')
    await flushPromises()
    expect(order).toEqual(['flush'])
    expect(historyMocks.applyNativeHistoryBatch).not.toHaveBeenCalled()
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()

    finishFlush?.({ prunedIds: [] })
    await flushPromises()
    expect(order).toEqual(['flush', 'batch'])
    expect(historyMocks.applyNativeHistoryBatch).toHaveBeenCalledOnce()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledOnce()
  })

  it('does not let an operation refresh overwrite a newer manager query', async () => {
    const baseline = {
      id: 'operation-baseline', kind: 'text', title: '初始结果', content: 'base', sourceApp: 'Editor',
      copiedAt: '2026-07-19T10:00:00.000Z', pinned: false, permanent: false,
      searchTerms: [], payloadLoaded: false,
    }
    const stale = { ...baseline, id: 'operation-stale', title: '过期操作结果' }
    const latest = { ...baseline, id: 'operation-latest', title: '最新查询结果' }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [baseline], totalCount: 1 })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    let finishBatch: ((value: { matchedCount: number; changedCount: number; deletedCount: number; prunedIds: string[] }) => void) | undefined
    let finishStaleRefresh: ((value: { items: typeof stale[]; totalCount: number }) => void) | undefined
    historyMocks.applyNativeHistoryBatch.mockReset().mockImplementationOnce(() => new Promise((resolve) => {
      finishBatch = resolve
    }))
    historyMocks.queryNativeHistory.mockReset().mockImplementation((query) => {
      if (query.text === 'older query') {
        return new Promise((resolve) => { finishStaleRefresh = resolve })
      }
      if (query.text === 'latest query') return Promise.resolve({ items: [latest], totalCount: 1 })
      return Promise.resolve({ items: [baseline], totalCount: 1 })
    })

    const row = wrapper.get('[data-manager-clip-id="operation-baseline"]')
    await row.trigger('focus')
    await row.trigger('keydown', { key: ' ' })
    await wrapper.get('[data-testid="manager-pin"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="manager-search-input"]').setValue('older query')
    finishBatch?.({ matchedCount: 1, changedCount: 1, deletedCount: 0, prunedIds: [] })
    await flushPromises()
    expect(finishStaleRefresh).toBeTypeOf('function')

    await wrapper.get('[data-testid="manager-search-input"]').setValue('latest query')
    finishStaleRefresh?.({ items: [stale], totalCount: 1 })
    await flushPromises()
    expect(wrapper.text()).toContain('最新查询结果')
    expect(wrapper.text()).not.toContain('过期操作结果')
  })

  it('preserves snippet drafts after failure and resets consecutive create sessions', async () => {
    const permanent = {
      id: 'permanent-snippet', kind: 'text', title: '常用地址', content: '上海市', sourceApp: 'QuickPaste',
      copiedAt: '2026-07-19T10:00:00.000Z', updatedAt: '2026-07-19T10:01:00.000Z',
      pinned: true, permanent: true, formats: ['text'], searchTerms: [], payloadLoaded: false,
    }
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [permanent], totalCount: 1 })
    historyMocks.loadNativeClipPayload.mockResolvedValue({
      status: 'loaded', item: { ...permanent, searchTerms: ['上海市'], payloadLoaded: true },
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="new-snippet"]').trigger('click')
    await wrapper.get('[data-testid="snippet-title"]').setValue(' 临时片段 ')
    await wrapper.get('[data-testid="snippet-content"]').setValue('保留正文')
    await wrapper.get('[data-testid="snippet-save"]').trigger('click')
    await flushPromises()
    expect(historyMocks.saveNativeHistorySnippet).toHaveBeenCalledWith({
      title: '临时片段', content: '保留正文', kind: 'text',
    })
    expect(wrapper.find('[data-testid="snippet-editor"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="snippet-content"]').element as HTMLTextAreaElement).value).toBe('保留正文')

    await wrapper.get('[data-testid="snippet-cancel"]').trigger('click')
    await wrapper.get('[data-testid="new-snippet"]').trigger('click')
    expect((wrapper.get('[data-testid="snippet-title"]').element as HTMLInputElement).value).toBe('')
    expect((wrapper.get('[data-testid="snippet-content"]').element as HTMLTextAreaElement).value).toBe('')
    await wrapper.get('[data-testid="snippet-cancel"]').trigger('click')

    await wrapper.get('[data-testid="manager-edit-snippet-permanent-snippet"]').trigger('click')
    await flushPromises()
    expect(historyMocks.loadNativeClipPayload).toHaveBeenCalledWith('permanent-snippet')
    expect((wrapper.get('[data-testid="snippet-title"]').element as HTMLInputElement).value).toBe('常用地址')
    expect((wrapper.get('[data-testid="snippet-content"]').element as HTMLTextAreaElement).value).toBe('上海市')
    historyMocks.saveNativeHistorySnippet.mockResolvedValueOnce({
      ...permanent,
      title: '常用地址（更新）',
      content: '北京市',
      updatedAt: '2026-07-19T10:03:00.000Z',
      searchTerms: ['北京市'],
      payloadLoaded: true,
    })
    await wrapper.get('[data-testid="snippet-title"]').setValue('常用地址（更新）')
    await wrapper.get('[data-testid="snippet-content"]').setValue('北京市')
    await wrapper.get('[data-testid="snippet-save"]').trigger('click')
    await flushPromises()
    expect(historyMocks.saveNativeHistorySnippet).toHaveBeenLastCalledWith({
      id: 'permanent-snippet', title: '常用地址（更新）', content: '北京市', kind: 'text',
    })
    expect(wrapper.find('[data-testid="snippet-editor"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('reuses shared native thumbnails across preview toggle and view switches, and clears cache on ordinary clear', async () => {
    const thumbnail = 'data:image/png;base64,dGh1bWJuYWls'
    legacyHistory = [pendingOcrImage('cached-thumb', 'f'.repeat(64))]
    historyMocks.loadNativeClipThumbnail.mockResolvedValue(thumbnail)

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    expect(historyMocks.loadNativeClipThumbnail).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-clip-id="cached-thumb"] .kind-icon img').attributes('src')).toBe(thumbnail)

    await wrapper.get('[data-testid="preview-clip-cached-thumb"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await flushPromises()
    expect(historyMocks.loadNativeClipThumbnail).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-clip-id="cached-thumb"] .kind-icon img').attributes('src')).toBe(thumbnail)

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(historyMocks.loadNativeClipThumbnail).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-manager-clip-id="cached-thumb"] .kind-icon img').attributes('src')).toBe(thumbnail)

    historyMocks.clearNativeOrdinaryHistory.mockResolvedValueOnce(1)
    await wrapper.get('[data-testid="clear-history"]').trigger('click')
    await wrapper.get('[data-testid="confirm-clear-history"]').trigger('click')
    await flushPromises()
    expect(getCachedClipThumbnail('cached-thumb', 'f'.repeat(64))).toBeUndefined()

    await wrapper.get('.back-button').trigger('click')
    await flushPromises()
    expect(historyMocks.loadNativeClipThumbnail).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('flushes a debounced or in-flight native search before Enter or Alt+1 paste and never pastes a stale clip', async () => {
    vi.useFakeTimers()
    const staleClip = {
      id: 'stale-top', kind: 'text', title: '旧列表第一条', content: 'stale top content', sourceApp: 'Notepad',
      copiedAt: '2026-07-24T03:59:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
    }
    const targetClip = {
      id: 'nginx-clip', kind: 'text', title: 'nginx 配置', content: 'nginx reload command', sourceApp: 'Terminal',
      copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
    }
    legacyHistory = [staleClip, targetClip]
    clipboardMocks.pasteText.mockResolvedValue({ copied: true, pasted: true, requiresElevation: false, panelHidden: false })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()

    // Type query and immediately press Enter before 120ms debounce expires.
    await search.setValue('nginx')
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    expect(clipboardMocks.pasteText).toHaveBeenCalledTimes(1)
    expect(clipboardMocks.pasteText).toHaveBeenCalledWith('nginx reload command')

    // Type unmatched query and immediately press Alt+1 before debounce expires -> must abort instead of pasting stale item.
    clipboardMocks.pasteText.mockClear()
    await search.setValue('no-such-match-xyz')
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: '1', altKey: true, bubbles: true, cancelable: true }))
    await flushPromises()

    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(wrapper.get('.feedback-toast').text()).toContain('没有找到相关内容')
    wrapper.unmount()
  })

  it('uses the settled result for Ctrl+C and never copies an older row on a miss', async () => {
    vi.useFakeTimers()
    legacyHistory = ['older', 'target'].map((text, i) => ({
      id: text, kind: 'text', title: text, content: text, sourceApp: 'Editor',
      copiedAt: `2026-07-24T0${3 - i}:00:00.000Z`, pinned: false, formats: ['text'], searchTerms: [],
    }))
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    for (const text of ['unmatched', 'target']) {
      await search.setValue(text)
      search.element.setSelectionRange(1, 1)
      await search.trigger('keydown', { key: 'c', ctrlKey: true })
      await flushPromises()
    }
    expect(clipboardMocks.copyText.mock.calls).toEqual([['target']])
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('keeps Shift+Delete from deleting an unseen result or the previous list while a search settles', async () => {
    vi.useFakeTimers()
    legacyHistory = ['older', 'target'].map((text, i) => ({
      id: text, kind: 'text', title: text, content: text, sourceApp: 'Editor',
      copiedAt: `2026-07-24T0${3 - i}:00:00.000Z`, pinned: false, formats: ['text'], searchTerms: [],
    }))
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    await search.setValue('target')
    await search.trigger('keydown', { key: 'Delete', shiftKey: true })
    await vi.advanceTimersByTimeAsync(500)
    await flushPromises()
    expect(legacyHistory.map((item) => item.id)).toEqual(['older', 'target'])
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(false)
    await search.trigger('keydown', { key: 'Delete', shiftKey: true })
    await flushPromises()
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)
  })

  it.each(['quick', 'library'])('does not append the previous cursor during a debounced %s search', async (view) => {
    vi.useFakeTimers()
    const row = {
      id: 'older', kind: 'text', title: 'older', content: 'older', sourceApp: 'Editor',
      copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
    }
    const cursor = encodeHistoryCursor(row.copiedAt, row.id)
    historyMocks.queryNativeHistory.mockImplementation(async (query) => !query.text
      ? { items: [row], totalCount: 2, nextCursor: cursor }
      : { items: [{ ...row, id: 'target', content: 'target', title: 'target' }], totalCount: 1 })
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    if (view === 'library') {
      await wrapper.get('[data-testid="open-library"]').trigger('click')
      await flushPromises()
    }
    const list = wrapper.get(view === 'quick' ? '.clip-list' : '.manager-list')
    historyMocks.queryNativeHistory.mockClear()
    await wrapper.get(view === 'quick' ? '[data-testid="search-input"]' : '[data-testid="manager-search-input"]').setValue('target')
    Object.defineProperties(list.element, {
      clientHeight: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 500 },
      scrollTop: { configurable: true, writable: true, value: 185 },
    })
    await list.trigger('scroll')
    await vi.advanceTimersByTimeAsync(125)
    await flushPromises()
    expect(historyMocks.queryNativeHistory.mock.calls.map(([query]) => [query.text, query.cursor])).toEqual([['target', undefined]])
    expect(wrapper.find('[data-clip-id="older"], [data-manager-clip-id="older"]').exists()).toBe(false)
  })

  it('preserves the first page cursor when a slow search is cleared before it returns', async () => {
    vi.useFakeTimers()
    const row = {
      id: 'first', kind: 'text', title: 'first', content: 'first', sourceApp: 'Editor',
      copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
    }
    const cursor = encodeHistoryCursor(row.copiedAt, row.id)
    const firstPage = { items: [row], nextCursor: cursor, totalCount: 2 }
    let finishSearch!: (page: { items: unknown[]; totalCount: number }) => void
    historyMocks.queryNativeHistory.mockImplementation((query) => {
      if (query.text) return new Promise((resolve) => { finishSearch = resolve })
      return Promise.resolve(query.cursor
        ? { items: [{ ...row, id: 'second', title: 'second' }], totalCount: 2 }
        : firstPage)
    })
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('slow')
    await vi.advanceTimersByTimeAsync(125)
    await search.setValue('')
    await flushPromises()
    finishSearch({ items: [], totalCount: 0 })
    await flushPromises()
    await wrapper.get('[data-testid="history-load-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-clip-id="first"]').exists()).toBe(true)
    expect(wrapper.find('[data-clip-id="second"]').exists()).toBe(true)
  })

  it('does not repeat manager row deletion or delete rows belonging to a pending filter', async () => {
    vi.useFakeTimers()
    legacyHistory = ['older', 'target'].map((text, i) => ({
      id: text, kind: 'text', title: text, content: text, sourceApp: 'Editor',
      copiedAt: `2026-07-24T0${3 - i}:00:00.000Z`, pinned: false, formats: ['text'], searchTerms: [],
    }))
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    const older = wrapper.get('[data-manager-clip-id="older"]')
    await older.trigger('keydown', { key: 'Delete', repeat: true })
    expect(wrapper.find('[data-manager-clip-id="older"]').exists()).toBe(true)
    await wrapper.get('[data-testid="manager-search-input"]').setValue('target')
    await older.trigger('keydown', { key: 'Delete' })
    await older.trigger('keydown', { key: 'Enter' })
    await older.trigger('keydown', { key: 'c', ctrlKey: true })
    await vi.advanceTimersByTimeAsync(500)
    await flushPromises()
    expect(legacyHistory.map((item) => item.id)).toEqual(['older', 'target'])
    expect(clipboardMocks.copyText).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('freezes quick list scroll, selection, and highlights while composing Chinese IME and shows loading indicator for slow searches', async () => {
    vi.useFakeTimers()
    legacyHistory = [
      {
        id: 'latin-top', kind: 'text', title: 'zhongwen config', content: 'zhongwen config', sourceApp: 'VSCode',
        copiedAt: '2026-07-24T03:59:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'chinese-second', kind: 'text', title: '中文记录', content: '中文记录内容', sourceApp: 'WeChat',
        copiedAt: '2026-07-24T03:58:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
    ]

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    // Move selection to second row and scroll down before starting IME composition.
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    const list = wrapper.get('.clip-list').element as HTMLElement
    list.scrollTop = 180

    await search.trigger('compositionstart')
    await search.setValue('zhongwen')
    await flushPromises()

    expect(wrapper.get('[data-clip-id="chinese-second"]').classes()).toContain('is-selected')
    expect(list.scrollTop).toBe(180)
    expect(wrapper.findAll('mark.search-highlight')).toHaveLength(0)

    let resolveSlowQuery: ((page: { items: unknown[]; totalCount: number }) => void) | undefined
    historyMocks.queryNativeHistory.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSlowQuery = resolve
    }))

    await search.setValue('中文')
    await search.trigger('compositionend')
    await flushPromises()
    expect(wrapper.find('[data-testid="quick-search-loading"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(120)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="quick-search-loading"]').exists()).toBe(true)

    resolveSlowQuery?.({
      items: [{
        id: 'chinese-second', kind: 'text', title: '中文记录', content: '中文记录内容', sourceApp: 'WeChat',
        copiedAt: '2026-07-24T03:58:00.000Z', pinned: false, formats: ['text'], searchTerms: [], payloadLoaded: false,
      }],
      totalCount: 1,
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="quick-search-loading"]').exists()).toBe(false)
    expect(wrapper.findAll('mark.search-highlight').map((node) => node.text())).toContain('中文')
    wrapper.unmount()
  })

  it('always requires confirmation when shortening native retention if database has older or unloaded ordinary records', async () => {
    legacyHistory = [{
      id: 'recent-only', kind: 'text', title: '今天的记录', content: 'today', sourceApp: 'Notepad',
      copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
    }]
    historyMocks.getNativeStorageStats.mockResolvedValue({
      ...defaultStorageStats,
      recordCount: 120,
      pinnedCount: 5,
      permanentCount: 3,
      oldestCopiedAt: '2026-06-01T00:00:00.000Z',
      newestCopiedAt: '2026-07-24T03:00:00.000Z',
      retentionDays: 90,
    })
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      historyPolicy: { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 90 },
    }))

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-settings"]').trigger('click')
    await flushPromises()

    historyMocks.applyNativeHistoryMutation.mockClear()
    const retention = wrapper.get('[data-testid="retention-select"]')
    await retention.setValue('7')
    await flushPromises()

    expect(wrapper.find('[data-testid="retention-change-dialog"]').exists()).toBe(true)
    const dialogText = wrapper.get('[data-testid="retention-change-dialog"]').text()
    expect(dialogText).toContain('所有已到期的普通记录')
    expect(dialogText).not.toContain('0 条')
    expect(historyMocks.applyNativeHistoryMutation).not.toHaveBeenCalled()

    await wrapper.get('[data-testid="confirm-retention-change"]').trigger('click')
    await flushPromises()
    expect(historyMocks.applyNativeHistoryMutation).toHaveBeenCalledWith({
      upserts: [],
      deleteIds: [],
      policy: expect.objectContaining({ retentionDays: 7 }),
    })
    wrapper.unmount()
  })

  it('parallelizes cold-start settings, shortcut, collections, and history loading while deduplicating storage stats', async () => {
    let resolvePortable: ((value: ReturnType<typeof normalizeStoredSettings>) => void) | undefined
    let resolveStartup: ((value: boolean) => void) | undefined
    let resolveCollections: ((value: []) => void) | undefined
    let resolveShortcut: ((value: boolean) => void) | undefined

    settingsMocks.loadPortableSettings.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePortable = resolve
    }))
    settingsMocks.getLaunchAtStartup.mockImplementationOnce(() => new Promise((resolve) => {
      resolveStartup = resolve
    }))
    historyMocks.listNativeHistoryCollections.mockImplementationOnce(() => new Promise((resolve) => {
      resolveCollections = resolve
    }))
    settingsMocks.setGlobalShortcut.mockImplementationOnce(() => new Promise((resolve) => {
      resolveShortcut = resolve
    }))
    historyMocks.getNativeStorageStats.mockResolvedValue({
      ...defaultStorageStats,
      recordCount: 1,
      oldestCopiedAt: '2026-07-24T03:00:00.000Z',
      newestCopiedAt: '2026-07-24T03:00:00.000Z',
      retentionDays: 30,
    })
    legacyHistory = [{
      id: 'startup-clip', kind: 'text', title: '冷启动首屏记录', content: 'fast startup', sourceApp: 'Notepad',
      copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
    }]

    const wrapper = mount(App)
    await flushPromises()

    // loadPortableSettings and getLaunchAtStartup start concurrently.
    expect(settingsMocks.loadPortableSettings).toHaveBeenCalledTimes(1)
    expect(settingsMocks.getLaunchAtStartup).toHaveBeenCalledTimes(1)

    resolvePortable?.(normalizeStoredSettings({ onboardingCompleted: true }))
    resolveStartup?.(true)
    await flushPromises()

    // First-screen history loads without waiting for slow collections or global shortcut registration.
    expect(wrapper.find('[data-testid="history-loading"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('冷启动首屏记录')
    // startupStorage is reused when policy sync prunes 0 items, so getNativeStorageStats is called once.
    expect(historyMocks.getNativeStorageStats).toHaveBeenCalledTimes(1)

    resolveCollections?.([])
    resolveShortcut?.(true)
    await flushPromises()
    wrapper.unmount()
  })

  it('auto-loads next native history page on bottom keyboard navigation and near-bottom scroll without duplicates', async () => {
    const validCursor = 'MTc1MjkxOTIwMDAwMApmaXJzdA=='
    const page1 = [
      {
        id: 'page-1-a', kind: 'text' as const, title: '第一页 A', content: 'a', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text' as const], searchTerms: [],
      },
      {
        id: 'page-1-b', kind: 'text' as const, title: '第一页 B', content: 'b', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T02:00:00.000Z', pinned: false, formats: ['text' as const], searchTerms: [],
      },
    ]
    const page2 = [
      {
        id: 'page-2-c', kind: 'text' as const, title: '第二页 C', content: 'c', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T01:00:00.000Z', pinned: false, formats: ['text' as const], searchTerms: [],
      },
    ]
    let resolvePage2: ((value: { items: typeof page2; totalCount: number; nextCursor?: string }) => void) | undefined
    historyMocks.queryNativeHistory.mockReset().mockImplementation((query) => {
      if (query.cursor === validCursor) {
        return new Promise((resolve) => { resolvePage2 = resolve })
      }
      return Promise.resolve({ items: page1, totalCount: 3, nextCursor: validCursor })
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await flushPromises()
    // Reaching bottom item triggers 1 load-more query; repeating while loading does not duplicate.
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }))
    const list = wrapper.get('.clip-list')
    Object.defineProperties(list.element, {
      clientHeight: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 500 },
      scrollTop: { configurable: true, writable: true, value: 180 },
    })
    await list.trigger('scroll')
    await flushPromises()

    const cursorCalls = historyMocks.queryNativeHistory.mock.calls.filter(([query]) => query.cursor === validCursor)
    expect(cursorCalls).toHaveLength(1)

    resolvePage2?.({ items: page2, totalCount: 3 })
    await flushPromises()
    expect(wrapper.find('[data-clip-id="page-2-c"]').exists()).toBe(true)

    // Switch to LibraryManager, apply a filter to reset pagination cursor, and verify passive near-bottom scroll auto-loads once.
    historyMocks.queryNativeHistory.mockClear()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="history-load-more"]').exists()).toBe(true)
    const managerList = wrapper.get('.manager-list')
    Object.defineProperties(managerList.element, {
      clientHeight: { configurable: true, value: 250 },
      scrollHeight: { configurable: true, value: 500 },
      scrollTop: { configurable: true, writable: true, value: 220 },
    })
    await managerList.trigger('scroll')
    await managerList.trigger('scroll')
    await flushPromises()
    const managerCursorCalls = historyMocks.queryNativeHistory.mock.calls.filter(([query]) => query.cursor === validCursor)
    expect(managerCursorCalls).toHaveLength(1)
    resolvePage2?.({ items: page2, totalCount: 3 })
    await flushPromises()
    wrapper.unmount()
  })

  it('supports Shift+Click range checkbox selection, syncs bulk delete modal inertness, guards collection IME, and restores quick focus after native permanent delete', async () => {
    legacyHistory = [
      {
        id: 'row-1', kind: 'text', title: '永久片段一', content: 'one', sourceApp: 'QuickPaste',
        copiedAt: '2026-07-24T04:00:00.000Z', pinned: false, permanent: true, formats: ['text'], searchTerms: [],
      },
      {
        id: 'row-2', kind: 'text', title: '记录二', content: 'two', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'row-3', kind: 'text', title: '记录三', content: 'three', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T02:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'row-4', kind: 'text', title: '记录四', content: 'four', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T01:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
    ]

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    // Native permanent snippet delete from QuickPanel restores focus to QuickPanel row.
    const quickRow1 = wrapper.get('[data-clip-id="row-1"] .clip-primary').element as HTMLElement
    quickRow1.focus()
    quickRow1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-permanent-delete-confirmation"]').exists()).toBe(true)
    historyMocks.applyNativeHistoryBatch.mockImplementationOnce(async () => {
      legacyHistory = (legacyHistory ?? []).filter((clip) => clip.id !== 'row-1')
      return { matchedCount: 1, changedCount: 1, deletedCount: 1, prunedIds: [] }
    })
    await wrapper.get('[data-testid="manager-confirm-delete-permanent"]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-clip-id="row-2"] .clip-primary').element)

    // Switch to LibraryManager (remaining rows: row-2, row-3, row-4) and verify Shift+Click range, bulk delete modal inertness, and collection IME.
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    const row3 = wrapper.get('[data-manager-clip-id="row-3"]').element as HTMLElement
    const shiftMouseDown = new MouseEvent('mousedown', { shiftKey: true, bubbles: true, cancelable: true })
    row3.dispatchEvent(shiftMouseDown)
    expect(shiftMouseDown.defaultPrevented).toBe(true)

    const cb2 = wrapper.get<HTMLInputElement>('[data-testid="manager-select-row-2"]')
    const cb4 = wrapper.get<HTMLInputElement>('[data-testid="manager-select-row-4"]')
    await cb2.trigger('click')
    await cb4.trigger('click', { shiftKey: true })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('3')

    // Opening bulk delete confirmation marks library-view inert while keeping dialog outside library-view.
    await wrapper.get('[data-testid="manager-delete"]').trigger('click')
    await wrapper.vm.$nextTick()
    const library = wrapper.get('[data-testid="library-view"]')
    const confirmDialog = wrapper.get('[data-testid="manager-delete-confirmation"]')
    expect(library.attributes()).toHaveProperty('inert')
    expect(library.element.contains(confirmDialog.element)).toBe(false)

    // Clicking backdrop closes confirmation and clears inertness.
    await confirmDialog.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-delete-confirmation"]').exists()).toBe(false)
    expect(library.attributes()).not.toHaveProperty('inert')

    // Collection editor IME guard blocks submit/Escape during composition and resets on blur.
    await wrapper.get('[data-testid="manager-create-collection"]').trigger('click')
    await wrapper.vm.$nextTick()
    const nameInput = wrapper.get('[data-testid="manager-collection-name"]')
    await nameInput.setValue('工作')
    await nameInput.trigger('compositionstart')
    await wrapper.get('[data-testid="manager-collection-editor"]').trigger('submit')
    nameInput.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(historyMocks.createNativeHistoryCollection).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="manager-collection-editor"]').exists()).toBe(true)

    await nameInput.trigger('blur')
    nameInput.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-collection-editor"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps the sidebar all-history count fixed to the unfiltered total when filtering in native manager', async () => {
    legacyHistory = [
      {
        id: 'h-1', kind: 'text', title: '普通文本一', content: 'alpha', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T04:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'h-2', kind: 'text', title: '固定文本二', content: 'beta', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T03:00:00.000Z', pinned: true, formats: ['text'], searchTerms: [],
      },
      {
        id: 'h-3', kind: 'image', title: '截图三', content: '', imageUrl: 'data:image/png;base64,AAAA',
        sourceApp: 'SnippingTool', copiedAt: '2026-07-24T02:00:00.000Z', pinned: false, formats: ['image'], searchTerms: [],
      },
    ]

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('3')

    await wrapper.get('[data-testid="library-section-images"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="manager-results-status"]').text()).toContain('1')
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('3')

    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('3')

    // Deleting 1 item while filtered decrements the all-history count accurately.
    await wrapper.get('[data-testid="manager-delete-h-2"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('2')
    wrapper.unmount()
  })

  it('distinguishes impossible descriptors in query keys across Escape recovery, Enter paste, all-history count, and manager kind toggles', async () => {
    vi.useFakeTimers()
    legacyHistory = [
      {
        id: 'imp-1', kind: 'text', title: 'hello world', content: 'hello world content', sourceApp: 'Chrome',
        copiedAt: '2026-07-24T04:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'imp-2', kind: 'image', title: '截图记录', content: '', imageUrl: 'data:image/png;base64,AAAA',
        sourceApp: 'SnippingTool', copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['image'], searchTerms: [],
      },
    ]
    clipboardMocks.pasteText.mockResolvedValue({ copied: true, pasted: true, requiresElevation: false, panelHidden: false })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()

    // Scenario 1: @Chr hello settles impossible ([]) -> Escape strips @Chr leaving hello -> must re-query and show hello clip.
    await search.setValue('@Chr hello')
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    expect(wrapper.find('[data-clip-id="imp-1"]').exists()).toBe(false)

    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    expect((search.element as HTMLInputElement).value).toBe('hello')
    expect(wrapper.find('[data-clip-id="imp-1"]').exists()).toBe(true)

    // Scenario 2: From unfiltered state, typing @zzz and pressing Enter immediately settles impossible ([]) without pasting stale first clip.
    await search.setValue('')
    await flushPromises()
    expect(wrapper.find('[data-clip-id="imp-1"]').exists()).toBe(true)
    await search.setValue('@zzz')
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(wrapper.get('.feedback-toast').text()).toContain('没有找到相关内容')

    // Scenario 3: @foo bar -> backspace to @foo (impossible, text='') must NOT overwrite nativeAllHistoryCount to 0, and Escape restores full list.
    await search.setValue('@foo bar')
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    await search.setValue('@foo')
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    expect(wrapper.find('[data-clip-id="imp-1"]').exists()).toBe(false)

    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(wrapper.find('[data-clip-id="imp-1"]').exists()).toBe(true)
    expect(wrapper.find('[data-clip-id="imp-2"]').exists()).toBe(true)

    // Switch to LibraryManager -> all-history count is still 2 (not 0).
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('2')

    // Scenario 4: Manager "Images" section -> toggle kind "text" on (impossible []) -> toggle "text" off -> restores image list.
    await wrapper.get('[data-testid="library-section-images"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-manager-clip-id="imp-2"]').exists()).toBe(true)

    await wrapper.get('[data-testid="manager-kind-text"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-manager-clip-id="imp-2"]').exists()).toBe(false)

    await wrapper.get('[data-testid="manager-kind-text"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-manager-clip-id="imp-2"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('requires retention shortening confirmation when pinned and permanent overlap or stats are null, and syncs count and stats after confirm', async () => {
    legacyHistory = Array.from({ length: 5 }, (_, index) => ({
      id: `recent-item-${index + 1}`, kind: 'text', title: `今天的记录 ${index + 1}`, content: `today ${index + 1}`, sourceApp: 'Notepad',
      copiedAt: `2026-07-24T03:0${index}:00.000Z`, pinned: false, formats: ['text'], searchTerms: [],
    }))
    // Case A: recordCount=10, pinnedCount=5, permanentCount=5 -> pinned ∩ permanent can overlap, leaving up to 5 ordinary records.
    historyMocks.getNativeStorageStats.mockResolvedValue({
      ...defaultStorageStats,
      recordCount: 10,
      pinnedCount: 5,
      permanentCount: 5,
      oldestCopiedAt: '2026-06-01T00:00:00.000Z',
      newestCopiedAt: '2026-07-24T03:04:00.000Z',
      retentionDays: 90,
    })
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      historyPolicy: { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 90 },
    }))

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-settings"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('5')

    historyMocks.applyNativeHistoryMutation.mockClear()
    historyMocks.getNativeStorageStats.mockClear()
    await wrapper.get('[data-testid="retention-select"]').setValue('7')
    await flushPromises()
    expect(wrapper.find('[data-testid="retention-change-dialog"]').exists()).toBe(true)
    expect(historyMocks.applyNativeHistoryMutation).not.toHaveBeenCalled()

    // Confirming retention change in Settings deducts prunedIds from nativeAllHistoryCount and refreshes storage stats.
    historyMocks.applyNativeHistoryMutation.mockResolvedValueOnce({ prunedIds: ['old-1', 'old-2', 'old-3'] })
    await wrapper.get('[data-testid="confirm-retention-change"]').trigger('click')
    await flushPromises()
    expect(historyMocks.getNativeStorageStats).toHaveBeenCalled()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('2')
    wrapper.unmount()

    // Case B: stats === null with 1 expired item in current page must use native non-exact copy (not "1 条").
    legacyHistory = [
      {
        id: 'old-loaded', kind: 'text', title: '过期记录', content: 'old', sourceApp: 'Notepad',
        copiedAt: '2026-07-01T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
    ]
    historyMocks.getNativeStorageStats.mockResolvedValue(null)
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({
      onboardingCompleted: true,
      historyPolicy: { maxRecords: Number.MAX_SAFE_INTEGER, maxImageBytes: 268_435_456, retentionDays: 90 },
    }))

    const wrapperNullStats = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapperNullStats.get('[data-testid="open-settings"]').trigger('click')
    await flushPromises()

    await wrapperNullStats.get('[data-testid="retention-select"]').setValue('7')
    await flushPromises()
    const dialogText = wrapperNullStats.get('[data-testid="retention-change-dialog"]').text()
    expect(dialogText).toContain('所有已到期的普通记录')
    expect(dialogText).not.toContain('1 条')
    wrapperNullStats.unmount()
  })

  it('does not double-decrement sidebar all-history count when clearing ordinary history in unfiltered All History', async () => {
    const kept = Array.from({ length: 3 }, (_, index) => ({
      id: `kept-${index + 1}`, kind: 'text', title: `保留 ${index + 1}`, content: `kept ${index + 1}`, sourceApp: 'Notepad',
      copiedAt: `2026-07-24T04:0${index}:00.000Z`, pinned: true, formats: ['text'], searchTerms: [],
    }))
    const ordinary = Array.from({ length: 7 }, (_, index) => ({
      id: `ord-${index + 1}`, kind: 'text', title: `普通 ${index + 1}`, content: `ord ${index + 1}`, sourceApp: 'Notepad',
      copiedAt: `2026-07-24T03:0${index}:00.000Z`, pinned: false, formats: ['text'], searchTerms: [],
    }))
    legacyHistory = [...kept, ...ordinary]
    historyMocks.clearNativeOrdinaryHistory.mockImplementationOnce(async () => {
      legacyHistory = kept
      return 7
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('10')

    await wrapper.get('[data-testid="clear-history"]').trigger('click')
    await wrapper.get('[data-testid="confirm-clear-history"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('3')
    wrapper.unmount()
  })

  it('keeps checkbox checked state synced on Shift+Click of an already-checked row and renders bulk delete error inside the modal', async () => {
    legacyHistory = [
      {
        id: 'sync-1', kind: 'text', title: '记录一', content: 'one', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T04:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'sync-2', kind: 'text', title: '记录二', content: 'two', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'sync-3', kind: 'text', title: '记录三', content: 'three', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T02:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
    ]

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    const cb1 = wrapper.get<HTMLInputElement>('[data-testid="manager-select-sync-1"]')
    const cb3 = wrapper.get<HTMLInputElement>('[data-testid="manager-select-sync-3"]')
    await cb1.trigger('click')
    await cb3.trigger('click')
    // Shift+Click already-checked row 1 selects contiguous range [1..3] and keeps row 1 checked in DOM.
    await cb1.trigger('click', { shiftKey: true })
    expect(wrapper.get('[data-testid="manager-selected-count"]').text()).toContain('3')
    expect(cb1.element.checked).toBe(true)

    // Bulk delete failure shows error inside the teleported confirmation dialog (not behind inert library-view).
    historyMocks.applyNativeHistoryBatch.mockResolvedValueOnce(null)
    await wrapper.get('[data-testid="manager-delete"]').trigger('click')
    await wrapper.get('[data-testid="manager-confirm-delete"]').trigger('click')
    await flushPromises()

    const confirmation = wrapper.get('[data-testid="manager-delete-confirmation"]')
    expect(wrapper.findAll('[data-testid="manager-bulk-error"]')).toHaveLength(1)
    expect(confirmation.find('[data-testid="manager-bulk-error"]').exists()).toBe(true)
    expect(confirmation.get('[data-testid="manager-bulk-error"]').text().length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('aborts delayed Enter paste when preview opens while a slow native search is still settling', async () => {
    vi.useFakeTimers()
    legacyHistory = [
      {
        id: 'slow-1', kind: 'text', title: '第一条记录', content: 'first', sourceApp: 'Notepad',
        copiedAt: '2026-07-24T04:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
      {
        id: 'slow-2', kind: 'text', title: 'nginx 配置', content: 'nginx reload', sourceApp: 'Terminal',
        copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [],
      },
    ]
    clipboardMocks.pasteText.mockResolvedValue({ copied: true, pasted: true, requiresElevation: false, panelHidden: false })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    let resolveSlowSearch: ((page: { items: unknown[]; totalCount: number }) => void) | undefined
    historyMocks.queryNativeHistory.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSlowSearch = resolve
    }))

    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    await search.setValue('nginx')
    search.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flushPromises()

    // Open preview before slow search finishes -> must cancel delayed paste.
    await wrapper.get('[data-testid="preview-clip-slow-1"]').trigger('click')
    await wrapper.vm.$nextTick()

    resolveSlowSearch?.({
      items: [{
        id: 'slow-2', kind: 'text', title: 'nginx 配置', content: 'nginx reload', sourceApp: 'Terminal',
        copiedAt: '2026-07-24T03:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [], payloadLoaded: false,
      }],
      totalCount: 1,
    })
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('cancels pending queryWithRetry timers on unmount so no orphaned native queries fire afterward', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockImplementation(() => new Promise(() => undefined))

    const wrapper = mount(App)
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledTimes(1)
  })

  it('keeps quick pinned badge and library global counts accurate across filters, pagination, search, pin/unpin, delete/undo, and non-all captures', async () => {
    vi.useFakeTimers()
    let captureHandler: ((payload: Record<string, unknown>) => void) | undefined
    desktopMocks.connectNativeClipboard.mockImplementationOnce(async (handler) => {
      captureHandler = handler
      return () => undefined
    })

    // 65 records: page 1 (items 1..50) has only 1 pinned text & 2 images;
    // page 2 (items 51..65) has 3 more pinned items (code, link, image) & 3 images -> global all=65, pinned=4, image=5.
    const kinds = ['text', 'code', 'link', 'file'] as const
    const baseTime = Date.parse('2026-07-24T04:00:00.000Z')
    const db: Array<Record<string, unknown>> = Array.from({ length: 65 }, (_, index) => {
      const id = `clip-${String(index + 1).padStart(3, '0')}`
      const isImage = index === 10 || index === 20 || index === 52 || index === 55 || index === 60
      const kind = isImage
        ? 'image'
        : index === 0
          ? 'text'
          : index === 50
            ? 'code'
            : index === 51
              ? 'link'
              : kinds[index % kinds.length]
      const pinned = index === 0 || index === 50 || index === 51 || index === 52
      return {
        id,
        kind,
        title: `记录 ${index + 1}`,
        content: isImage ? '' : `content ${index + 1} ${kind}`,
        ...(isImage ? { imageUrl: 'data:image/png;base64,AAAA', imageHash: String(index + 1).padStart(64, '0') } : {}),
        sourceApp: index % 2 === 0 ? 'VSCode' : 'Chrome',
        copiedAt: new Date(baseTime - index * 60_000).toISOString(),
        pinned,
        permanent: index === 5,
        formats: [isImage ? 'image' : 'text'],
        searchTerms: [],
      }
    })

    historyMocks.queryNativeHistory.mockReset().mockImplementation(async (query) => {
      const normalizedText = String(query.text ?? '').normalize('NFKC').toLocaleLowerCase().trim()
      const requestedKinds = Array.isArray(query.kinds) ? query.kinds : []
      const requestedSources = Array.isArray(query.sourceApps) ? query.sourceApps : []
      const matched = db.filter((item) => {
        const visibleText = `${item.title ?? ''}\n${item.content ?? ''}\n${item.sourceApp ?? ''}`.normalize('NFKC').toLocaleLowerCase()
        return (!normalizedText || visibleText.includes(normalizedText))
          && (requestedKinds.length === 0 || requestedKinds.includes(item.kind))
          && (requestedSources.length === 0 || requestedSources.includes(item.sourceApp))
          && (query.pinned === undefined || item.pinned === query.pinned)
          && (query.permanent === undefined || item.permanent === query.permanent)
      })

      let startIndex = 0
      if (query.cursor) {
        const boundaryIndex = matched.findIndex((item) => (
          encodeHistoryCursor(String(item.copiedAt), String(item.id)) === query.cursor
        ))
        startIndex = boundaryIndex >= 0 ? boundaryIndex + 1 : matched.length
      }
      const limit = Number(query.limit ?? 50)
      const slice = matched.slice(startIndex, startIndex + limit)
      const hasMore = startIndex + limit < matched.length
      const last = slice.at(-1)
      const nextCursor = hasMore && last
        ? encodeHistoryCursor(String(last.copiedAt), String(last.id))
        : undefined
      const summaries = slice.map((item) => {
        const { imageUrl: _imageUrl, ...summary } = item
        return { ...summary, searchTerms: [], payloadLoaded: false }
      })
      const globalCounts = {
        all: db.length,
        pinned: db.filter((item) => item.pinned === true).length,
        image: db.filter((item) => item.kind === 'image').length,
      }
      return {
        items: summaries,
        ...(nextCursor ? { nextCursor } : {}),
        totalCount: matched.length,
        ...(query.cursor ? {} : { globalCounts }),
      }
    })
    historyMocks.applyNativeHistoryMutation.mockReset().mockImplementation(async (mutation: {
      deleteIds: string[]
      upserts: Array<Record<string, unknown> & { id: string }>
    }) => {
      const deleted = new Set(mutation.deleteIds)
      const upsertById = new Map(mutation.upserts.map((item) => [item.id, item]))
      const remaining = db.filter((item) => !deleted.has(String(item.id)) && !upsertById.has(String(item.id)))
      db.splice(0, db.length, ...mutation.upserts.map((item) => ({ ...item })), ...remaining)
      return { prunedIds: [] }
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()

    // Page 1 only loaded 1 pinned item, yet global pinned badge must show 4.
    expect(wrapper.findAll('.clip-row')).toHaveLength(50)
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    // Switching across every category tab keeps pinned badge fixed at 4.
    for (const filterId of ['text', 'code', 'link', 'image', 'file', 'pinned', 'all'] as const) {
      await wrapper.get(`[data-testid="filter-${filterId}"]`).trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')
    }

    // Loading page 2 (cursor != null, backend omits globalCounts) preserves globalCounts=4.
    await wrapper.get('[data-testid="history-load-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.clip-row')).toHaveLength(65)
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    // Search, @source, impossible @source, and ; snippet filters do not corrupt pinned badge.
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('nonexistent-query')
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    await search.setValue('@VSCode')
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    await search.setValue('; ')
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    await search.setValue('')
    await flushPromises()

    // Switch to text tab: unpin/pin clip-001 updates badge optimistically and stays consistent.
    await wrapper.get('[data-testid="filter-text"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="pin-clip-clip-001"]').trigger('click')
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('3')
    await wrapper.get('[data-testid="pin-clip-clip-001"]').trigger('click')
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    // Deleting a pinned item and undoing keeps pinned count exact.
    const row = wrapper.get('[data-clip-id="clip-001"] .clip-primary')
    ;(row.element as HTMLElement).focus()
    row.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('3')
    await wrapper.get('.undo-toast button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    // New image capture arriving while on "text" filter (not "all") still refreshes globalCounts accurately.
    captureHandler?.({
      kind: 'image',
      content: 'data:image/png;base64,iVBORw0KGgo=',
      capturedAt: '2026-07-24T04:01:00.000Z',
      sourceApp: 'SnippingTool',
      width: 16,
      height: 16,
      formats: ['image'],
      imageHash: 'f'.repeat(64),
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="filter-pinned"] .chip-count').text()).toBe('4')

    // LibraryManager shows authoritative all/pinned/image counts in native mode and keeps them stable across sections.
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('66')
    expect(wrapper.get('[data-testid="library-section-pinned"] span').text()).toBe('4')
    expect(wrapper.get('[data-testid="library-section-images"] span').text()).toBe('6')

    await wrapper.get('[data-testid="library-section-images"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('66')
    expect(wrapper.get('[data-testid="library-section-pinned"] span').text()).toBe('4')
    expect(wrapper.get('[data-testid="library-section-images"] span').text()).toBe('6')

    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('66')
    expect(wrapper.get('[data-testid="library-section-pinned"] span').text()).toBe('4')
    expect(wrapper.get('[data-testid="library-section-images"] span').text()).toBe('6')
    wrapper.unmount()
  })

  it('refreshes native search when IME composition commits text via blur in both quick and manager views', async () => {
    vi.useFakeTimers()
    historyMocks.queryNativeHistory.mockReset().mockResolvedValue({ items: [], totalCount: 0 })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    // Quick search: compositionstart -> input -> blur (no compositionend) must trigger native refresh.
    const quickSearch = wrapper.get('[data-testid="search-input"]')
    await quickSearch.trigger('compositionstart')
    await quickSearch.setValue('中文失焦')
    await vi.advanceTimersByTimeAsync(150)
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()

    await quickSearch.trigger('blur')
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledTimes(1)
    expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith(expect.objectContaining({ text: '中文失焦' }))

    // Library manager search: compositionstart -> input -> blur must also trigger native refresh.
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()
    historyMocks.queryNativeHistory.mockClear()

    const managerSearch = wrapper.get('[data-testid="manager-search-input"]')
    await managerSearch.trigger('compositionstart')
    await managerSearch.setValue('管理失焦')
    await vi.advanceTimersByTimeAsync(150)
    expect(historyMocks.queryNativeHistory).not.toHaveBeenCalled()

    await managerSearch.trigger('blur')
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledTimes(1)
    expect(historyMocks.queryNativeHistory).toHaveBeenLastCalledWith(expect.objectContaining({ text: '管理失焦' }))
    wrapper.unmount()
  })

  it('collapses oversized unfiltered quick pages back to 50 on session reset without deleting items and preserves pagination cursor', async () => {
    let quickSessionHandler: ((session?: { sessionId?: number; sourceApp?: string; elevated?: boolean }) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementationOnce(async (handler) => {
      quickSessionHandler = handler
      return () => undefined
    })

    const baseTime = Date.parse('2026-07-24T04:00:00.000Z')
    const allItems = Array.from({ length: 65 }, (_, index) => ({
      id: `page-clip-${String(index + 1).padStart(3, '0')}`,
      kind: 'text',
      title: `条目 ${index + 1}`,
      content: `item ${index + 1}`,
      sourceApp: 'Notepad',
      copiedAt: new Date(baseTime - index * 60_000).toISOString(),
      pinned: false,
      formats: ['text'],
      searchTerms: [],
      payloadLoaded: false,
    }))

    historyMocks.queryNativeHistory.mockReset().mockImplementation(async (query) => {
      let startIndex = 0
      if (query.cursor) {
        const boundaryIndex = allItems.findIndex((item) => (
          encodeHistoryCursor(item.copiedAt, item.id) === query.cursor
        ))
        startIndex = boundaryIndex >= 0 ? boundaryIndex + 1 : allItems.length
      }
      const slice = allItems.slice(startIndex, startIndex + 50)
      const hasMore = startIndex + 50 < allItems.length
      const last = slice.at(-1)
      return {
        items: slice,
        ...(hasMore && last ? { nextCursor: encodeHistoryCursor(last.copiedAt, last.id) } : {}),
        totalCount: allItems.length,
        ...(query.cursor ? {} : { globalCounts: { all: allItems.length, pinned: 0, image: 0 } }),
      }
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('.clip-row')).toHaveLength(50)

    await wrapper.get('[data-testid="history-load-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.clip-row')).toHaveLength(65)
    historyMocks.applyNativeHistoryMutation.mockClear()
    historyMocks.queryNativeHistory.mockClear()

    // Re-opening quick session while unfiltered collapses back to 50 DOM rows without mutating SQLite.
    quickSessionHandler?.({ sessionId: 1, sourceApp: 'Notepad', elevated: false })
    await flushPromises()
    expect(wrapper.findAll('.clip-row')).toHaveLength(50)
    expect(historyMocks.applyNativeHistoryMutation).not.toHaveBeenCalled()

    // Pagination still works from item #50's canonical cursor.
    const expectedCursor = encodeHistoryCursor(allItems[49].copiedAt, allItems[49].id)
    await wrapper.get('[data-testid="history-load-more"]').trigger('click')
    await flushPromises()
    expect(historyMocks.queryNativeHistory).toHaveBeenCalledWith(expect.objectContaining({ cursor: expectedCursor }))
    expect(wrapper.findAll('.clip-row')).toHaveLength(65)
    wrapper.unmount()
  })

  it('pauses relative time refreshes while hidden and calibrates immediately on quick session wakeup', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-24T04:00:00.000Z'))
    let quickSessionHandler: ((session?: { sessionId?: number; sourceApp?: string; elevated?: boolean }) => void) | undefined
    desktopMocks.connectQuickPanelSession.mockImplementationOnce(async (handler) => {
      quickSessionHandler = handler
      return () => undefined
    })
    legacyHistory = [{
      id: 'time-clip',
      kind: 'text',
      title: '时间测试',
      content: 'time test',
      sourceApp: 'Notepad',
      copiedAt: '2026-07-24T04:00:00.000Z',
      pinned: false,
      formats: ['text'],
      searchTerms: [],
    }]

    const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden')
    let hiddenState = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hiddenState,
    })
    try {
      const wrapper = mount(App, { attachTo: document.body })
      await flushPromises()
      expect(wrapper.get('[data-clip-id="time-clip"] .clip-time').text()).toBe('刚刚')

      hiddenState = true
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await wrapper.vm.$nextTick()
      // No background tick occurred while hidden.
      expect(wrapper.get('[data-clip-id="time-clip"] .clip-time').text()).toBe('刚刚')

      // Waking via quick panel session immediately calibrates relative time.
      hiddenState = false
      quickSessionHandler?.({ sessionId: 2, sourceApp: 'Notepad', elevated: false })
      await flushPromises()
      expect(wrapper.get('[data-clip-id="time-clip"] .clip-time').text()).toBe('5 分钟前')
      wrapper.unmount()
    } finally {
      if (hiddenDescriptor) Object.defineProperty(document, 'hidden', hiddenDescriptor)
      else delete (document as unknown as { hidden?: boolean }).hidden
    }
  })

  it('evicts only deleted image thumbnails on ID-based batch delete and renders icon buttons for collection actions', async () => {
    const hashKeep = '1'.repeat(64)
    const hashDrop = '2'.repeat(64)
    legacyHistory = [
      {
        id: 'img-keep', kind: 'image', title: '保留图片', content: '',
        sourceApp: 'SnippingTool', copiedAt: '2026-07-24T04:00:00.000Z', pinned: false,
        formats: ['image'], searchTerms: [], imageHash: hashKeep,
      },
      {
        id: 'img-drop', kind: 'image', title: '删除图片', content: '',
        sourceApp: 'SnippingTool', copiedAt: '2026-07-24T03:59:00.000Z', pinned: false,
        formats: ['image'], searchTerms: [], imageHash: hashDrop,
      },
    ]
    historyMocks.listNativeHistoryCollections.mockResolvedValue([
      { id: 'col-work', name: 'Work', sortOrder: 0, createdAt: '2026-07-20T00:00:00.000Z', updatedAt: '2026-07-20T00:00:00.000Z' },
    ])
    historyMocks.loadNativeClipThumbnail.mockImplementation(async (id) => `data:image/png;base64,${id === 'img-keep' ? 'QUFB' : 'QkJC'}`)
    historyMocks.applyNativeHistoryBatch.mockImplementationOnce(async () => {
      legacyHistory = legacyHistory?.filter((item) => item.id !== 'img-drop') ?? []
      return { matchedCount: 1, changedCount: 0, deletedCount: 1, prunedIds: [] }
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    expect(getCachedClipThumbnail('img-keep', hashKeep)).toBe('data:image/png;base64,QUFB')
    expect(getCachedClipThumbnail('img-drop', hashDrop)).toBe('data:image/png;base64,QkJC')

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    // Collection rename/delete actions use SVG icons with full accessible labels and tooltips (no text overflow).
    const renameButton = wrapper.get('[data-testid="manager-rename-collection-col-work"]')
    const deleteButton = wrapper.get('[data-testid="manager-delete-collection-col-work"]')
    expect(renameButton.text()).toBe('')
    expect(deleteButton.text()).toBe('')
    expect(renameButton.find('svg').exists()).toBe(true)
    expect(deleteButton.find('svg').exists()).toBe(true)
    expect(renameButton.attributes('aria-label')).toContain('Work')
    expect(renameButton.attributes('title')).toContain('Work')
    expect(deleteButton.attributes('aria-label')).toContain('Work')
    expect(deleteButton.attributes('title')).toContain('Work')

    // Batch-deleting only img-drop evicts img-drop while preserving img-keep in thumbnail cache.
    await wrapper.get('[data-testid="manager-select-img-drop"]').trigger('click')
    await wrapper.get('[data-testid="manager-delete"]').trigger('click')
    await wrapper.get('[data-testid="manager-confirm-delete"]').trigger('click')
    await flushPromises()

    expect(getCachedClipThumbnail('img-drop', hashDrop)).toBeUndefined()
    expect(getCachedClipThumbnail('img-keep', hashKeep)).toBe('data:image/png;base64,QUFB')
    wrapper.unmount()
  })

  it('suppresses stale empty states and stale filter counts while native quick category switches or searches are pending', async () => {
    vi.useFakeTimers()
    const textClip = {
      id: 'pending-text', kind: 'text', title: '文本条目', content: 'hello', sourceApp: 'Notepad',
      copiedAt: '2026-07-24T04:00:00.000Z', pinned: false, formats: ['text'], searchTerms: [], payloadLoaded: false,
    }
    const imageClip = {
      id: 'pending-image', kind: 'image', title: '图片条目', content: '', sourceApp: 'SnippingTool',
      copiedAt: '2026-07-24T03:59:00.000Z', pinned: false, formats: ['image'], searchTerms: [], payloadLoaded: false,
      imageHash: 'a'.repeat(64),
    }

    let resolveDeferred: ((page: {
      items: unknown[]
      totalCount: number
      globalCounts: { all: number; pinned: number; image: number }
    }) => void) | undefined

    historyMocks.queryNativeHistory.mockReset()
      // Initial unfiltered load: 2 clips
      .mockResolvedValueOnce({
        items: [textClip, imageClip],
        totalCount: 2,
        globalCounts: { all: 2, pinned: 0, image: 1 },
      })
      // Switch to empty "file" category (deferred)
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveDeferred = resolve
      }))
      // Switch from empty "file" to non-empty "image" category (deferred)
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveDeferred = resolve
      }))
      // Search query (deferred)
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveDeferred = resolve
      }))

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('.clip-row')).toHaveLength(2)

    // 1) Switching from "all" (2 items) to "file" (pending): must NOT flash stale "2 条".
    await wrapper.get('[data-testid="filter-file"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="quick-filter-count"]').exists()).toBe(false)

    resolveDeferred?.({
      items: [],
      totalCount: 0,
      globalCounts: { all: 2, pinned: 0, image: 1 },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="quick-filter-count"]').text()).toBe('0 条')
    expect(wrapper.find('[data-testid="empty-category"]').exists()).toBe(true)

    // 2) Switching from empty "file" to non-empty "image" (pending): must NOT flash "还没有图片记录" or "0 条".
    await wrapper.get('[data-testid="filter-image"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="empty-category"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="empty-history"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="no-results"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="quick-filter-count"]').exists()).toBe(false)

    resolveDeferred?.({
      items: [imageClip],
      totalCount: 1,
      globalCounts: { all: 2, pinned: 0, image: 1 },
    })
    await flushPromises()
    expect(wrapper.findAll('.clip-row')).toHaveLength(1)
    expect(wrapper.get('[data-testid="quick-filter-count"]').text()).toBe('1 条')

    // 3) Typing a search query while debouncing / in-flight suppresses stale "1 条" until resolved.
    await wrapper.get('[data-testid="search-input"]').setValue('missing')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="quick-filter-count"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(130)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="quick-filter-count"]').exists()).toBe(false)

    resolveDeferred?.({
      items: [],
      totalCount: 0,
      globalCounts: { all: 2, pinned: 0, image: 1 },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="quick-filter-count"]').text()).toBe('0 条')
    expect(wrapper.find('[data-testid="no-results"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('refreshes native globalCounts when a serialized manager mutation runs under an impossible filter', async () => {
    const db: Array<Record<string, unknown>> = [
      {
        id: 'imp-img-1', kind: 'image', title: '截图一', content: '',
        imageUrl: 'data:image/png;base64,AAAA', imageHash: 'b'.repeat(64),
        sourceApp: 'SnippingTool', copiedAt: '2026-07-24T04:00:00.000Z',
        pinned: false, permanent: false, formats: ['image'], searchTerms: [],
      },
      {
        id: 'imp-txt-1', kind: 'text', title: '文本一', content: 'ordinary',
        sourceApp: 'Notepad', copiedAt: '2026-07-24T03:59:00.000Z',
        pinned: false, permanent: false, formats: ['text'], searchTerms: [],
      },
    ]

    historyMocks.queryNativeHistory.mockReset().mockImplementation(async (query) => {
      const requestedKinds = Array.isArray(query.kinds) ? query.kinds : []
      const matched = db.filter((item) => (
        requestedKinds.length === 0 || requestedKinds.includes(item.kind)
      ))
      const limit = Number(query.limit ?? 50)
      const summaries = matched.slice(0, limit).map((item) => {
        const { imageUrl: _imageUrl, ...summary } = item
        return { ...summary, searchTerms: [], payloadLoaded: false }
      })
      return {
        items: summaries,
        totalCount: matched.length,
        globalCounts: {
          all: db.length,
          pinned: db.filter((item) => item.pinned === true).length,
          image: db.filter((item) => item.kind === 'image').length,
        },
      }
    })
    historyMocks.saveNativeHistorySnippet.mockImplementationOnce(async (draft) => {
      const created = {
        id: 'snippet-impossible',
        kind: draft.kind,
        title: draft.title,
        content: draft.content,
        sourceApp: 'QuickPaste',
        copiedAt: '2026-07-24T04:05:00.000Z',
        updatedAt: '2026-07-24T04:05:00.000Z',
        pinned: false,
        permanent: true,
        formats: ['text'],
        searchTerms: [],
        payloadLoaded: true,
      }
      db.unshift(created)
      return created
    })

    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    // Enter mutually exclusive manager filter: Images section + Text kind (descriptor.impossible === true).
    await wrapper.get('[data-testid="library-section-images"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="manager-kind-text"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('2')
    expect(wrapper.get('[data-testid="library-section-images"] span').text()).toBe('1')

    // Creating a permanent snippet under the impossible filter must still refresh sidebar globalCounts (2 -> 3).
    await wrapper.get('[data-testid="new-snippet"]').trigger('click')
    await wrapper.get('[data-testid="snippet-title"]').setValue('新永久片段')
    await wrapper.get('[data-testid="snippet-content"]').setValue('snippet body')
    await wrapper.get('[data-testid="snippet-save"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="library-section-all"] span').text()).toBe('3')
    expect(wrapper.get('[data-testid="library-section-pinned"] span').text()).toBe('0')
    expect(wrapper.get('[data-testid="library-section-images"] span').text()).toBe('1')
    wrapper.unmount()
  })
})
