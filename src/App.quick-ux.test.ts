import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import App from './App.vue'
import { formatExactTimestamp } from './domain/clipboard'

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

const qrMocks = vi.hoisted(() => ({
  detectNativeClipQr: vi.fn().mockResolvedValue([]),
}))

const windowMocks = vi.hoisted(() => ({
  observeWindowMaximizedState: vi.fn().mockResolvedValue(() => undefined),
  runWindowAction: vi.fn().mockResolvedValue(true),
  setQuickPanelPinned: vi.fn().mockResolvedValue(true),
  setWindowMode: vi.fn().mockResolvedValue(true),
}))

vi.mock('./platform/clipboard', () => clipboardMocks)
vi.mock('./platform/qr', () => qrMocks)
vi.mock('./platform/system', () => systemMocks)
vi.mock('./platform/window', () => windowMocks)

function dispatchKey(
  target: Element,
  key: string,
  options: KeyboardEventInit = {},
) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key,
    ...options,
  })
  target.dispatchEvent(event)
  return event
}

function dispatchContextMenu(
  target: Element,
  options: MouseEventInit = {},
) {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 120,
    clientY: 90,
    ...options,
  })
  target.dispatchEvent(event)
  return event
}

function markTextAsTruncated(row: ReturnType<VueWrapper['get']>) {
  const text = row.get('.clip-content-text').element
  Object.defineProperties(text, {
    clientWidth: { configurable: true, value: 100 },
    scrollWidth: { configurable: true, value: 240 },
  })
}

