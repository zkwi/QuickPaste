import { nextTick } from 'vue'
import { captureShortcut } from '../domain/shortcut'
import type { ClipboardItem, ClipKindFilter } from '../domain/clipboard'

type AppView = 'quick' | 'library'
type LibrarySection = 'all' | 'pinned' | 'images' | 'settings'

export interface GlobalKeyboardState {
  modalOverlayOpen: boolean
  pendingRetentionChange: boolean
  clearHistoryOpen: boolean
  sensitiveAppsOpen: boolean
  collectionDeleteOpen: boolean
  permanentSnippetDeleteOpen: boolean
  snippetEditorOpen: boolean
  managerBulkDeleteOpen: boolean
  shortcutRecording: boolean
  isComposing: boolean
  onboardingStep: number
  clipContextMenuOpen: boolean
  previewId: string | null
  currentView: AppView
  collectionEditorOpen: boolean
  librarySection: LibrarySection
  managerSelectedCount: number
  managerQuery: string
  query: string
  quickSourceFilter: string
  sourceFragmentActive: boolean
  activeFilter: ClipKindFilter
  captureAvailability: 'starting' | 'available' | 'unavailable'
  searchInput: HTMLInputElement | null
  managerSearchInput: HTMLInputElement | null
  sourceSuggestions: string[]
  sourceSuggestionIndex: number
  visibleItems: ClipboardItem[]
  selectedClip: ClipboardItem | null
  hasPendingSearch: boolean
  canUndoDelete: boolean
}

export interface GlobalKeyboardActions {
  closeRetentionChange: () => void
  closeClearHistory: () => void
  closeSensitiveApps: () => void
  closeDeleteCollection: () => void
  closeDeletePermanentSnippet: () => void
  closeSnippetEditor: () => void
  closeManagerBulkDelete: () => void
  cancelShortcutRecording: (announce?: boolean) => void
  applyRecordedShortcut: (shortcut: string) => Promise<void>
  finishOnboarding: () => void
  closeClipContextMenu: (restoreFocus?: boolean) => void
  openKeyboardContextMenu: (target: Element) => boolean
  closePreview: () => void
  dismissSearchHelp: () => boolean
  closeCollectionEditor: () => void
  clearManagerSelection: () => void
  clearManagerSearch: () => void
  returnToQuickPanel: () => Promise<void>
  clearQuickSourceFragment: () => void
  clearSearchAndFocus: (resetFilter?: boolean) => void
  performWindowClose: () => void
  undoDelete: () => void
  toggleCapturePaused: () => void
  openLibrary: () => void
  selectLibraryAll: () => void
  focusManagerSearch: () => void
  selectAllManagerMatches: () => void
  preservesNativeManagerSelectionKeys: (target: EventTarget | null) => boolean
  moveSourceSuggestion: (direction: number) => void
  selectSourceSuggestion: (source: string) => void
  clearQuickSourceFilter: () => void
  pasteSelectedClip: (plainOnly?: boolean) => void
  pasteDirectClip: (index: number) => void
  copySelectedClip: () => void
  copyPreviewClip: () => void
  deleteClip: (id: string) => void
  selectWithKeyboard: (delta: number, moveFocus?: boolean) => void
  selectIndexWithKeyboard: (index: number, moveFocus?: boolean) => void
  cycleQuickFilter: (direction: 1 | -1) => void
  openPreview: (id: string) => void
}

const PAGE_NAVIGATION_STEP = 5
const DIRECT_PASTE_ITEM_COUNT = 10

function isImeComposing(event: KeyboardEvent, composing: boolean): boolean {
  return event.isComposing || event.keyCode === 229 || composing
}

export function useGlobalKeyboard(
  getState: () => GlobalKeyboardState,
  actions: GlobalKeyboardActions,
) {
  function handleKeydown(event: KeyboardEvent) {
    const state = getState()
    if (state.modalOverlayOpen) {
      if (event.key === 'Escape' && !isImeComposing(event, state.isComposing)) {
        event.preventDefault()
        if (state.pendingRetentionChange) actions.closeRetentionChange()
        else if (state.clearHistoryOpen) actions.closeClearHistory()
        else if (state.sensitiveAppsOpen) actions.closeSensitiveApps()
        else if (state.collectionDeleteOpen) actions.closeDeleteCollection()
        else if (state.permanentSnippetDeleteOpen) actions.closeDeletePermanentSnippet()
        else if (state.snippetEditorOpen) actions.closeSnippetEditor()
        else if (state.managerBulkDeleteOpen) actions.closeManagerBulkDelete()
      }
      return
    }

    if (state.shortcutRecording) {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        actions.cancelShortcutRecording(true)
        return
      }
      const shortcut = captureShortcut(event)
      if (shortcut) void actions.applyRecordedShortcut(shortcut)
      return
    }

    if (isImeComposing(event, state.isComposing)) {
      if (event.key === ' ' && state.previewId) event.preventDefault()
      return
    }
    if (state.onboardingStep >= 0) {
      if (event.key === 'Escape') actions.finishOnboarding()
      return
    }

    if (state.clipContextMenuOpen) {
      if (event.key === 'Escape') {
        event.preventDefault()
        actions.closeClipContextMenu(true)
      } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault()
      }
      return
    }

    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const target = event.target instanceof Element ? event.target : null
      if (target && actions.openKeyboardContextMenu(target)) {
        event.preventDefault()
        return
      }
    }

    if (event.key === 'Escape') {
      if (state.previewId) {
        event.preventDefault()
        actions.closePreview()
      } else if (state.currentView === 'quick' && actions.dismissSearchHelp()) {
        event.preventDefault()
      } else if (state.currentView === 'library') {
        event.preventDefault()
        if (state.collectionEditorOpen) actions.closeCollectionEditor()
        else if (state.librarySection !== 'settings' && state.managerSelectedCount > 0) actions.clearManagerSelection()
        else if (state.librarySection !== 'settings' && state.managerQuery) actions.clearManagerSearch()
        else void actions.returnToQuickPanel()
      } else if (!event.shiftKey && state.sourceFragmentActive) {
        event.preventDefault()
        actions.clearQuickSourceFragment()
      } else if (!event.shiftKey && (state.query || state.quickSourceFilter || state.activeFilter !== 'all')) {
        event.preventDefault()
        actions.clearSearchAndFocus(true)
      } else {
        event.preventDefault()
        actions.performWindowClose()
      }
      return
    }

    if (state.canUndoDelete
      && !state.previewId
      && event.ctrlKey
      && !event.altKey
      && !event.shiftKey
      && !event.metaKey
      && event.key.toLocaleLowerCase() === 'z') {
      const target = event.target instanceof HTMLElement ? event.target : null
      const isEmptyQuickSearch = state.currentView === 'quick'
        && target === state.searchInput
        && !state.query
      const isEmptyManagerSearch = state.currentView === 'library'
        && target === state.managerSearchInput
        && !state.managerQuery
      if (!actions.preservesNativeManagerSelectionKeys(target) || isEmptyQuickSearch || isEmptyManagerSearch) {
        event.preventDefault()
        if (!event.repeat) actions.undoDelete()
        return
      }
    }

    if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLocaleLowerCase() === 'p') {
      event.preventDefault()
      if (state.captureAvailability === 'available') actions.toggleCapturePaused()
      return
    }

    if (event.ctrlKey && event.key.toLocaleLowerCase() === 'l') {
      event.preventDefault()
      if (state.currentView === 'quick') actions.openLibrary()
      else {
        actions.selectLibraryAll()
        actions.focusManagerSearch()
      }
      return
    }

    if (state.currentView === 'quick'
      && event.ctrlKey
      && !event.altKey
      && !event.shiftKey
      && !event.metaKey
      && ['f', 'k'].includes(event.key.toLocaleLowerCase())) {
      event.preventDefault()
      nextTick(() => {
        state.searchInput?.focus()
        state.searchInput?.select()
      })
      return
    }

    if (state.currentView === 'library'
      && state.librarySection !== 'settings'
      && event.ctrlKey
      && !event.altKey
      && !event.shiftKey
      && !event.metaKey
      && ['f', 'k'].includes(event.key.toLocaleLowerCase())) {
      event.preventDefault()
      actions.focusManagerSearch()
      return
    }

    if (state.currentView === 'library'
      && state.librarySection !== 'settings'
      && event.ctrlKey
      && !event.altKey
      && !event.shiftKey
      && event.key.toLocaleLowerCase() === 'a'
      && !actions.preservesNativeManagerSelectionKeys(event.target)) {
      event.preventDefault()
      actions.selectAllManagerMatches()
      return
    }

    if (state.currentView !== 'quick') return
    if (!state.previewId
      && event.ctrlKey
      && !event.altKey
      && !event.metaKey
      && event.key === 'Tab') {
      event.preventDefault()
      actions.cycleQuickFilter(event.shiftKey ? -1 : 1)
      return
    }
    const eventTarget = event.target instanceof HTMLElement ? event.target : null
    const resultPrimary = eventTarget?.closest<HTMLElement>('.clip-primary') ?? null
    const isSearchTarget = eventTarget === state.searchInput
    const isResultNavigationTarget = isSearchTarget || resultPrimary !== null
    const copyShortcut = event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
      && event.key.toLowerCase() === 'c'

    if (copyShortcut && state.previewId && eventTarget?.closest('[data-preview-clip-id]')) {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed) return
      event.preventDefault()
      if (!event.repeat) actions.copyPreviewClip()
      return
    }

    const plainSpace = event.key === ' ' && !event.ctrlKey && !event.altKey && !event.metaKey
    if (plainSpace && state.previewId) {
      event.preventDefault()
      if (!event.repeat) actions.closePreview()
      return
    }

    if (isResultNavigationTarget && !event.altKey && !event.metaKey) {
      const searchHasSelection = isSearchTarget
        && state.searchInput?.selectionStart !== state.searchInput?.selectionEnd
      if (copyShortcut && !searchHasSelection && (state.selectedClip || state.hasPendingSearch)) {
        event.preventDefault()
        if (!event.repeat) actions.copySelectedClip()
        return
      }
      if (state.selectedClip && !event.ctrlKey && event.key === 'Delete'
        && (event.shiftKey || !isSearchTarget || !state.query)) {
        event.preventDefault()
        if (!event.repeat) actions.deleteClip(state.selectedClip.id)
        return
      }
    }

    if (isSearchTarget && state.sourceSuggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        actions.moveSourceSuggestion(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (event.key === 'Enter'
        || (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey)) {
        event.preventDefault()
        const source = state.sourceSuggestions[state.sourceSuggestionIndex]
        if (source) actions.selectSourceSuggestion(source)
        return
      }
    }

    if (isSearchTarget && event.key === 'Backspace' && !state.query && state.quickSourceFilter) {
      event.preventDefault()
      actions.clearQuickSourceFilter()
      return
    }

    const hasExactDirectPasteModifier = event.altKey !== event.ctrlKey && !event.shiftKey && !event.metaKey
    if (!state.previewId && hasExactDirectPasteModifier && /^[0-9]$/.test(event.key)) {
      event.preventDefault()
      const directIndex = event.key === '0' ? DIRECT_PASTE_ITEM_COUNT - 1 : Number(event.key) - 1
      if (state.hasPendingSearch || state.visibleItems[directIndex]) {
        actions.pasteDirectClip(directIndex)
      }
      return
    }

    if (isResultNavigationTarget && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      actions.selectWithKeyboard(event.key === 'ArrowDown' ? 1 : -1, resultPrimary !== null)
      return
    }
    if (isResultNavigationTarget && (event.key === 'PageDown' || event.key === 'PageUp')) {
      event.preventDefault()
      actions.selectWithKeyboard(event.key === 'PageDown' ? PAGE_NAVIGATION_STEP : -PAGE_NAVIGATION_STEP, resultPrimary !== null)
      return
    }
    if (resultPrimary && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault()
      actions.selectIndexWithKeyboard(event.key === 'Home' ? 0 : state.visibleItems.length - 1, true)
      return
    }
    if (isResultNavigationTarget
      && event.key === 'Enter'
      && !event.ctrlKey
      && !event.altKey
      && !event.metaKey
      && (state.selectedClip || state.hasPendingSearch)) {
      event.preventDefault()
      actions.pasteSelectedClip(event.shiftKey)
      return
    }
    if (plainSpace && state.selectedClip && (resultPrimary || (isSearchTarget && !state.query))) {
      event.preventDefault()
      if (!event.repeat) actions.openPreview(state.selectedClip.id)
    }
  }

  return { handleKeydown }
}