describe('quick panel high-frequency interaction', () => {
  let wrapper: VueWrapper

  beforeEach(() => {
    // 样本固定在 7 月；只模拟 Date，保留真实事件与定时器行为。
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-24T04:00:00.000Z'))
    localStorage.clear()
    localStorage.setItem('mypaste-ui-settings-v1', JSON.stringify({ onboardingCompleted: true }))
    vi.clearAllMocks()
    qrMocks.detectNativeClipQr.mockResolvedValue([])
    wrapper = mount(App, { attachTo: document.body })
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('navigates results from search without stealing text-editing keys', async () => {
    const search = wrapper.get('[data-testid="search-input"]')

    dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-clip-id="clip-2"]').classes()).toContain('is-selected')

    dispatchKey(search.element, 'PageDown')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-clip-id="clip-7"]').classes()).toContain('is-selected')

    dispatchKey(search.element, 'ArrowUp', { isComposing: true })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-clip-id="clip-7"]').classes()).toContain('is-selected')

    const selectedPrimary = wrapper.get('[data-clip-id="clip-7"] .clip-primary')
    dispatchKey(selectedPrimary.element, 'Home')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-clip-id="clip-1"]').classes()).toContain('is-selected')

    dispatchKey(wrapper.get('[data-clip-id="clip-1"] .clip-primary').element, 'End')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-clip-id="clip-10"]').classes()).toContain('is-selected')

    dispatchKey(search.element, 'Home')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-clip-id="clip-10"]').classes()).toContain('is-selected')
    expect(wrapper.get('.selection-announcement').text()).toContain('10 / 10')
  })

  it('calls permanent snippets with semicolon and selects an exact @source suggestion', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-21T00:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'snippet-wechat', kind: 'text', title: '开票信息', content: '抬头与税号', sourceApp: '微信',
        copiedAt, updatedAt: copiedAt, pinned: false, permanent: true, searchTerms: [], formats: ['text'],
      },
      {
        id: 'ordinary-wechat', kind: 'text', title: '普通消息', content: '日常内容', sourceApp: '微信',
        copiedAt, pinned: false, permanent: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'snippet-feishu', kind: 'text', title: '开票流程', content: '审批流程', sourceApp: '飞书',
        copiedAt, updatedAt: copiedAt, pinned: false, permanent: true, searchTerms: [], formats: ['text'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })
    const search = wrapper.get('[data-testid="search-input"]')

    await search.setValue(';开票')
    expect(wrapper.findAll('[data-clip-id]').map((row) => row.attributes('data-clip-id')))
      .toEqual(['snippet-wechat', 'snippet-feishu'])
    expect(wrapper.get('[data-testid="snippet-mode-indicator"]').text()).toContain('永久片段')

    await search.setValue('@微')
    expect(wrapper.get('[data-testid="source-suggestions"]').text()).toContain('微信')
    dispatchKey(search.element, 'Enter', { isComposing: true })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="source-filter-chip"]').exists()).toBe(false)

    dispatchKey(search.element, 'Enter')
    await wrapper.vm.$nextTick()
    const sourceChip = wrapper.get('[data-testid="source-filter-chip"]')
    expect(sourceChip.text()).toContain('微信')
    expect(sourceChip.attributes('title')).toBe('@微信')
    expect(sourceChip.get('.search-mode-chip-label').text()).toBe('@微信')
    expect(sourceChip.find('button').exists()).toBe(true)
    expect(wrapper.findAll('[data-clip-id]').map((row) => row.attributes('data-clip-id')))
      .toEqual(['snippet-wechat', 'ordinary-wechat'])

    dispatchKey(search.element, 'Backspace')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="source-filter-chip"]').exists()).toBe(false)
  })

  it('exposes source suggestions as the search combobox active descendant only while open', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-21T00:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'wechat', kind: 'text', title: '微信内容', content: 'alpha', sourceApp: '微信',
        copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'weibo', kind: 'text', title: '微博内容', content: 'beta', sourceApp: '微博',
        copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })
    const search = wrapper.get('[data-testid="search-input"]')

    expect(search.attributes('role')).toBe('combobox')
    expect(search.attributes('aria-autocomplete')).toBe('list')
    expect(search.attributes('aria-expanded')).toBe('false')
    expect(search.attributes('aria-controls')).toBeUndefined()
    expect(search.attributes('aria-activedescendant')).toBeUndefined()

    await search.setValue('@微')
    expect(search.attributes('aria-expanded')).toBe('true')
    expect(search.attributes('aria-controls')).toBe('source-suggestions')
    expect(search.attributes('aria-activedescendant')).toBe('source-suggestion-0')
    expect(wrapper.get('[data-testid="source-suggestions"]').attributes('id')).toBe('source-suggestions')
    expect(wrapper.get('[data-testid="source-suggestion-0"]').attributes('id')).toBe('source-suggestion-0')

    dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()
    expect(document.activeElement).toBe(search.element)
    expect(search.attributes('aria-activedescendant')).toBe('source-suggestion-1')

    await wrapper.get('[data-testid="source-suggestion-1"]').trigger('click')
    expect(wrapper.get('[data-testid="source-filter-chip"]').text()).toContain('微博')
    expect(search.attributes('aria-expanded')).toBe('false')
    expect(search.attributes('aria-controls')).toBeUndefined()
    expect(search.attributes('aria-activedescendant')).toBeUndefined()

    await search.setValue('@微')
    dispatchKey(search.element, 'Escape')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="source-suggestions"]').exists()).toBe(false)
    expect(search.attributes('aria-activedescendant')).toBeUndefined()
  })

  it('opens a keyboard-accessible search syntax guide without disturbing search', async () => {
    const toggle = wrapper.get('[data-testid="search-help-toggle"]')
    expect(toggle.attributes('aria-controls')).toBe('quick-search-help')
    expect(toggle.attributes('aria-expanded')).toBe('false')

    await toggle.trigger('click')
    const help = wrapper.get('[data-testid="quick-search-help"]')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(help.text()).toContain('@来源应用')
    expect(help.text()).toContain(';永久片段')
    expect(help.text()).toContain('Alt + 1…0')
    expect(help.text()).toContain('空格')
    expect(help.text()).toContain('Enter')
    expect(help.text()).toContain('Ctrl+C')
    expect(help.text()).toContain('Del')

    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    expect(dispatchKey(search.element, 'Escape', { isComposing: true }).defaultPrevented).toBe(false)
    expect(wrapper.find('[data-testid="quick-search-help"]').exists()).toBe(true)
    expect(dispatchKey(search.element, 'Escape').defaultPrevented).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="quick-search-help"]').exists()).toBe(false)
    expect(document.activeElement).toBe(search.element)

    await toggle.trigger('click')
    await wrapper.get('[data-testid="quick-search-help"]').trigger('pointerdown')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    await wrapper.get('.filter-strip').trigger('pointerdown')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(windowMocks.runWindowAction).not.toHaveBeenCalled()
  })

  it('lets focused controls handle Enter and reserves paste for search or a result', async () => {
    dispatchKey(wrapper.get('[data-testid="filter-image"]').element, 'Enter')
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteImage).not.toHaveBeenCalled()

    dispatchKey(wrapper.get('[data-testid="search-input"]').element, 'Enter')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledOnce()
    expect(clipboardMocks.pasteText).toHaveBeenCalledWith(expect.stringContaining('Windows 版本'))
  })

  it('ignores Enter safely when search has no selected result', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('不存在的剪贴板结果-7f4c')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('[data-clip-id]')).toHaveLength(0)

    dispatchKey(search.element, 'Enter')
    await flushPromises()

    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteImage).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteFiles).not.toHaveBeenCalled()
  })

  it('moves a double-clicked record to the top as the latest item', async () => {
    const originalCopiedAt = JSON.parse(localStorage.getItem('mypaste-demo-items-v1') ?? '[]')
      .find((item: { id: string }) => item.id === 'clip-3')?.copiedAt

    await wrapper.get('[data-clip-id="clip-3"] .clip-primary').trigger('dblclick')
    await flushPromises()

    expect(wrapper.findAll('[data-clip-id]')[0].attributes('data-clip-id')).toBe('clip-3')
    const stored = JSON.parse(localStorage.getItem('mypaste-demo-items-v1') ?? '[]')
    expect(stored[0].id).toBe('clip-3')
    expect(stored[0].copiedAt).not.toBe(originalCopiedAt)
  })

  it('keeps native text selection for Ctrl+C and uses the selected clip when no text is selected', async () => {
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    await search.setValue('Windows')
    search.element.setSelectionRange(0, 2)
    expect(dispatchKey(search.element, 'c', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(clipboardMocks.copyText).not.toHaveBeenCalled()
    search.element.setSelectionRange(2, 2)
    expect(dispatchKey(search.element, 'c', { ctrlKey: true }).defaultPrevented).toBe(true)
    await flushPromises()
    expect(clipboardMocks.copyText).toHaveBeenCalledWith(expect.stringContaining('Windows'))
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it.each([' ', 'Escape'])('restores search focus when closing a preview with %s', async (closeKey) => {
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    expect(dispatchKey(search.element, ' ', { isComposing: true }).defaultPrevented).toBe(false)
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(false)
    expect(dispatchKey(search.element, ' ').defaultPrevented).toBe(true)
    await flushPromises()
    const button = wrapper.get('[data-testid="preview-paste"]')
    ;(button.element as HTMLElement).focus()
    expect(dispatchKey(button.element, closeKey).defaultPrevented).toBe(true)
    await flushPromises()
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(false)
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(search.element)
    await search.setValue('Windows')
    expect(dispatchKey(search.element, ' ').defaultPrevented).toBe(false)
  })

  it('copies a preview from the footer or Ctrl+C while preserving text selection and IME', async () => {
    await wrapper.get('[data-testid="preview-clip-clip-1"]').trigger('click')
    const preview = wrapper.get('[data-testid="preview-panel"]')
    const copy = preview.get('[data-testid="preview-copy"]')
    const shortcut = { ctrlKey: true }

    expect(dispatchKey(copy.element, 'c', { ...shortcut, isComposing: true }).defaultPrevented).toBe(false)
    expect(dispatchKey(copy.element, ' ', { isComposing: true }).defaultPrevented).toBe(true)
    const selection = window.getSelection()!
    selection.selectAllChildren(preview.get('.preview-copy').element)
    expect(dispatchKey(copy.element, 'c', shortcut).defaultPrevented).toBe(false)
    expect(clipboardMocks.copyText).not.toHaveBeenCalled()
    selection.removeAllRanges()

    expect(dispatchKey(copy.element, 'c', shortcut).defaultPrevented).toBe(true)
    await flushPromises()
    expect(clipboardMocks.copyText).toHaveBeenCalledOnce()
    expect(clipboardMocks.copyText).toHaveBeenCalledWith(expect.stringContaining('Windows'))

    await copy.trigger('click')
    await flushPromises()
    expect(clipboardMocks.copyText).toHaveBeenCalledTimes(2)
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('preserves Delete for a search term, supports Shift+Delete and keeps undo', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('Windows')
    expect(dispatchKey(search.element, 'Delete').defaultPrevented).toBe(false)
    expect(wrapper.find('[data-clip-id="clip-1"]').exists()).toBe(true)
    expect(dispatchKey(search.element, 'Delete', { shiftKey: true }).defaultPrevented).toBe(true)
    await flushPromises()
    expect(wrapper.find('[data-clip-id="clip-1"]').exists()).toBe(false)
    await wrapper.get('[data-testid="undo-delete"]').trigger('click')
    expect(wrapper.find('[data-clip-id="clip-1"]').exists()).toBe(true)
  })

  it('moves selection to the adjacent item on repeated deletes from the search box', async () => {
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    const original = wrapper.findAll('[data-clip-id]').map((row) => row.attributes('data-clip-id'))
    dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()
    dispatchKey(search.element, 'Delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.clip-row.is-selected').attributes('data-clip-id')).toBe(original[2])
    expect(document.activeElement).toBe(search.element)
    dispatchKey(search.element, 'Delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.clip-row.is-selected').attributes('data-clip-id')).toBe(original[3])
    expect(wrapper.get('[data-clip-id]').attributes('data-clip-id')).toBe(original[0])
  })

  it('keeps search focused after deleting a middle record from its context menu', async () => {
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    const rows = wrapper.findAll('[data-clip-id]')
    const nextId = rows[3].attributes('data-clip-id')
    dispatchContextMenu(rows[2].element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-delete"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.clip-row.is-selected').attributes('data-clip-id')).toBe(nextId)
    expect(document.activeElement).toBe(search.element)
  })

  it('uses quick context actions to pin, exclude the source, and delete a record', async () => {
    const first = () => wrapper.get('[data-clip-id="clip-1"]')
    dispatchContextMenu(first().element)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="context-copy"]').exists()).toBe(true)
    await wrapper.get('[data-testid="context-pin"]').trigger('click')
    expect(first().get('[data-testid="pin-clip-clip-1"]').attributes('aria-pressed')).toBe('true')

    dispatchContextMenu(first().element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-exclude-source"]').trigger('click')
    const stored = JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}')
    expect(stored.excludedApps).toHaveLength(3)

    dispatchContextMenu(first().element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-delete"]').trigger('click')
    expect(wrapper.find('[data-clip-id="clip-1"]').exists()).toBe(false)
  })

  it('applies the single-click paste setting without a second paste on a double click', async () => {
    await wrapper.get('[data-clip-id="clip-1"] .clip-primary').trigger('click', { detail: 1 })
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="open-settings"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="settings-single-click-paste"]').setValue(true)
    await wrapper.get('[data-testid="library-view"] .back-button').trigger('click')
    await flushPromises()
    const primary = wrapper.get('[data-clip-id="clip-1"] .clip-primary')
    await primary.trigger('click', { detail: 1 })
    await flushPromises()
    await primary.trigger('click', { detail: 2 })
    await primary.trigger('dblclick', { detail: 2 })
    expect(clipboardMocks.pasteText).toHaveBeenCalledOnce()
  })

  it('routes rich preserve/plain and ordered files through their typed paste adapters', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'rich', kind: 'text', title: 'Rich', content: 'formatted text', sourceApp: 'Word',
        copiedAt: '2026-07-19T02:00:00.000Z', pinned: false, searchTerms: [],
        formats: ['text', 'html', 'rtf'], html: '<strong>formatted text</strong>', rtfBase64: 'e1xydGYxXGFuc2k=',
      },
      {
        id: 'files', kind: 'file', title: 'Files', content: 'first.txt\nsecond.txt', sourceApp: 'Explorer',
        copiedAt: '2026-07-19T01:00:00.000Z', pinned: false, searchTerms: [], formats: ['files'],
        files: [
          { path: 'C:\\Fixtures\\first.txt', name: 'first.txt', directory: false, exists: true },
          { path: 'C:\\Fixtures\\second.txt', name: 'second.txt', directory: false, exists: true },
        ],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    dispatchContextMenu(wrapper.get('[data-clip-id="rich"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-paste-preserve"]').trigger('click')
    await flushPromises()
    expect(clipboardMocks.pasteFormats).toHaveBeenCalledWith(
      'formatted text', '<strong>formatted text</strong>', 'e1xydGYxXGFuc2k=',
    )

    dispatchContextMenu(wrapper.get('[data-clip-id="rich"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-paste-plain"]').trigger('click')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledWith('formatted text')
    expect(clipboardMocks.pasteText).not.toHaveBeenCalledWith(expect.stringContaining('<strong>'))

    await wrapper.get('[data-clip-id="files"] .clip-primary').trigger('dblclick')
    await flushPromises()
    expect(clipboardMocks.pasteFiles).toHaveBeenCalledWith([
      expect.objectContaining({ path: 'C:\\Fixtures\\first.txt' }),
      expect.objectContaining({ path: 'C:\\Fixtures\\second.txt' }),
    ])
  })

  it('blocks every quick paste entry point when a recorded file is missing', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'missing-file', kind: 'file', title: 'Missing', content: 'missing.txt', sourceApp: 'Explorer',
      copiedAt: '2026-07-19T02:00:00.000Z', pinned: false, searchTerms: [], formats: ['files'],
      files: [{ path: 'C:\\Fixtures\\missing.txt', name: 'missing.txt', directory: false, exists: false }],
    }]))
    wrapper = mount(App, { attachTo: document.body })
    const primary = wrapper.get('[data-clip-id="missing-file"] .clip-primary')

    await primary.trigger('dblclick')
    dispatchKey(primary.element, 'Enter')
    dispatchKey(primary.element, '1', { altKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteFiles).not.toHaveBeenCalled()

    dispatchContextMenu(primary.element)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="context-paste"]').attributes('disabled')).toBeDefined()

    await wrapper.get('[data-testid="context-preview"]').trigger('click')
    expect(wrapper.get('[data-testid="preview-paste"]').attributes('disabled')).toBeDefined()
  })

  it('shows rich format and omission metadata as inert text only', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'rich-warning', kind: 'text', title: 'Untrusted rich text',
      content: '<img data-probe="live" src="x"> visible text', sourceApp: 'Word',
      copiedAt: '2026-07-19T02:00:00.000Z', pinned: false, searchTerms: [],
      formats: ['text', 'html'], omittedFormats: ['rtf'], html: '<img data-probe="html" src="x">',
    }]))
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="preview-clip-rich-warning"]').trigger('click')
    const preview = wrapper.get('[data-testid="preview-panel"]')
    expect(preview.find('[data-probe]').exists()).toBe(false)
    expect(preview.findAll('.format-badge').map((badge) => badge.text())).toEqual(['TEXT', 'HTML'])
    expect(preview.get('.format-omission-warning').text()).toContain('RTF')
    expect(preview.text()).toContain('<img data-probe="live" src="x"> visible text')
  })

  it('shows local OCR progress in the list and recognized text in an image preview', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'ocr-visible', kind: 'image', title: 'Invoice', content: 'clipboard image', sourceApp: 'Snipping Tool',
      copiedAt: '2026-07-19T02:00:00.000Z', pinned: false, searchTerms: [], formats: ['image'],
      imageUrl: 'data:image/png;base64,AA==', imageHash: 'a'.repeat(64),
      omittedFormats: ['object'],
      ocrStatus: 'completed', ocrText: 'Invoice number 2026-001',
    }]))
    wrapper = mount(App, { attachTo: document.body })

    expect(wrapper.get('[data-clip-id="ocr-visible"] .clip-content').text()).toBe('InvoiceOCR 已完成')
    expect(wrapper.get('[data-clip-id="ocr-visible"] .ocr-status').text()).toContain('OCR 已完成')
    await wrapper.get('[data-testid="preview-clip-ocr-visible"]').trigger('click')

    const preview = wrapper.get('[data-testid="preview-panel"]')
    expect(preview.get('.preview-body').classes()).toContain('image-preview-body')
    expect(preview.find('.image-preview-heading').exists()).toBe(false)
    expect(preview.get('.preview-image-title').text()).toBe('Invoice')
    expect(preview.find('.format-badge').exists()).toBe(false)
    expect(preview.find('.format-omission-warning').exists()).toBe(false)
    const ocrDetails = preview.get('[data-testid="preview-ocr-text"]')
    expect(ocrDetails.element.tagName).toBe('DETAILS')
    expect(ocrDetails.attributes('open')).toBeUndefined()
    expect(ocrDetails.text()).toContain('Invoice number 2026-001')

    await ocrDetails.get('[data-testid="copy-ocr-text"]').trigger('click')
    expect(clipboardMocks.copyText).toHaveBeenCalledWith('Invoice number 2026-001')

    await ocrDetails.get('[data-testid="paste-ocr-text"]').trigger('click')
    expect(clipboardMocks.pasteText).toHaveBeenCalledWith('Invoice number 2026-001')
  })

  it('recognizes local QR text in an image preview and opens only safe web links', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'qr-visible', kind: 'image', title: '付款码截图', content: 'clipboard image', sourceApp: '截图工具',
      copiedAt: '2026-07-19T02:00:00.000Z', pinned: false, searchTerms: [], formats: ['image'],
      imageUrl: 'data:image/png;base64,AA==', imageHash: 'b'.repeat(64),
    }]))
    qrMocks.detectNativeClipQr.mockResolvedValueOnce([
      'https://quickpaste.example/docs',
      'javascript:alert(1)',
    ])
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="preview-clip-qr-visible"]').trigger('click')
    await flushPromises()

    const results = wrapper.get('[data-testid="preview-qr-results"]')
    expect(results.text()).toContain('https://quickpaste.example/docs')
    expect(results.text()).toContain('javascript:alert(1)')
    expect(results.find('[data-testid="open-qr-result-0"]').exists()).toBe(true)
    expect(results.find('[data-testid="open-qr-result-1"]').exists()).toBe(false)

    await results.get('[data-testid="copy-qr-result-1"]').trigger('click')
    expect(clipboardMocks.copyText).toHaveBeenCalledWith('javascript:alert(1)')

    await results.get('[data-testid="open-qr-result-0"]').trigger('click')
    expect(systemMocks.openExternalLink).toHaveBeenCalledWith('https://quickpaste.example/docs')
    expect(qrMocks.detectNativeClipQr).toHaveBeenCalledWith('qr-visible')
  })

  it('runs manager-only typed system actions without leaving or mutating the manager', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'link', kind: 'link', title: 'Docs', content: 'https://example.com/docs', sourceApp: 'Edge',
        copiedAt: '2026-07-19T03:00:00.000Z', pinned: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'file', kind: 'file', title: 'Reports', content: 'first.txt\nmissing.txt\nsecond.txt', sourceApp: 'Explorer',
        copiedAt: '2026-07-19T02:00:00.000Z', pinned: false, searchTerms: [], formats: ['files'],
        files: [
          { path: 'C:\\Fixtures\\first.txt', name: 'first.txt', directory: false, exists: true },
          { path: 'C:\\Fixtures\\missing.txt', name: 'missing.txt', directory: false, exists: false },
          { path: 'C:\\Fixtures\\second.txt', name: 'second.txt', directory: false, exists: true },
        ],
      },
      {
        id: 'image', kind: 'image', title: 'Image', content: 'image', sourceApp: 'Snipping Tool',
        copiedAt: '2026-07-19T01:00:00.000Z', pinned: false, searchTerms: [], formats: ['image'],
        imageUrl: 'data:image/png;base64,AA==',
      },
    ]))
    systemMocks.saveClipboardImage.mockResolvedValueOnce('cancelled')
    wrapper = mount(App, { attachTo: document.body })

    expect(wrapper.get('[data-testid="quick-file-availability-file"]').text()).toContain('2 / 3')
    await wrapper.get('[data-testid="preview-clip-file"]').trigger('click')
    expect(wrapper.get('[data-testid="preview-file-list"]').findAll('li').map((entry) => ({
      text: entry.text(),
      exists: entry.attributes('data-file-exists'),
    }))).toEqual([
      { text: expect.stringContaining('first.txt'), exists: 'true' },
      { text: expect.stringContaining('missing.txt'), exists: 'false' },
      { text: expect.stringContaining('second.txt'), exists: 'true' },
    ])
    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    expect(wrapper.get('[data-testid="manager-file-availability-file"]').text()).toContain('2 / 3')

    dispatchContextMenu(wrapper.get('[data-manager-clip-id="link"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-open-link"]').trigger('click')
    await flushPromises()
    expect(systemMocks.openExternalLink).toHaveBeenCalledWith('https://example.com/docs')

    dispatchContextMenu(wrapper.get('[data-manager-clip-id="file"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-open-file"]').trigger('click')
    await flushPromises()
    expect(systemMocks.openFilePath.mock.calls).toEqual([
      ['C:\\Fixtures\\first.txt'],
      ['C:\\Fixtures\\second.txt'],
    ])

    dispatchContextMenu(wrapper.get('[data-manager-clip-id="file"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-reveal-file"]').trigger('click')
    await flushPromises()
    expect(systemMocks.revealFilePath.mock.calls).toEqual([
      ['C:\\Fixtures\\first.txt'],
      ['C:\\Fixtures\\second.txt'],
    ])

    dispatchContextMenu(wrapper.get('[data-manager-clip-id="image"]').element)
    await wrapper.vm.$nextTick()
    const toastCount = wrapper.findAll('.feedback-toast').length
    await wrapper.get('[data-testid="context-save-image"]').trigger('click')
    await flushPromises()
    expect(systemMocks.saveClipboardImage).toHaveBeenCalledWith('data:image/png;base64,AA==')
    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(true)
    expect(wrapper.findAll('.manager-row')).toHaveLength(3)
    expect(wrapper.findAll('.feedback-toast')).toHaveLength(toastCount)
  })

  it('drops a stale manager system-action result after returning to quick', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'link', kind: 'link', title: 'Docs', content: 'https://example.com/docs', sourceApp: 'Edge',
      copiedAt: '2026-07-19T03:00:00.000Z', pinned: false, searchTerms: [], formats: ['text'],
    }]))
    let finishOpen: ((result: boolean) => void) | undefined
    systemMocks.openExternalLink.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      finishOpen = resolve
    }))
    wrapper = mount(App, { attachTo: document.body })
    await wrapper.get('[data-testid="open-library"]').trigger('click')

    dispatchContextMenu(wrapper.get('[data-manager-clip-id="link"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-open-link"]').trigger('click')
    await wrapper.get('[data-testid="library-view"] .back-button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(false)

    finishOpen?.(false)
    await flushPromises()
    expect(wrapper.find('.feedback-toast').exists()).toBe(false)
  })

  it('drops a pending manager system-action result after unmount', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'link', kind: 'link', title: 'Docs', content: 'https://example.com/docs', sourceApp: 'Edge',
      copiedAt: '2026-07-19T03:00:00.000Z', pinned: false, searchTerms: [], formats: ['text'],
    }]))
    let finishOpen: ((result: boolean) => void) | undefined
    systemMocks.openExternalLink.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      finishOpen = resolve
    }))
    wrapper = mount(App, { attachTo: document.body })
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    dispatchContextMenu(wrapper.get('[data-manager-clip-id="link"]').element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-open-link"]').trigger('click')

    wrapper.unmount()
    finishOpen?.(false)
    await flushPromises()

    expect(document.querySelector('.feedback-toast')).toBeNull()
  })

  it('ignores repeated paste triggers while one paste is still in flight', async () => {
    let finishPaste: ((result: { copied: boolean; pasted: boolean; requiresElevation: boolean }) => void) | undefined
    clipboardMocks.pasteText.mockImplementationOnce(() => new Promise((resolve) => {
      finishPaste = resolve
    }))
    const search = wrapper.get('[data-testid="search-input"]')

    dispatchKey(search.element, 'Enter')
    dispatchKey(search.element, 'Enter')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledTimes(1)

    finishPaste?.({ copied: true, pasted: true, requiresElevation: false })
    await flushPromises()
    dispatchKey(search.element, 'Enter')
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledTimes(2)
  })

  it('releases input focus before paste and restores it after copy-only fallback', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    let activeElementAtPaste: Element | null = null
    clipboardMocks.pasteText.mockImplementationOnce(async () => {
      activeElementAtPaste = document.activeElement
      return { copied: true, pasted: false, requiresElevation: false }
    })

    dispatchKey(search.element, 'Enter')
    await flushPromises()

    expect(activeElementAtPaste).not.toBe(search.element)
    expect(document.activeElement).toBe(search.element)
  })

  it('highlights case-insensitive literal matches in the single content line', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('TAURI security')

    const result = wrapper.get('[data-clip-id="clip-3"]')
    expect(result.findAll('.clip-title')).toHaveLength(0)
    expect(result.findAll('.clip-preview')).toHaveLength(0)
    expect(result.get('.clip-content').findAll('mark.search-highlight').map((mark) => mark.text())).toEqual(['tauri', 'security'])
    expect(result.get('.clip-content').text()).toBe('https://v2.tauri.app/security/capabilities/')
  })

  it('shows repeated title and body content only once in each compact result', () => {
    const result = wrapper.get('[data-clip-id="clip-1"]')

    expect(result.get('.clip-content').text()).toContain('Windows 版本')
    expect(result.findAll('.clip-title')).toHaveLength(0)
    expect(result.findAll('.clip-preview')).toHaveLength(0)
    expect(result.text().split('Windows 版本')).toHaveLength(2)
  })

  it('keeps a meaningful distinct title and body on the same compact line', () => {
    const row = wrapper.get('[data-clip-id="clip-1"]')
    const result = row.get('.clip-content')

    expect(result.text()).toMatch(/^周会跟进事项 · 今天的会议重点/)
    expect(row.findAll('.clip-content')).toHaveLength(1)
  })

  it('highlights a direct source-app match without changing its label', async () => {
    await wrapper.get('[data-testid="search-input"]').setValue('MICROSOFT')

    const source = wrapper.get('[data-clip-id="clip-3"] .source-name')
    expect(source.get('mark.search-highlight').text()).toBe('Microsoft')
    expect(source.text()).toBe('Microsoft Edge')
  })

  it('shows a captured application icon without disturbing source-name search highlighting', async () => {
    const sourceAppIcon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3voZ8QAAAABJRU5ErkJggg=='
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'clip-with-app-icon',
      kind: 'text',
      title: '带来源图标的内容',
      content: 'source app icon',
      sourceApp: 'Google Chrome',
      sourceAppIcon,
      copiedAt: '2026-07-18T08:00:00.000Z',
      pinned: false,
      searchTerms: [],
      color: '#337C74',
    }]))
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="search-input"]').setValue('chrome')

    const result = wrapper.get('[data-clip-id="clip-with-app-icon"]')
    expect(result.get('.source-app-icon img').attributes('src')).toBe(sourceAppIcon)
    expect(result.get('.source-name mark.search-highlight').text()).toBe('Chrome')
  })

  it('highlights compatibility-equivalent text while preserving original glyphs', async () => {
    await wrapper.get('[data-testid="search-input"]').setValue('ＴＡＵＲＩ')

    const result = wrapper.get('[data-clip-id="clip-3"]')
    expect(result.get('.clip-content').findAll('mark.search-highlight').map((mark) => mark.text())).toEqual(['tauri'])
  })

  it('keeps contextual Unicode case folding consistent between filtering and highlighting', async () => {
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'clip-greek',
      kind: 'text',
      title: 'ΟΣ',
      content: 'Unicode contextual case',
      sourceApp: 'QA',
      copiedAt: '2026-07-18T08:00:00.000Z',
      pinned: false,
      searchTerms: [],
      color: '#337C74',
    }]))
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="search-input"]').setValue('ΟΣ')

    const contentLine = wrapper.get('[data-clip-id="clip-greek"] .clip-content')
    expect(contentLine.get('mark.search-highlight').text()).toBe('ΟΣ')
    expect(contentLine.text()).toBe('ΟΣ')
  })

  it('centers a compact preview around a match near the end of long content', async () => {
    const content = `${'开头内容'.repeat(60)} needle ${'结尾内容'.repeat(60)}`
    wrapper.unmount()
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'clip-long',
      kind: 'text',
      title: '长正文',
      content,
      sourceApp: 'QA',
      copiedAt: '2026-07-18T08:00:00.000Z',
      pinned: false,
      searchTerms: [],
      color: '#337C74',
    }]))
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="search-input"]').setValue('needle')

    const preview = wrapper.get('[data-clip-id="clip-long"] .clip-content')
    expect(preview.get('mark.search-highlight').text()).toBe('needle')
    expect(preview.text()).toMatch(/^….*needle.*…$/)
    expect(preview.text().length).toBeLessThan(content.length)
  })

  it('makes a pinyin-only search match visible without altering the original text', async () => {
    await wrapper.get('[data-testid="search-input"]').setValue('huiyi')

    const result = wrapper.get('[data-clip-id="clip-1"]')
    expect(result.findAll('mark.search-highlight')).toHaveLength(0)
    expect(result.get('.phonetic-match').text()).toContain('拼音命中')
    expect(result.text()).toContain('周会跟进事项')
  })

  it('keeps the first ten direct-paste hints and shortcuts in sync', async () => {
    const badges = wrapper.findAll('.quick-number')
    expect(badges).toHaveLength(10)
    expect(badges[0].text()).toBe('Alt 1')
    expect(badges[9].text()).toBe('Alt 0')
    expect(wrapper.get('[data-clip-id="clip-10"] .clip-primary').attributes('aria-keyshortcuts')).toContain('Alt+0')

    const search = wrapper.get('[data-testid="search-input"]')
    dispatchKey(search.element, '0', { altKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenLastCalledWith(expect.stringContaining('问题已经收到'))

    dispatchKey(search.element, '1', { ctrlKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenLastCalledWith(expect.stringContaining('问题已经收到'))

    const completedPastes = clipboardMocks.pasteText.mock.calls.length
    dispatchKey(search.element, '1', { altKey: true, ctrlKey: true })
    dispatchKey(search.element, '1', { altKey: true, shiftKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenCalledTimes(completedPastes)
  })

  it('deletes a focused manager result with Delete and keeps undo available', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const row = wrapper.get('[data-manager-clip-id="clip-2"]')
    ;(row.element as HTMLElement).focus()
    dispatchKey(row.element, 'Delete')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-manager-clip-id="clip-2"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="undo-delete"]').text()).toContain('撤销')
    expect(wrapper.get('.undo-toast').attributes('role')).toBe('status')

    await wrapper.get('[data-testid="undo-delete"]').trigger('click')
    expect(wrapper.find('[data-manager-clip-id="clip-2"]').exists()).toBe(true)
  })

  it('clears a transient search before Escape hides the panel', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('tauri')
    await wrapper.get('[data-testid="filter-code"]').trigger('click')

    dispatchKey(search.element, 'Escape')
    await wrapper.vm.$nextTick()
    expect((search.element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')
    expect(windowMocks.runWindowAction).not.toHaveBeenCalled()

    dispatchKey(search.element, 'Escape')
    expect(windowMocks.runWindowAction).toHaveBeenCalledWith('close', undefined, expect.any(Function))
  })

  it('restores search focus after clearing and exposes a persistent panel toggle', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('tauri')
    expect(wrapper.findAll('mark.search-highlight').length).toBeGreaterThan(0)
    const clear = wrapper.get('[aria-label="清空搜索"]')
    ;(clear.element as HTMLElement).focus()
    await clear.trigger('click')
    await wrapper.vm.$nextTick()
    expect(document.activeElement).toBe(search.element)
    expect(wrapper.findAll('mark.search-highlight')).toHaveLength(0)

    const pin = wrapper.get('[data-testid="pin-quick-panel"]')
    expect(pin.attributes('aria-pressed')).toBe('false')
    expect(pin.attributes('title')).toContain('面板常驻')
    expect(pin.find('svg').classes()).toContain('lucide-panel-top-open')
    await pin.trigger('click')
    expect(pin.attributes('aria-pressed')).toBe('true')
    expect(pin.attributes('title')).toContain('取消面板常驻')
    expect(JSON.parse(localStorage.getItem('mypaste-ui-settings-v1') ?? '{}')).toMatchObject({
      quickPanelPinned: true,
    })
  })

  it('moves destination and manager access into the title bar without a redundant footer', () => {
    const chrome = wrapper.get('.panel-chrome')

    expect(wrapper.find('.panel-footer').exists()).toBe(false)
    expect(wrapper.find('.keyboard-legend').exists()).toBe(false)
    expect(chrome.find('[data-testid="paste-target"]').exists()).toBe(true)
    expect(chrome.find('[data-testid="open-library"]').exists()).toBe(true)
    expect(chrome.find('[data-testid="toggle-theme"]').attributes('title')).toBe('切换深色主题')
    expect(chrome.find('[data-testid="open-settings"]').attributes('title')).toBe('打开设置')
    expect(chrome.find('[data-testid="window-minimize"]').attributes('title')).toBe('最小化窗口')
    expect(chrome.find('[data-testid="window-close"]').attributes('title')).toBe('隐藏到系统托盘')
  })

  it('warns when the global shortcut overlaps a familiar Windows paste action', async () => {
    await wrapper.get('[data-testid="open-settings"]').trigger('click')

    expect(wrapper.get('[data-testid="shortcut-conflict"]').text()).toContain('纯文本粘贴')
    expect(wrapper.get('[data-testid="shortcut-recorder"]').attributes('title')).toContain('Ctrl + Shift + V')
  })

  it('keeps only the active filter and selected result actions in the Tab order', () => {
    expect(wrapper.get('[data-testid="filter-all"]').attributes('tabindex')).toBe('0')
    expect(wrapper.get('[data-testid="filter-text"]').attributes('tabindex')).toBe('-1')

    const tabbableResults = wrapper.findAll('.clip-primary').filter((button) => button.attributes('tabindex') === '0')
    expect(tabbableResults).toHaveLength(1)
    expect(tabbableResults[0].element.closest('[data-clip-id]')?.getAttribute('data-clip-id')).toBe('clip-1')
    expect(wrapper.get('[data-testid="preview-clip-clip-1"]').attributes('tabindex')).toBe('0')
    expect(wrapper.get('[data-testid="preview-clip-clip-2"]').attributes('tabindex')).toBe('-1')
  })

  it('moves between content filters with horizontal arrow keys', async () => {
    const all = wrapper.get('[data-testid="filter-all"]')
    ;(all.element as HTMLElement).focus()
    dispatchKey(all.element, 'ArrowRight')
    await wrapper.vm.$nextTick()

    const text = wrapper.get('[data-testid="filter-text"]')
    expect(text.attributes('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(text.element)

    dispatchKey(text.element, 'ArrowLeft')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(all.element)
  })

  it('keeps capture pause available by keyboard without occupying the main chrome', async () => {
    expect(wrapper.find('[data-testid="capture-toggle"]').exists()).toBe(false)

    dispatchKey(wrapper.get('[data-testid="search-input"]').element, 'p', { ctrlKey: true })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('.privacy-banner').text()).toContain('已暂停记录')
  })

  it('pastes directly after the user verifies a preview', async () => {
    await wrapper.get('[data-testid="preview-clip-clip-1"]').trigger('click')
    await wrapper.get('[data-testid="preview-paste"]').trigger('click')
    await flushPromises()

    expect(clipboardMocks.pasteText).toHaveBeenCalledWith(expect.stringContaining('Windows 版本'))
    expect(wrapper.get('.feedback-toast').text()).toContain('Ctrl+V')
  })

  it('copies a clip directly from the manager', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-copy-clip-1"]').trigger('click')
    await flushPromises()

    expect(clipboardMocks.copyText).toHaveBeenCalledWith(expect.stringContaining('Windows 版本'))
  })

  it('replaces the WebView menu with concise actions for a quick-panel clip', async () => {
    const row = wrapper.get('[data-clip-id="clip-2"]')
    const event = dispatchContextMenu(row.element)
    await wrapper.vm.$nextTick()

    expect(event.defaultPrevented).toBe(true)
    const menu = wrapper.get('[data-testid="clip-context-menu"]')
    expect(menu.attributes('role')).toBe('menu')
    expect(menu.findAll('[role="menuitem"]')).toHaveLength(6)
    expect(menu.get('[data-testid="context-paste"]').text()).toContain('粘贴')
    expect(menu.get('[data-testid="context-preview"]').text()).toContain('预览')
    expect(document.activeElement).toBe(menu.get('[data-testid="context-paste"]').element)
    expect(row.classes()).toContain('is-selected')
  })

  it('runs a quick paste context action and dismisses the menu', async () => {
    dispatchContextMenu(wrapper.get('[data-clip-id="clip-1"]').element)
    await wrapper.vm.$nextTick()

    await wrapper.get('[data-testid="context-paste"]').trigger('click')
    await flushPromises()

    expect(clipboardMocks.pasteText).toHaveBeenCalledWith(expect.stringContaining('Windows 版本'))
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
  })

  it('keeps native editing commands for inputs and suppresses the WebView menu on blank chrome', async () => {
    const searchEvent = dispatchContextMenu(wrapper.get('[data-testid="search-input"]').element)
    expect(searchEvent.defaultPrevented).toBe(false)
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)

    const chromeEvent = dispatchContextMenu(wrapper.get('.panel-chrome').element)
    await wrapper.vm.$nextTick()
    expect(chromeEvent.defaultPrevented).toBe(true)
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
  })

  it('suppresses the WebView menu on non-text input controls', async () => {
    await wrapper.get('[aria-label="打开设置"]').trigger('click')
    const toggleEvent = dispatchContextMenu(wrapper.get('[data-testid="launch-at-startup-toggle"]').element)
    await wrapper.vm.$nextTick()

    expect(toggleEvent.defaultPrevented).toBe(true)
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
  })

  it('uses a focused manager menu without showing the redundant preview action', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const row = wrapper.get('[data-manager-clip-id="clip-1"]')
    dispatchContextMenu(row.element)
    await wrapper.vm.$nextTick()

    const menu = wrapper.get('[data-testid="clip-context-menu"]')
    expect(menu.find('[data-testid="context-preview"]').exists()).toBe(false)
    expect(menu.findAll('[role="menuitem"]').map((item) => item.attributes('data-testid'))).toEqual([
      'context-paste', 'context-copy', 'context-pin', 'context-delete',
    ])
    expect(row.attributes('aria-current')).toBe('true')
  })

  it('opens the selected clip menu from the keyboard and restores focus on Escape', async () => {
    const primary = wrapper.get('[data-clip-id="clip-1"] .clip-primary')
    ;(primary.element as HTMLElement).focus()
    dispatchKey(primary.element, 'F10', { shiftKey: true })
    await wrapper.vm.$nextTick()

    const menu = wrapper.get('[data-testid="clip-context-menu"]')
    const first = menu.get('[data-testid="context-paste"]')
    const second = menu.get('[data-testid="context-copy"]')
    expect(document.activeElement).toBe(first.element)

    dispatchKey(first.element, 'ArrowDown')
    expect(document.activeElement).toBe(second.element)
    dispatchKey(second.element, 'Escape')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
    expect(document.activeElement).toBe(primary.element)
    expect(windowMocks.runWindowAction).not.toHaveBeenCalled()
  })

  it('honors the Space shortcut advertised for context-menu preview', async () => {
    const primary = wrapper.get('[data-clip-id="clip-1"] .clip-primary')
    dispatchContextMenu(primary.element)
    await wrapper.vm.$nextTick()
    const preview = wrapper.get('[data-testid="context-preview"]')
    ;(preview.element as HTMLElement).focus()

    dispatchKey(preview.element, ' ')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="preview-panel"]').attributes('data-preview-clip-id')).toBe('clip-1')
  })

  it('closes the menu with Tab without losing focus to the page root', async () => {
    const primary = wrapper.get('[data-clip-id="clip-1"] .clip-primary')
    ;(primary.element as HTMLElement).focus()
    dispatchKey(primary.element, 'F10', { shiftKey: true })
    await wrapper.vm.$nextTick()

    const tabEvent = dispatchKey(wrapper.get('[data-testid="context-paste"]').element, 'Tab')
    await wrapper.vm.$nextTick()

    expect(tabEvent.defaultPrevented).toBe(true)
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(false)
    expect(document.activeElement).toBe(primary.element)
  })

  it('does not let app-wide shortcuts escape an open context menu', async () => {
    const primary = wrapper.get('[data-clip-id="clip-2"] .clip-primary')
    dispatchContextMenu(primary.element)
    await wrapper.vm.$nextTick()
    const menuPaste = wrapper.get('[data-testid="context-paste"]')

    dispatchKey(menuPaste.element, 'k', { ctrlKey: true })
    dispatchKey(menuPaste.element, '1', { altKey: true })
    dispatchKey(menuPaste.element, 'F10', { shiftKey: true })
    await flushPromises()

    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(true)
    expect(document.activeElement).toBe(menuPaste.element)
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('keeps preview context menus paste-only and leaves the clip intact', async () => {
    await wrapper.get('[data-testid="preview-clip-clip-1"]').trigger('click')
    dispatchContextMenu(wrapper.get('[data-testid="preview-panel"]').element)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="context-delete"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-copy"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-paste"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(true)
  })

  it('flips an edge menu away from the pointer instead of placing actions under it', async () => {
    const x = window.innerWidth - 40
    const y = window.innerHeight - 60
    dispatchContextMenu(wrapper.get('[data-clip-id="clip-7"]').element, { clientX: x, clientY: y })
    await wrapper.vm.$nextTick()

    const menu = wrapper.get('[data-testid="clip-context-menu"]')
    const style = menu.attributes('style') ?? ''
    const left = Number.parseFloat(style.match(/left:\s*([\d.]+)px/)?.[1] ?? '')
    const top = Number.parseFloat(style.match(/top:\s*([\d.]+)px/)?.[1] ?? '')
    expect(left + 204).toBeLessThan(x)
    expect(top + 88).toBeLessThan(y)
  })

  it('expires a delete undo after a short recovery window', async () => {
    vi.useFakeTimers()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-delete-clip-1"]').trigger('click')
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)

    await vi.advanceTimersByTimeAsync(6_000)
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(false)
  })

  it('keeps deletion recovery visible while showing independent action feedback', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-delete-clip-1"]').trigger('click')
    await wrapper.get('[data-testid="manager-copy-clip-2"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)
    expect(wrapper.find('.feedback-toast').exists()).toBe(true)
  })

  it('does not change the keyboard selection merely because the panel opens under the pointer', async () => {
    await wrapper.get('[data-clip-id="clip-2"]').trigger('mouseenter')
    expect(wrapper.get('[data-clip-id="clip-1"]').classes()).toContain('is-selected')
  })

  it('shows a delayed text hover preview without changing keyboard selection', async () => {
    vi.useFakeTimers()
    const row = wrapper.get('[data-clip-id="clip-4"]')
    markTextAsTruncated(row)

    await row.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(399)
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await wrapper.vm.$nextTick()
    const preview = wrapper.get('[data-testid="clip-hover-preview"]')
    expect(preview.attributes('data-hover-clip-id')).toBe('clip-4')
    expect(preview.get('[data-testid="clip-hover-preview-text"]').text())
      .toContain('这次更新重点优化了搜索速度、窗口定位和中文输入法下的快捷键体验。')
    expect(wrapper.get('[data-clip-id="clip-1"]').classes()).toContain('is-selected')
    expect(row.classes()).not.toContain('is-selected')

    await row.trigger('mouseleave')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(false)
  })

  it('does not preview a text row whose visible content is not truncated', async () => {
    vi.useFakeTimers()
    const row = wrapper.get('[data-clip-id="clip-4"]')
    const text = row.get('.clip-content-text').element
    Object.defineProperties(text, {
      clientWidth: { configurable: true, value: 240 },
      scrollWidth: { configurable: true, value: 240 },
    })

    await row.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(false)
  })

  it('bounds long hover preview text before mounting it in the panel', async () => {
    wrapper.unmount()
    vi.useFakeTimers()
    const content = '长'.repeat(5_000)
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([{
      id: 'long-hover-text',
      kind: 'text',
      title: '超长文本',
      content,
      sourceApp: 'Editor',
      copiedAt: '2026-07-21T00:00:00.000Z',
      pinned: false,
      searchTerms: [],
      formats: ['text'],
    }]))
    wrapper = mount(App, { attachTo: document.body })

    const row = wrapper.get('[data-clip-id="long-hover-text"]')
    markTextAsTruncated(row)
    await row.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[data-testid="clip-hover-preview-text"]').text())
      .toBe(`${'长'.repeat(4_096)}…`)
  })

  it('shows a larger image area after image hover intent settles', async () => {
    vi.useFakeTimers()
    const row = wrapper.get('[data-clip-id="clip-5"]')

    await row.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()

    const image = wrapper.get('[data-testid="clip-hover-preview-image"] img')
    expect(image.attributes('src')).toBe('/sample-layout.svg')
  })

  it('dismisses an open hover preview when the result list scrolls', async () => {
    vi.useFakeTimers()
    const row = wrapper.get('[data-clip-id="clip-4"]')
    markTextAsTruncated(row)
    await row.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(true)

    await wrapper.get('.clip-list').trigger('scroll')
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(false)
  })

  it('dismisses an open hover preview when the app loses focus', async () => {
    vi.useFakeTimers()
    const row = wrapper.get('[data-clip-id="clip-4"]')
    markTextAsTruncated(row)
    await row.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(true)

    window.dispatchEvent(new Event('blur'))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(false)
  })

  it('refreshes relative timestamps while the panel stays open', async () => {
    wrapper.unmount()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-18T07:42:30.000Z'))
    wrapper = mount(App, { attachTo: document.body })

    const firstMeta = wrapper.get('[data-clip-id="clip-1"] .clip-meta')
    expect(firstMeta.text()).toContain('刚刚')

    await vi.advanceTimersByTimeAsync(60_000)
    await wrapper.vm.$nextTick()

    expect(firstMeta.text()).toContain('1 分钟前')
  })

  it('resets selection to the first result after changing a filter', async () => {
    await wrapper.get('[data-clip-id="clip-7"] .clip-primary').trigger('click')
    await wrapper.get('[data-testid="filter-code"]').trigger('click')

    expect(wrapper.get('[data-clip-id="clip-2"]').classes()).toContain('is-selected')
  })

  it('moves actual focus with result-row arrow navigation', async () => {
    const first = wrapper.get('[data-clip-id="clip-1"] .clip-primary')
    ;(first.element as HTMLElement).focus()
    dispatchKey(first.element, 'ArrowDown')
    await wrapper.vm.$nextTick()

    expect(document.activeElement).toBe(wrapper.get('[data-clip-id="clip-2"] .clip-primary').element)
  })

  it('synchronizes manager selection when a row action receives focus', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const action = wrapper.get('[data-testid="manager-pin-clip-2"]')
    ;(action.element as HTMLElement).focus()
    await action.trigger('focus')
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[data-manager-clip-id="clip-2"]').attributes('aria-current')).toBe('true')
  })

  it('moves to the next manager row after deleting from the context menu', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const rows = wrapper.findAll('[data-manager-clip-id]')
    const deletedId = rows[1].attributes('data-manager-clip-id')
    const nextId = rows[2].attributes('data-manager-clip-id')
    dispatchContextMenu(rows[1].element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-delete"]').trigger('click')
    await flushPromises()

    expect(wrapper.find(`[data-manager-clip-id="${deletedId}"]`).exists()).toBe(false)
    const next = wrapper.get(`[data-manager-clip-id="${nextId}"]`)
    expect(next.attributes('aria-current')).toBe('true')
    expect(document.activeElement).toBe(next.element)
  })

  it('keeps search focus without pointing the combobox at the separate result list', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()

    expect(document.activeElement).toBe(search.element)
    expect(wrapper.get('[data-clip-id="clip-2"]').classes()).toContain('is-selected')
    expect(search.attributes('aria-activedescendant')).toBeUndefined()
  })

  it('starts a clean quick session while preserving manager filters across view detours', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('tauri')
    await wrapper.get('[data-testid="filter-code"]').trigger('click')
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="manager-search-input"]').setValue('Visual Studio Code')
    await wrapper.get('[data-testid="manager-kind-code"]').trigger('click')
    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')

    await wrapper.get('.back-button').trigger('click')
    await wrapper.vm.$nextTick()

    expect((wrapper.get('[data-testid="search-input"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-clip-id="clip-1"]').classes()).toContain('is-selected')

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    expect(wrapper.get('[data-testid="library-section-pinned"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('[data-testid="manager-kind-code"]').attributes('aria-pressed')).toBe('true')
    expect((wrapper.get('[data-testid="manager-search-input"]').element as HTMLInputElement).value).toBe('Visual Studio Code')

    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="settings-open-clipboard"]').trigger('click')

    expect(wrapper.get('[data-testid="library-section-pinned"]').attributes('aria-current')).toBe('page')
    expect(wrapper.get('[data-testid="manager-kind-code"]').attributes('aria-pressed')).toBe('true')
    expect((wrapper.get('[data-testid="manager-search-input"]').element as HTMLInputElement).value).toBe('Visual Studio Code')
  })

  it('clears quick-session state only after the window is successfully hidden', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('tauri')
    await wrapper.get('[data-testid="filter-code"]').trigger('click')

    await wrapper.get('[data-testid="window-close"]').trigger('click')
    await flushPromises()

    expect((search.element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')

    windowMocks.runWindowAction.mockResolvedValueOnce(false)
    await search.setValue('keep on failure')
    await wrapper.get('[data-testid="window-close"]').trigger('click')
    await flushPromises()

    expect((search.element as HTMLInputElement).value).toBe('keep on failure')
  })

  it('serializes titlebar actions and disables the controls while one is running', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await flushPromises()

    let finishAction: ((completed: boolean) => void) | undefined
    windowMocks.runWindowAction.mockImplementationOnce(() => new Promise((resolve) => {
      finishAction = resolve
    }))
    const maximize = wrapper.get('[data-testid="window-toggle-maximize"]')

    await maximize.trigger('click')
    await maximize.trigger('click')

    expect(windowMocks.runWindowAction).toHaveBeenCalledTimes(1)
    expect(maximize.attributes('disabled')).toBeDefined()

    finishAction?.(true)
    await flushPromises()
    expect(maximize.attributes('disabled')).toBeUndefined()
  })

  it('ends an unpinned quick session on blur while preserving a pinned session', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    await search.setValue('tauri')
    window.dispatchEvent(new Event('blur'))
    await wrapper.vm.$nextTick()
    expect((search.element as HTMLInputElement).value).toBe('')

    await wrapper.get('[data-testid="pin-quick-panel"]').trigger('click')
    await flushPromises()
    await search.setValue('keep pinned')
    window.dispatchEvent(new Event('blur'))
    await wrapper.vm.$nextTick()

    expect((search.element as HTMLInputElement).value).toBe('keep pinned')
  })

  it('clears manager search before Escape returns to the quick panel', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const search = wrapper.get('[data-testid="manager-search-input"]')
    await search.setValue('tauri')
    const modeChangesBeforeEscape = windowMocks.setWindowMode.mock.calls.length

    dispatchKey(search.element, 'Escape')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="library-view"]').exists()).toBe(true)
    expect((search.element as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(search.element)
    expect(windowMocks.setWindowMode).toHaveBeenCalledTimes(modeChangesBeforeEscape)
  })

  it('offers an explicit manager search clear action that keeps input focus', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const search = wrapper.get('[data-testid="manager-search-input"]')
    await search.setValue('tauri')

    await wrapper.get('[data-testid="clear-manager-search"]').trigger('click')
    await wrapper.vm.$nextTick()

    expect((search.element as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(search.element)
  })

  it('keeps manager search arrow keys available to the Chinese IME during composition', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const search = wrapper.get('[data-testid="manager-search-input"]')
    ;(search.element as HTMLElement).focus()
    await search.trigger('compositionstart')

    const composingArrow = dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()

    expect(composingArrow.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(search.element)

    await search.trigger('compositionend')
    const navigationArrow = dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()

    expect(navigationArrow.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('.manager-row').element)
  })

  it('restores focus to the recovered result after undoing a deletion', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const deleteButton = wrapper.get('[data-testid="manager-delete-clip-1"]')
    ;(deleteButton.element as HTMLElement).focus()
    await deleteButton.trigger('click')
    const undo = wrapper.get('[data-testid="undo-delete"]')
    ;(undo.element as HTMLElement).focus()

    await undo.trigger('click')
    await wrapper.vm.$nextTick()

    expect(document.activeElement).toBe(wrapper.get('[data-testid="manager-copy-clip-1"]').element)
  })

  it('keeps undo feedback out of modals and uses a safe focus fallback', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const deleteButton = wrapper.get('[data-testid="manager-delete-clip-1"]')
    ;(deleteButton.element as HTMLElement).focus()
    await deleteButton.trigger('click')
    await wrapper.get('[data-testid="library-section-settings"]').trigger('click')
    await wrapper.get('[data-testid="open-sensitive-apps"]').trigger('click')

    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)

    await wrapper.get('[data-testid="undo-delete"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(document.activeElement).toBe(wrapper.get('.back-button').element)
  })

  it('returns focus to manager search when a focused undo action expires', async () => {
    vi.useFakeTimers()
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const deleteButton = wrapper.get('[data-testid="manager-delete-clip-1"]')
    ;(deleteButton.element as HTMLElement).focus()
    await deleteButton.trigger('click')
    const undo = wrapper.get('[data-testid="undo-delete"]')
    ;(undo.element as HTMLElement).focus()

    await vi.advanceTimersByTimeAsync(6_000)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="manager-search-input"]').element)
  })

  it('moves focus to the next manager result when a focused row action deletes an item', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const deleteButton = wrapper.get('[data-testid="manager-delete-clip-1"]')
    ;(deleteButton.element as HTMLElement).focus()

    await deleteButton.trigger('click')
    await wrapper.vm.$nextTick()

    expect(document.activeElement).toBe(wrapper.get('[data-testid="manager-delete-clip-2"]').element)
  })

  it('returns focus to manager search after deleting the only visible result', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    const search = wrapper.get('[data-testid="manager-search-input"]')
    await search.setValue('周会跟进事项')
    const onlyResult = wrapper.get('[data-manager-clip-id="clip-1"]')
    ;(onlyResult.element as HTMLElement).focus()

    dispatchKey(onlyResult.element, 'Delete')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="manager-empty-state"]').exists()).toBe(true)
    expect(document.activeElement).toBe(search.element)
  })

  it('moves focus safely when unpinning from the manager context menu', async () => {
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.get('[data-testid="library-section-pinned"]').trigger('click')
    const unpin = wrapper.get('[data-testid="manager-pin-clip-2"]')
    ;(unpin.element as HTMLElement).focus()

    dispatchContextMenu(unpin.element)
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="context-unpin"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-manager-clip-id="clip-2"]').exists()).toBe(false)
    expect(wrapper.get('[data-manager-clip-id="clip-6"]').attributes('aria-current')).toBe('true')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="manager-pin-clip-6"]').element)
  })

  it('restores quick list scroll position and scrolls selected row into view when closing preview from search', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    dispatchKey(search.element, 'ArrowDown')
    dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()

    const list = wrapper.get('.clip-list').element as HTMLElement
    list.scrollTop = 240
    dispatchKey(search.element, ' ')
    await flushPromises()
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(true)

    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined)
    try {
      dispatchKey(document.activeElement ?? document.body, 'Escape')
      await flushPromises()

      expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(false)
      expect((wrapper.get('.clip-list').element as HTMLElement).scrollTop).toBe(240)
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
      expect(document.activeElement).toBe(wrapper.get('[data-testid="search-input"]').element)
    } finally {
      scrollSpy.mockRestore()
    }
  })

  it('focuses and selects quick search on Ctrl+F and blocks direct paste shortcuts while preview is open', async () => {
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    await search.setValue('周会')
    const rowPrimary = wrapper.get('[data-clip-id="clip-1"] .clip-primary').element as HTMLElement
    rowPrimary.focus()

    const ctrlF = dispatchKey(rowPrimary, 'f', { ctrlKey: true })
    await wrapper.vm.$nextTick()
    expect(ctrlF.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(search.element)
    expect(search.element.selectionStart).toBe(0)
    expect(search.element.selectionEnd).toBe('周会'.length)

    await wrapper.get('[data-testid="preview-clip-clip-1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="preview-panel"]').exists()).toBe(true)

    dispatchKey(document.activeElement ?? document.body, '1', { altKey: true })
    dispatchKey(document.activeElement ?? document.body, '1', { ctrlKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
  })

  it('accepts @ source suggestions with Tab and dismisses only @fragment on Escape before clearing filters', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-21T00:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'wechat', kind: 'text', title: '微信开票', content: '开票信息', sourceApp: '微信',
        copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'feishu', kind: 'text', title: '飞书开票', content: '开票文档', sourceApp: '飞书',
        copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')

    await wrapper.get('[data-testid="filter-text"]').trigger('click')
    await search.setValue('@微 开票')
    expect(wrapper.find('[data-testid="source-suggestions"]').exists()).toBe(true)

    const escape = dispatchKey(search.element, 'Escape')
    await wrapper.vm.$nextTick()
    expect(escape.defaultPrevented).toBe(true)
    expect(search.element.value).toBe('开票')
    expect(wrapper.find('[data-testid="source-suggestions"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="filter-text"]').classes()).toContain('active')

    await search.setValue('@微')
    const tab = dispatchKey(search.element, 'Tab')
    await wrapper.vm.$nextTick()
    expect(tab.defaultPrevented).toBe(true)
    expect(wrapper.get('[data-testid="source-filter-chip"]').text()).toContain('微信')
    expect(wrapper.findAll('[data-clip-id]').map((row) => row.attributes('data-clip-id'))).toEqual(['wechat'])
  })

  it('supports Ctrl+Z undo during the delete window without stealing text-input undo', async () => {
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()

    dispatchKey(search.element, 'Delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-clip-id="clip-1"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)

    const undoEvent = dispatchKey(search.element, 'z', { ctrlKey: true })
    await wrapper.vm.$nextTick()
    expect(undoEvent.defaultPrevented).toBe(true)
    expect(wrapper.find('[data-clip-id="clip-1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(false)

    await search.setValue('周会')
    const rowPrimary = wrapper.get('[data-clip-id="clip-1"] .clip-primary').element as HTMLElement
    rowPrimary.focus()
    dispatchKey(rowPrimary, 'Delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)

    search.element.focus()
    const nativeInputUndo = dispatchKey(search.element, 'z', { ctrlKey: true })
    await wrapper.vm.$nextTick()
    expect(nativeInputUndo.defaultPrevented).toBe(false)
    expect(wrapper.find('[data-testid="undo-delete"]').exists()).toBe(true)
  })

  it('positions hover preview at top for bottom-half rows, supports code/link/file overflow, and clears on keyboard context menu', async () => {
    wrapper.unmount()
    vi.useFakeTimers()
    const copiedAt = '2026-07-24T03:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'code-clip', kind: 'code', title: '代码片段', content: 'const answer = 42;\nconsole.log(answer);',
        sourceApp: 'VS Code', copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'link-clip', kind: 'link', title: '超长文档链接', content: 'https://example.com/docs/quickpaste/very/long/path',
        sourceApp: 'Chrome', copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'file-clip', kind: 'file', title: '交付清单.zip 等 2 个文件', content: '交付清单.zip',
        sourceApp: '资源管理器', copiedAt, pinned: false, searchTerms: [], formats: ['files'],
        files: [
          { path: 'C:\\Work\\交付清单.zip', name: '交付清单.zip', directory: false, exists: true },
          { path: 'C:\\Work\\说明.md', name: '说明.md', directory: false, exists: true },
        ],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    const stage = wrapper.get('.content-stage').element as HTMLElement
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 300, left: 0, right: 400, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}),
    })

    const codeRow = wrapper.get('[data-clip-id="code-clip"]')
    markTextAsTruncated(codeRow)
    vi.spyOn(codeRow.element, 'getBoundingClientRect').mockReturnValue({
      top: 220, bottom: 260, left: 0, right: 400, width: 400, height: 40, x: 0, y: 220, toJSON: () => ({}),
    })
    await codeRow.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()

    const codePreview = wrapper.get('[data-testid="clip-hover-preview"]')
    expect(codePreview.classes()).toContain('is-top')
    expect(codePreview.classes()).toContain('is-code')
    expect(codePreview.get('[data-testid="clip-hover-preview-text"]').text()).toContain('const answer = 42;')

    // Opening the context menu via keyboard clears hover preview immediately.
    const codePrimary = codeRow.get('.clip-primary').element as HTMLElement
    codePrimary.focus()
    dispatchKey(codePrimary, 'ContextMenu')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="clip-context-menu"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="clip-hover-preview"]').exists()).toBe(false)
    dispatchKey(document.activeElement ?? document.body, 'Escape')
    await wrapper.vm.$nextTick()

    const linkRow = wrapper.get('[data-clip-id="link-clip"]')
    markTextAsTruncated(linkRow)
    vi.spyOn(linkRow.element, 'getBoundingClientRect').mockReturnValue({
      top: 20, bottom: 60, left: 0, right: 400, width: 400, height: 40, x: 0, y: 20, toJSON: () => ({}),
    })
    await linkRow.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()
    const linkPreview = wrapper.get('[data-testid="clip-hover-preview"]')
    expect(linkPreview.classes()).not.toContain('is-top')
    expect(linkPreview.get('[data-testid="clip-hover-preview-text"]').text()).toContain('https://example.com/docs/quickpaste')

    const fileRow = wrapper.get('[data-clip-id="file-clip"]')
    markTextAsTruncated(fileRow)
    await fileRow.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(400)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="clip-hover-preview-text"]').text()).toContain('C:\\Work\\交付清单.zip')
  })

  it('reveals direct-paste badges while Alt or Ctrl is held and marks single-click paste pointer state', async () => {
    const panel = wrapper.get('.quick-panel')
    expect(panel.classes()).not.toContain('show-direct-shortcuts')
    expect(panel.classes()).not.toContain('is-single-click-paste')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }))
    await wrapper.vm.$nextTick()
    expect(panel.classes()).toContain('show-direct-shortcuts')

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false }))
    await wrapper.vm.$nextTick()
    expect(panel.classes()).not.toContain('show-direct-shortcuts')

    await wrapper.get('[data-testid="open-settings"]').trigger('click')
    await wrapper.get('[data-testid="settings-single-click-paste"]').setValue(true)
    await wrapper.get('.back-button').trigger('click')
    await flushPromises()
    expect(wrapper.get('.quick-panel').classes()).toContain('is-single-click-paste')
  })

  it('provides type-specific quick actions in ClipPreview and tooltips in LibraryManager', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-24T03:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'link-item', kind: 'link', title: '文档链接', content: 'https://example.com/guide',
        sourceApp: 'Edge', copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
      {
        id: 'file-item', kind: 'file', title: '报告.pdf', content: '报告.pdf',
        sourceApp: '资源管理器', copiedAt, pinned: false, searchTerms: [], formats: ['files'],
        files: [{ path: 'C:\\Docs\\报告.pdf', name: '报告.pdf', directory: false, exists: true }],
      },
      {
        id: 'image-item', kind: 'image', title: '截图', content: '', imageUrl: 'data:image/png;base64,AAAA',
        sourceApp: '截图工具', copiedAt, pinned: false, searchTerms: [], formats: ['image'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="preview-clip-link-item"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="preview-open-link"]').trigger('click')
    await flushPromises()
    expect(systemMocks.openExternalLink).toHaveBeenCalledWith('https://example.com/guide')
    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="preview-clip-file-item"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="preview-reveal-file"]').trigger('click')
    await flushPromises()
    expect(systemMocks.revealFilePath).toHaveBeenCalledWith('C:\\Docs\\报告.pdf')
    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="preview-clip-image-item"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="preview-save-image"]').trigger('click')
    await flushPromises()
    expect(systemMocks.saveClipboardImage).toHaveBeenCalledWith('data:image/png;base64,AAAA')
    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.manager-theme').attributes('title')).toBeTruthy()
    expect(wrapper.get('[data-testid="window-toggle-maximize"]').attributes('title')).toBeTruthy()
    expect(wrapper.get('[data-testid="manager-pin-link-item"]').attributes('title')).toBeTruthy()
    expect(wrapper.get('[data-testid="manager-delete-link-item"]').attributes('title')).toBeTruthy()
  })

  it('guards keyCode 229 IME frames, sensitive-apps modal IME, and quick-panel permanent snippet delete focus', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-24T03:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'perm-1', kind: 'text', title: '永久片段一', content: 'snippet 1', sourceApp: 'QuickPaste',
        copiedAt, pinned: false, permanent: true, searchTerms: [], formats: ['text'],
      },
      {
        id: 'normal-2', kind: 'text', title: '普通记录二', content: 'normal 2', sourceApp: 'Notepad',
        copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    // keyCode 229 IME boundary frame must not trigger paste.
    const search = wrapper.get<HTMLInputElement>('[data-testid="search-input"]')
    search.element.focus()
    const ime229 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(ime229, 'keyCode', { value: 229 })
    search.element.dispatchEvent(ime229)
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()

    // Deleting a permanent snippet from QuickPanel restores QuickPanel focus after confirm.
    const permRowPrimary = wrapper.get('[data-clip-id="perm-1"] .clip-primary').element as HTMLElement
    permRowPrimary.focus()
    dispatchKey(permRowPrimary, 'Delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-permanent-delete-confirmation"]').exists()).toBe(true)

    await wrapper.get('[data-testid="manager-confirm-delete-permanent"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-clip-id="perm-1"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-clip-id="normal-2"] .clip-primary').element)

    // Sensitive-apps modal input guards IME composition and resets on compositioncancel/blur.
    await wrapper.get('[data-testid="open-settings"]').trigger('click')
    await wrapper.get('[data-testid="open-sensitive-apps"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid="sensitive-app-input"]')
    await input.setValue('KeePassXC')
    await input.trigger('compositionstart')
    await wrapper.get('.sensitive-app-form').trigger('submit')
    dispatchKey(input.element, 'Escape')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="sensitive-apps-dialog"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="sensitive-apps-dialog"]').text()).not.toContain('KeePassXC')

    await input.trigger('compositioncancel')
    await wrapper.get('.sensitive-app-form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="sensitive-apps-dialog"]').text()).toContain('KeePassXC')
  })

  it('shows quick-panel pinned/permanent indicators, highlights pinned manager buttons, and styles urgent toasts', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-24T03:00:00.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'pinned-clip', kind: 'text', title: '固定条', content: 'pinned', sourceApp: 'Notes',
        copiedAt, pinned: true, searchTerms: [], formats: ['text'],
      },
      {
        id: 'permanent-clip', kind: 'text', title: '永久条', content: 'permanent', sourceApp: 'QuickPaste',
        copiedAt, pinned: false, permanent: true, searchTerms: [], formats: ['text'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    expect(wrapper.find('[data-testid="quick-pinned-indicator-pinned-clip"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="quick-permanent-indicator-permanent-clip"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="quick-pinned-indicator-permanent-clip"]').exists()).toBe(false)

    clipboardMocks.copyText.mockResolvedValueOnce(false)
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()
    dispatchKey(search.element, 'c', { ctrlKey: true })
    await flushPromises()
    const urgentToast = wrapper.get('.feedback-toast')
    expect(urgentToast.classes()).toContain('is-urgent')
    expect(urgentToast.attributes('role')).toBe('alert')

    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="manager-pin-pinned-clip"]').classes()).toContain('active')
    expect(wrapper.get('[data-testid="manager-pin-permanent-clip"]').classes()).not.toContain('active')
    expect(wrapper.get('[data-manager-clip-id="permanent-clip"]').classes()).toContain('has-snippet-edit')
    expect(wrapper.get('[data-testid="manager-edit-snippet-permanent-clip"]').attributes('title')).toBeTruthy()
  })

  it('dynamically switches direct-paste badges to Ctrl 1..0 when Ctrl is held and restores Alt 1..0', async () => {
    const badges = () => wrapper.findAll('.quick-number').map((badge) => badge.text())
    expect(badges()[0]).toBe('Alt 1')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.quick-panel').classes()).toContain('show-direct-shortcuts')
    expect(badges()[0]).toBe('Ctrl 1')

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', ctrlKey: false }))
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.quick-panel').classes()).not.toContain('show-direct-shortcuts')
    expect(badges()[0]).toBe('Alt 1')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.quick-panel').classes()).toContain('show-direct-shortcuts')
    expect(badges()[0]).toBe('Alt 1')
  })

  it('cycles quick category filters with Ctrl+Tab / Ctrl+Shift+Tab and guards IME, preview, and library views', async () => {
    const search = wrapper.get('[data-testid="search-input"]')
    ;(search.element as HTMLElement).focus()

    // Forward cycle: all -> text -> code
    expect(dispatchKey(search.element, 'Tab', { ctrlKey: true }).defaultPrevented).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-text"]').attributes('aria-pressed')).toBe('true')

    expect(dispatchKey(search.element, 'Tab', { ctrlKey: true }).defaultPrevented).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-code"]').attributes('aria-pressed')).toBe('true')

    // Reverse cycle wraps: code -> text -> all -> pinned
    expect(dispatchKey(search.element, 'Tab', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-text"]').attributes('aria-pressed')).toBe('true')

    expect(dispatchKey(search.element, 'Tab', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')

    expect(dispatchKey(search.element, 'Tab', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-pinned"]').attributes('aria-pressed')).toBe('true')

    // Ignored during IME composition.
    expect(dispatchKey(search.element, 'Tab', { ctrlKey: true, isComposing: true }).defaultPrevented).toBe(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-pinned"]').attributes('aria-pressed')).toBe('true')

    // Ignored while preview is open.
    await wrapper.get('[data-testid="filter-all"]').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.get('.row-actions button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(dispatchKey(document.body, 'Tab', { ctrlKey: true }).defaultPrevented).toBe(false)
    dispatchKey(document.body, 'Escape')
    await wrapper.vm.$nextTick()

    // Search help documents Ctrl+Tab.
    await wrapper.get('[data-testid="search-help-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="quick-search-help"]').text()).toContain('Ctrl+Tab')
    await wrapper.get('[data-testid="search-help-toggle"]').trigger('click')

    // Ignored in library view.
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(dispatchKey(document.body, 'Tab', { ctrlKey: true }).defaultPrevented).toBe(false)
  })

  it('distinguishes empty category state from no-results, shows filter result count, exact timestamp titles, and checked manager rows', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-24T03:20:31.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'only-text', kind: 'text', title: '单条文本', content: 'hello world', sourceApp: 'Notes',
        copiedAt, pinned: false, searchTerms: [], formats: ['text'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    // Unfiltered all hides quick-filter-count; quick timestamp exposes exact title.
    expect(wrapper.find('[data-testid="quick-filter-count"]').exists()).toBe(false)
    expect(wrapper.get('[data-clip-id="only-text"] .clip-time').attributes('title'))
      .toBe(formatExactTimestamp(copiedAt, 'zh-CN'))

    // Non-all filter shows quick-filter-count and empty-category state when empty.
    await wrapper.get('[data-testid="filter-pinned"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="quick-filter-count"]').text()).toBe('0 条')
    expect(wrapper.find('[data-testid="empty-category"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="no-results"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="empty-category"]').text()).toContain('还没有固定的内容')

    // Clicking "查看全部" returns to all clips.
    await wrapper.get('[data-testid="empty-category"] button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="filter-all"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-clip-id="only-text"]').exists()).toBe(true)

    // Searching an unmatched term falls into no-results (not empty-category) and shows count 0.
    await wrapper.get('[data-testid="search-input"]').setValue('zzz-no-match')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="quick-filter-count"]').text()).toBe('0 条')
    expect(wrapper.find('[data-testid="no-results"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="empty-category"]').exists()).toBe(false)

    // Library manager timestamp carries exact title and checked row gets .is-checked class.
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-manager-clip-id="only-text"] .manager-time').attributes('title'))
      .toBe(formatExactTimestamp(copiedAt, 'zh-CN'))
    expect(wrapper.get('[data-manager-clip-id="only-text"]').classes()).not.toContain('is-checked')

    await wrapper.get('[data-testid="manager-select-only-text"]').trigger('change')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-manager-clip-id="only-text"]').classes()).toContain('is-checked')
  })

  it('pastes rich clips as plain text with Shift+Enter in quick panel and manager, and supports manager PageDown/PageUp', async () => {
    wrapper.unmount()
    const manyItems = [
      {
        id: 'rich-1',
        kind: 'text',
        title: '富文本',
        content: 'Plain version',
        html: '<strong>Plain version</strong>',
        formats: ['text', 'html'],
        sourceApp: 'Word',
        copiedAt: '2026-07-24T03:59:00.000Z',
        pinned: false,
        searchTerms: [],
      },
      {
        id: 'img-1',
        kind: 'image',
        title: '截图',
        content: '截图',
        imageUrl: 'data:image/png;base64,AA==',
        dimensions: '800 × 600',
        formats: ['image'],
        sourceApp: 'Snipping Tool',
        copiedAt: '2026-07-24T03:58:00.000Z',
        pinned: false,
        searchTerms: [],
      },
      ...Array.from({ length: 10 }, (_, idx) => ({
        id: `extra-${idx + 1}`,
        kind: 'text' as const,
        title: `条目 ${idx + 1}`,
        content: `Content ${idx + 1}`,
        formats: ['text' as const],
        sourceApp: 'Notepad',
        copiedAt: `2026-07-24T03:${String(40 - idx).padStart(2, '0')}:00.000Z`,
        pinned: false,
        searchTerms: [],
      })),
    ]
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify(manyItems))
    wrapper = mount(App, { attachTo: document.body })

    // Search help documents Shift+Enter plain paste.
    await wrapper.get('[data-testid="search-help-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="quick-search-help"]').text()).toContain('Shift+Enter')
    await wrapper.get('[data-testid="search-help-toggle"]').trigger('click')

    // Shift+Enter on rich clip pastes plain text via pasteText instead of pasteFormats.
    const search = wrapper.get('[data-testid="search-input"]')
    dispatchKey(search.element, 'Enter', { shiftKey: true, isComposing: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()

    dispatchKey(search.element, 'Enter', { shiftKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenLastCalledWith('Plain version')
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()

    // Shift+Enter on the primary button inside ClipPreview also pastes plain text consistently,
    // while ignoring IME composition and extra modifier combinations.
    await wrapper.get('[data-testid="preview-clip-rich-1"]').trigger('click')
    await wrapper.vm.$nextTick()
    clipboardMocks.pasteText.mockClear()
    clipboardMocks.pasteFormats.mockClear()
    const previewPreserveButton = wrapper.get('[data-testid="preview-paste-preserve"]')
    await previewPreserveButton.trigger('keydown', { key: 'Enter', shiftKey: true, isComposing: true })
    await previewPreserveButton.trigger('keydown', { key: 'Enter', shiftKey: true, ctrlKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).not.toHaveBeenCalled()
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()
    await previewPreserveButton.trigger('keydown', { key: 'Enter', shiftKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenLastCalledWith('Plain version')
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await wrapper.vm.$nextTick()

    // Plain Enter still preserves formatting.
    dispatchKey(search.element, 'Enter')
    await flushPromises()
    expect(clipboardMocks.pasteFormats).toHaveBeenLastCalledWith('Plain version', '<strong>Plain version</strong>', undefined)

    // Shift+Enter on image safely falls back to pasteImage.
    dispatchKey(search.element, 'ArrowDown')
    await wrapper.vm.$nextTick()
    dispatchKey(search.element, 'Enter', { shiftKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteImage).toHaveBeenLastCalledWith('data:image/png;base64,AA==')

    // Library manager supports Shift+Enter plain paste and PageDown/PageUp navigation.
    await wrapper.get('[data-testid="open-library"]').trigger('click')
    await wrapper.vm.$nextTick()
    const richRow = wrapper.get('[data-manager-clip-id="rich-1"]')
    ;(richRow.element as HTMLElement).focus()
    clipboardMocks.pasteText.mockClear()
    clipboardMocks.pasteFormats.mockClear()
    dispatchKey(richRow.element, 'Enter', { shiftKey: true })
    await flushPromises()
    expect(clipboardMocks.pasteText).toHaveBeenLastCalledWith('Plain version')
    expect(clipboardMocks.pasteFormats).not.toHaveBeenCalled()

    const firstRow = wrapper.get('[data-manager-clip-id="img-1"]')
    ;(firstRow.element as HTMLElement).focus()
    dispatchKey(firstRow.element, 'PageDown')
    await wrapper.vm.$nextTick()
    expect(document.activeElement?.getAttribute('data-manager-clip-id')).toBe('extra-7')

    dispatchKey(document.activeElement as Element, 'PageUp')
    await wrapper.vm.$nextTick()
    expect(document.activeElement?.getAttribute('data-manager-clip-id')).toBe('img-1')
  })

  it('shows code language label, exact timestamp tooltip, and content stats in ClipPreview', async () => {
    wrapper.unmount()
    const copiedAt = '2026-07-24T03:20:31.000Z'
    localStorage.setItem('mypaste-demo-items-v1', JSON.stringify([
      {
        id: 'code-preview-1',
        kind: 'code',
        title: 'app.ts',
        content: 'const a: number = 1\nconst b: number = 2',
        sourceApp: 'VS Code',
        copiedAt,
        pinned: false,
        searchTerms: [],
        formats: ['text'],
      },
      {
        id: 'img-preview-1',
        kind: 'image',
        title: '首页截图',
        content: '首页截图',
        dimensions: '1920 × 1080',
        imageUrl: 'data:image/png;base64,AA==',
        sourceApp: 'Snipping Tool',
        copiedAt,
        pinned: false,
        searchTerms: [],
        formats: ['image'],
      },
    ]))
    wrapper = mount(App, { attachTo: document.body })

    await wrapper.get('[data-testid="preview-clip-code-preview-1"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="preview-type"]').text()).toBe('代码 · TypeScript')
    expect(wrapper.get('[data-testid="preview-stats"]').text()).toBe('39 字符 · 2 行')
    expect(wrapper.get('.preview-heading p span[title]').attributes('title'))
      .toBe(formatExactTimestamp(copiedAt, 'zh-CN'))

    await wrapper.get('[data-testid="close-preview"]').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-testid="preview-clip-img-preview-1"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.preview-image-title').text()).toContain('1920 × 1080')
    expect(wrapper.get('.preview-image-title').attributes('title'))
      .toContain(formatExactTimestamp(copiedAt, 'zh-CN'))
  })

  it('skips redundant hover-preview clear emits during list scroll and idle mouseleave', async () => {
    const quickPanel = wrapper.findComponent({ name: 'QuickPanel' })
    const list = wrapper.get('#clipboard-results')
    const firstRow = wrapper.get('[data-clip-id="clip-1"]')

    const beforeCount = quickPanel.emitted('hoverPreviewClip')?.length ?? 0
    await list.trigger('scroll')
    await firstRow.trigger('mouseleave')
    await list.trigger('scroll')
    const afterCount = quickPanel.emitted('hoverPreviewClip')?.length ?? 0

    expect(afterCount).toBe(beforeCount)
  })
})
