<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Bookmark, CircleHelp, Database, Eye, Keyboard, LayoutList, LoaderCircle, Minus, Moon, PanelTopClose, PanelTopOpen, Pin, Search, Settings2, ShieldCheck, Sun, X } from 'lucide-vue-next'
import { formatExactTimestamp, formatRelativeTime, type ClipboardItem, type ClipKindFilter } from '../domain/clipboard'
import { displayShortcut } from '../domain/shortcut'
import type { WindowAction } from '../platform/window'
import ClipImageThumbnail from './ClipImageThumbnail.vue'
import SourceAppIcon from './SourceAppIcon.vue'
import type { QuickPanelHelpers, QuickPanelState } from './QuickPanel.types'

const props = defineProps<{ state: QuickPanelState; helpers: QuickPanelHelpers }>()
const emit = defineEmits<{
  togglePin: []
  toggleTheme: []
  openLibrary: [section?: 'settings']
  windowAction: [action: WindowAction]
  resumeCapture: []
  updateQuery: [value: string]
  compositionStart: []
  compositionEnd: []
  compositionBlur: []
  clearSearch: [resetFilter?: boolean]
  clearSource: []
  selectSource: [source: string]
  setFilter: [filter: ClipKindFilter]
  filterKeydown: [event: KeyboardEvent, index: number]
  dismissPractice: []
  restoreListScroll: []
  focusContent: []
  retryHistory: []
  selectClip: [id: string]
  useClip: [clip: ClipboardItem]
  previewClip: [id: string]
  hoverPreviewClip: [id: string | null]
  pinClip: [id: string]
  loadMore: []
  searchElement: [element: HTMLInputElement | null]
}>()

const searchInput = ref<HTMLInputElement | null>(null)
const contentStage = ref<HTMLElement | null>(null)
const searchHelpOpen = ref(false)
const searchHelpToggle = ref<HTMLButtonElement | null>(null)
const searchHelp = ref<HTMLElement | null>(null)
const hoverPreviewTop = ref(false)
const directShortcutModifier = ref<'Alt' | 'Ctrl' | null>(null)
const directShortcutsRevealed = computed(() => directShortcutModifier.value !== null)
const showFilterResultCount = computed(() => (
  props.state.historyState === 'ready'
  && !props.state.quickQueryPending
  && (props.state.activeFilter !== 'all'
    || Boolean(props.state.query.trim())
    || Boolean(props.state.quickSourceFilter))
))
const quickResultCount = computed(() => (
  props.state.nativeRuntime
    ? props.state.nativeHistoryTotalCount
    : props.state.visibleItems.length
))
const HOVER_PREVIEW_DELAY_MS = 400
const HOVER_PREVIEW_TEXT_LIMIT = 4_096
const AUTO_LOAD_THRESHOLD_PX = 120
const HOVER_PREVIEW_KINDS = new Set<ClipboardItem['kind']>(['text', 'code', 'link', 'file', 'image'])
let hoverPreviewTimer: ReturnType<typeof setTimeout> | undefined
let pendingHoverClipId: string | null = null
let hoverPreviewActive = false

function updateDirectShortcutsRevealed(event: KeyboardEvent) {
  if (props.state.inert || props.state.previewActive) {
    directShortcutModifier.value = null
    return
  }
  const onlyAlt = event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey
  const onlyCtrl = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
  const isModifierKey = event.key === 'Alt' || event.key === 'Control'
  if (isModifierKey && onlyCtrl) directShortcutModifier.value = 'Ctrl'
  else if (isModifierKey && onlyAlt) directShortcutModifier.value = 'Alt'
  else directShortcutModifier.value = null
}

function clearDirectShortcutsRevealed() {
  directShortcutModifier.value = null
}

function handleWindowBlur() {
  clearHoverPreview()
  clearDirectShortcutsRevealed()
}

onMounted(() => {
  emit('searchElement', searchInput.value)
  window.addEventListener('blur', handleWindowBlur)
  window.addEventListener('keydown', updateDirectShortcutsRevealed)
  window.addEventListener('keyup', updateDirectShortcutsRevealed)
  window.addEventListener('pointerdown', dismissSearchHelpOutside, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('blur', handleWindowBlur)
  window.removeEventListener('keydown', updateDirectShortcutsRevealed)
  window.removeEventListener('keyup', updateDirectShortcutsRevealed)
  window.removeEventListener('pointerdown', dismissSearchHelpOutside, true)
  clearHoverPreview()
  clearDirectShortcutsRevealed()
  emit('searchElement', null)
})

function clearHoverPreview() {
  if (hoverPreviewTimer) clearTimeout(hoverPreviewTimer)
  hoverPreviewTimer = undefined
  pendingHoverClipId = null
  if (hoverPreviewActive || props.state.hoverPreviewClip !== null) {
    hoverPreviewActive = false
    emit('hoverPreviewClip', null)
  }
}

function scheduleHoverPreview(clip: ClipboardItem, event: MouseEvent) {
  clearHoverPreview()
  if (props.state.previewActive || !HOVER_PREVIEW_KINDS.has(clip.kind)) return
  const row = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (clip.kind !== 'image') {
    const text = row?.querySelector<HTMLElement>('.clip-content-text')
    if (!text || (text.scrollWidth <= text.clientWidth && text.scrollHeight <= text.clientHeight)) return
  }

  const stageRect = contentStage.value?.getBoundingClientRect()
  const rowRect = row?.getBoundingClientRect()
  const placeAtTop = Boolean(
    stageRect
    && rowRect
    && stageRect.height > 0
    && (rowRect.top + rowRect.bottom) / 2 > stageRect.top + stageRect.height / 2,
  )

  pendingHoverClipId = clip.id
  hoverPreviewTimer = setTimeout(() => {
    hoverPreviewTimer = undefined
    if (pendingHoverClipId === clip.id) {
      hoverPreviewTop.value = placeAtTop
      hoverPreviewActive = true
      emit('hoverPreviewClip', clip.id)
    }
  }, HOVER_PREVIEW_DELAY_MS)
}

function hoverPreviewText(clip: ClipboardItem) {
  const filePaths = clip.kind === 'file' && clip.files?.length
    ? clip.files.map((file) => file.path).join('\n')
    : ''
  const text = filePaths || clip.content || clip.title
  return text.length > HOVER_PREVIEW_TEXT_LIMIT
    ? `${text.slice(0, HOVER_PREVIEW_TEXT_LIMIT)}…`
    : text
}

function handleListScroll(event: Event) {
  clearHoverPreview()
  if (!props.state.nativeRuntime
    || !props.state.nativeHistoryNextCursor
    || props.state.nativeHistoryPageLoading) return
  const list = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!list || list.scrollHeight <= list.clientHeight) return
  if (list.scrollTop + list.clientHeight >= list.scrollHeight - AUTO_LOAD_THRESHOLD_PX) {
    emit('loadMore')
  }
}

watch(
  [
    () => props.state.previewActive,
    () => props.state.query,
    () => props.state.activeFilter,
    () => props.state.quickSourceFilter,
  ],
  clearHoverPreview,
)

watch([() => props.state.previewActive, () => props.state.inert], ([previewActive, inert]) => {
  if (previewActive || inert) clearDirectShortcutsRevealed()
})

watch([() => props.state.query, () => props.state.previewActive], dismissSearchHelp)

function updateQuery(event: Event) {
  if (event.target instanceof HTMLInputElement) emit('updateQuery', event.target.value)
}

function dismissSearchHelp(): boolean {
  if (!searchHelpOpen.value) return false
  searchHelpOpen.value = false
  return true
}

function dismissSearchHelpOutside(event: PointerEvent) {
  const target = event.target
  if (target instanceof Node
    && !searchHelpToggle.value?.contains(target)
    && !searchHelp.value?.contains(target)) dismissSearchHelp()
}

defineExpose({ dismissSearchHelp, clearHoverPreview })

function toggleSearchHelp() {
  searchHelpOpen.value = !searchHelpOpen.value
}
function activateClip(event: MouseEvent, clip: ClipboardItem) {
  emit('selectClip', clip.id)
  if (props.state.singleClickPaste && event.detail === 1) emit('useClip', clip)
}
</script>

<template>
  <section
    class="quick-panel"
    :class="{
      'show-direct-shortcuts': directShortcutsRevealed,
      'is-single-click-paste': state.singleClickPaste,
    }"
    :aria-label="`${helpers.t('productName')} ${helpers.t('quickPanel')}`"
    :inert="state.inert"
  >
    <header class="panel-chrome" data-tauri-drag-region="deep">
      <div class="brand-lockup">
        <span class="brand-mark" aria-hidden="true"><span></span><span></span></span>
        <span class="brand-name">{{ helpers.t('productName') }}</span>
        <span class="capture-state" :class="{ paused: state.capturePaused, unavailable: state.captureAvailability === 'unavailable' }"><span class="state-dot"></span>{{ state.captureStatusText }}</span>
        <div data-testid="paste-target" class="chrome-target" aria-live="polite" aria-atomic="true" :title="`${helpers.t('pasteTo')} ${state.targetApp ?? helpers.t('currentApp')}`">
          <SourceAppIcon class="target-icon" :source="state.targetApp ?? helpers.t('currentApp')" :icon="state.targetAppIcon ?? undefined" />
          <span class="sr-only">{{ helpers.t('pasteTo') }}</span><strong>{{ state.targetApp ?? helpers.t('currentApp') }}</strong>
          <span v-if="state.targetElevated" class="target-admin" :title="helpers.t('administratorWindow')"><ShieldCheck :size="11" /><span class="sr-only">{{ helpers.t('administratorWindow') }}</span></span>
        </div>
      </div>
      <div class="chrome-actions">
        <button data-testid="pin-quick-panel" class="icon-button" :class="{ active: state.quickPanelPinned }" type="button" :disabled="state.quickPanelPinInFlight || (state.nativeRuntime && !state.nativeSettingsReady)" :aria-label="state.quickPanelPinned ? helpers.t('unpinQuickPanel') : helpers.t('pinQuickPanel')" :title="state.quickPanelPinned ? helpers.t('unpinQuickPanel') : helpers.t('pinQuickPanel')" :aria-pressed="state.quickPanelPinned" @click="emit('togglePin')"><PanelTopClose v-if="state.quickPanelPinned" :size="16" /><PanelTopOpen v-else :size="16" /></button>
        <button data-testid="toggle-theme" class="icon-button" type="button" :aria-label="state.theme === 'light' ? helpers.t('toggleDarkTheme') : helpers.t('toggleLightTheme')" :title="state.theme === 'light' ? helpers.t('toggleDarkTheme') : helpers.t('toggleLightTheme')" @click="emit('toggleTheme')"><Moon v-if="state.theme === 'light'" :size="16" /><Sun v-else :size="16" /></button>
        <button data-testid="open-library" class="icon-button" type="button" :aria-label="helpers.t('manageClipboardShort')" :title="helpers.t('manageClipboardShort')" @click="emit('openLibrary')"><LayoutList :size="16" /></button>
        <button data-testid="open-settings" class="icon-button" type="button" :aria-label="helpers.t('openSettings')" :title="helpers.t('openSettings')" @click="emit('openLibrary', 'settings')"><Settings2 :size="16" /></button>
        <span class="window-divider" aria-hidden="true"></span>
        <button data-testid="window-minimize" class="icon-button window-control" type="button" :disabled="state.windowModeTransitioning || state.windowActionInFlight" :aria-label="helpers.t('minimizeWindow')" :title="helpers.t('minimizeWindow')" @click="emit('windowAction', 'minimize')"><Minus :size="16" /></button>
        <button data-testid="window-close" class="icon-button window-control close" type="button" :disabled="state.windowModeTransitioning || state.windowActionInFlight" :aria-label="helpers.t('closeWindow')" :title="helpers.t('closeWindow')" @click="emit('windowAction', 'close')"><X :size="16" /></button>
      </div>
    </header>

    <Transition name="notice">
      <div v-if="state.nativeRuntime && !state.quitSubscriptionReady" class="privacy-banner" role="alert"><ShieldCheck :size="17" /><span>{{ helpers.t('desktopExitUnavailable') }}</span></div>
      <div v-else-if="state.captureAvailability === 'unavailable'" class="privacy-banner" role="status"><ShieldCheck :size="17" /><span>{{ helpers.t('captureUnavailableNotice') }}</span></div>
      <div v-else-if="state.capturePaused" class="privacy-banner" role="status"><ShieldCheck :size="17" /><span>{{ helpers.t('pausedNotice') }}</span><button type="button" @click="emit('resumeCapture')">{{ helpers.t('resume') }}</button></div>
    </Transition>

    <div class="search-area" :class="{ 'has-source-filter': state.quickSourceFilter, 'has-snippet-mode': state.permanentSearch, 'has-both-prefixes': state.quickSourceFilter && state.permanentSearch }">
      <div class="search-shell">
        <LoaderCircle v-if="state.searchLoading" data-testid="quick-search-loading" class="search-icon is-searching" :size="19" aria-hidden="true" />
        <Search v-else class="search-icon" :size="19" aria-hidden="true" />
        <span v-if="state.quickSourceFilter || state.permanentSearch" class="search-prefixes">
          <span v-if="state.quickSourceFilter" data-testid="source-filter-chip" class="search-mode-chip source" :title="`@${state.quickSourceFilter}`"><span class="search-mode-chip-label">@{{ state.quickSourceFilter }}</span><button type="button" :aria-label="helpers.t('clearSourceFilter', { source: state.quickSourceFilter })" @click="emit('clearSource')"><X :size="11" /></button></span>
          <span v-if="state.permanentSearch" data-testid="snippet-mode-indicator" class="search-mode-chip snippet"><span class="search-mode-chip-label">; {{ helpers.t('permanentSnippets') }}</span></span>
        </span>
        <input ref="searchInput" :value="state.query" data-testid="search-input" class="search-input" type="search" role="combobox" autocomplete="off" spellcheck="false" aria-autocomplete="list" :aria-controls="state.sourceSuggestions.length > 0 ? 'source-suggestions' : undefined" :aria-expanded="state.sourceSuggestions.length > 0" aria-haspopup="listbox" :aria-activedescendant="state.activeDescendant" :aria-label="helpers.t('searchClipboard')" :placeholder="helpers.t('searchClipboard')" @input="updateQuery" @compositionstart="emit('compositionStart')" @compositionend="emit('compositionEnd')" @compositioncancel="emit('compositionBlur')" @blur="emit('compositionBlur')" />
        <button v-if="state.query" class="clear-search" type="button" :aria-label="helpers.t('clearSearch')" @click="emit('clearSearch')"><X :size="15" /></button><span v-else class="search-hint">Ctrl K</span>
        <button ref="searchHelpToggle" data-testid="search-help-toggle" class="search-help-toggle" type="button" aria-controls="quick-search-help" :aria-expanded="searchHelpOpen" :aria-label="helpers.t('searchHelp')" :title="helpers.t('searchHelp')" @click="toggleSearchHelp"><CircleHelp :size="15" /></button>
      </div>
      <Transition name="dropdown">
        <div v-if="searchHelpOpen" id="quick-search-help" ref="searchHelp" data-testid="quick-search-help" class="quick-search-help" role="note">
          <strong>{{ helpers.t('searchHelpTitle') }}</strong>
          <dl><div><dt>@</dt><dd>{{ helpers.t('searchHelpSource') }}</dd></div><div><dt>;</dt><dd>{{ helpers.t('searchHelpSnippets') }}</dd></div><div><dt>Space</dt><dd>{{ helpers.t('searchHelpPreview') }}</dd></div><div><dt>Enter</dt><dd>{{ helpers.t('searchHelpPaste') }}</dd></div><div><dt>Shift+Enter</dt><dd>{{ helpers.t('searchHelpPastePlain') }}</dd></div><div><dt>Ctrl+C</dt><dd>{{ helpers.t('searchHelpCopy') }}</dd></div><div><dt>Del</dt><dd>{{ helpers.t('searchHelpDelete') }}</dd></div><div><dt>Ctrl+Tab</dt><dd>{{ helpers.t('searchHelpSwitchFilter') }}</dd></div><div><dt>Alt + 1…0</dt><dd>{{ helpers.t('searchHelpDirectPaste') }}</dd></div></dl>
        </div>
      </Transition>
      <Transition name="dropdown">
        <div v-if="state.sourceSuggestions.length" id="source-suggestions" data-testid="source-suggestions" class="source-suggestions" role="listbox" :aria-label="helpers.t('sourceSuggestions')">
          <button v-for="(sourceApp, index) in state.sourceSuggestions" :id="`source-suggestion-${index}`" :key="sourceApp" :data-testid="`source-suggestion-${index}`" type="button" role="option" :aria-selected="state.sourceSuggestionIndex === index" :class="{ selected: state.sourceSuggestionIndex === index }" @mousedown.prevent @click="emit('selectSource', sourceApp)"><SourceAppIcon class="source-suggestion-icon" :source="sourceApp" /> <span>{{ sourceApp }}</span><kbd v-if="state.sourceSuggestionIndex === index">Enter</kbd></button>
        </div>
      </Transition>
    </div>

    <nav class="filter-strip" :aria-label="helpers.t('contentTypes')">
      <button v-for="(filter, index) in state.filters" :key="filter.id" :data-testid="`filter-${filter.id}`" class="filter-chip" :class="{ active: state.activeFilter === filter.id }" type="button" :tabindex="state.activeFilter === filter.id ? 0 : -1" :aria-pressed="state.activeFilter === filter.id" @click="emit('setFilter', filter.id)" @keydown="emit('filterKeydown', $event, index)">{{ filter.label }}<span v-if="filter.id === 'pinned'" class="chip-count">{{ state.pinnedCount }}</span></button>
      <span v-if="showFilterResultCount" data-testid="quick-filter-count" class="filter-result-count" aria-hidden="true">{{ helpers.t('quickResultCount', { count: quickResultCount }) }}</span>
    </nav>

    <Transition name="notice">
      <aside v-if="state.onboardingPracticeVisible" data-testid="onboarding-practice" class="onboarding-practice" role="status" aria-live="polite"><Keyboard :size="17" aria-hidden="true" /><span><strong>{{ helpers.t('onboardingPracticeTitle') }}</strong>{{ helpers.t('onboardingPracticeDescription', { shortcut: displayShortcut(state.globalShortcut) }) }}</span><button type="button" :aria-label="helpers.t('dismissOnboardingPractice')" @click="emit('dismissPractice')"><X :size="14" /></button></aside>
    </Transition>

    <div ref="contentStage" class="content-stage">
      <Transition name="preview-swap" mode="out-in" @enter="emit('restoreListScroll')" @after-enter="emit('focusContent')">
        <slot v-if="state.previewActive" name="preview"></slot>
        <div v-else key="list" class="results-panel" :aria-busy="state.historyState === 'loading' || state.searchLoading">
          <p v-if="state.historyState === 'ready'" data-testid="quick-results-status" class="selection-announcement sr-only" aria-live="polite" aria-atomic="true">{{ state.selectionAnnouncement }}</p>
          <p v-if="state.nativeRuntime && state.historyState === 'ready'" data-testid="quick-history-page-status" class="sr-only">{{ helpers.t('showingHistoryPage', { loaded: state.visibleItems.length, total: state.nativeHistoryTotalCount }) }}</p>
          <div v-if="state.historyState === 'loading'" data-testid="history-loading" class="empty-state history-state" role="status"><span class="history-loader" aria-hidden="true"><span></span><span></span><span></span></span><h2>{{ helpers.t('historyLoading') }}</h2><p>{{ helpers.t('historyLoadingHint') }}</p></div>
          <div v-else-if="state.historyState === 'error'" data-testid="history-error" class="empty-state history-state error" role="alert"><span class="empty-symbol"><ShieldCheck :size="25" /></span><h2>{{ helpers.t('historyUnavailable') }}</h2><p>{{ helpers.t('historyLoadFailed') }}</p><button data-testid="history-retry" class="secondary-button" type="button" @click="emit('retryHistory')">{{ helpers.t('retryHistory') }}</button></div>
          <template v-else-if="state.visibleRows.length">
            <div id="clipboard-results" class="clip-list" :class="{ 'is-searching': state.searchLoading }" role="list" :aria-label="helpers.t('clipboardResults')" @scroll.passive="handleListScroll" @keydown="clearHoverPreview" @pointerdown="clearHoverPreview">
              <article
                v-for="(row, index) in state.visibleRows"
                :id="helpers.clipResultId(row.clip.id)"
                :key="row.clip.id"
                v-memo="[row, state.selectedId === row.clip.id, index < 10 ? index : -1, index < 10 ? directShortcutModifier : null, state.singleClickPaste, state.relativeTimeNow, state.locale]"
                :data-clip-id="row.clip.id"
                class="clip-row"
                :class="{ 'is-selected': state.selectedId === row.clip.id }"
                role="listitem"
                :aria-current="state.selectedId === row.clip.id ? 'true' : undefined"
                @mouseenter="scheduleHoverPreview(row.clip, $event)"
                @mouseleave="clearHoverPreview"
              >
                <button class="clip-primary" type="button" :tabindex="state.selectedId === row.clip.id ? 0 : -1" :aria-keyshortcuts="helpers.directPasteAriaShortcuts(index)" @mousedown.left.prevent @click="activateClip($event, row.clip)" @dblclick="!state.singleClickPaste && emit('useClip', row.clip)">
                  <span v-if="index < 10" class="quick-number" aria-hidden="true">{{ helpers.directPasteLabel(index, directShortcutModifier ?? 'Alt') }}</span>
                  <span class="kind-icon" :style="{ '--source-color': row.clip.color }"><ClipImageThumbnail v-if="row.clip.kind === 'image'" :clip-id="row.clip.id" :image-url="row.clip.imageUrl" :image-hash="row.clip.imageHash" /><component v-else :is="helpers.kindIcon(row.clip.kind)" :size="18" /></span>
                  <span class="clip-copy"><span class="clip-content"><span class="clip-content-text"><template v-for="(segment, segmentIndex) in row.contentSegments" :key="`content-${segmentIndex}`"><mark v-if="segment.matched" class="search-highlight">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></span><span v-if="row.badgeKind === 'ocr'" class="ocr-match">{{ row.badgeText }}</span><span v-else-if="row.badgeKind === 'phonetic'" class="phonetic-match">{{ row.badgeText }}</span><span v-else-if="row.badgeKind === 'ocrStatus'" class="ocr-status compact">{{ row.badgeText }}</span><span v-if="row.missingFilesLabel" :data-testid="`quick-file-availability-${row.clip.id}`" class="file-availability">{{ row.missingFilesLabel }}</span></span></span>
                  <span class="clip-meta"><span class="source-app"><SourceAppIcon class="app-dot" :source="row.clip.sourceApp" :icon="row.clip.sourceAppIcon" :fallback-color="row.clip.color" /><span class="source-name"><template v-for="(segment, segmentIndex) in row.sourceSegments" :key="`source-${segmentIndex}`"><mark v-if="segment.matched" class="search-highlight">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></span></span><span class="clip-time" :title="formatExactTimestamp(row.clip.copiedAt, state.locale) || undefined"><span>{{ formatRelativeTime(row.clip.copiedAt, state.relativeTimeNow, state.locale) }}</span><span v-if="row.clip.permanent" :data-testid="`quick-permanent-indicator-${row.clip.id}`" class="clip-status-icon permanent" aria-hidden="true"><Bookmark :size="10" fill="currentColor" /></span><span v-if="row.clip.pinned" :data-testid="`quick-pinned-indicator-${row.clip.id}`" class="clip-status-icon pinned" aria-hidden="true"><Pin :size="10" fill="currentColor" /></span></span></span>
                </button>
                <div class="row-actions">
                  <button :data-testid="`preview-clip-${row.clip.id}`" type="button" :tabindex="state.selectedId === row.clip.id ? 0 : -1" :aria-label="helpers.t('previewWithShortcut')" :title="helpers.t('previewWithShortcut')" @focus="emit('selectClip', row.clip.id)" @pointerdown="emit('selectClip', row.clip.id)" @click="emit('previewClip', row.clip.id)"><Eye :size="15" /></button>
                  <button :data-testid="`pin-clip-${row.clip.id}`" type="button" :tabindex="state.selectedId === row.clip.id ? 0 : -1" :aria-label="`${row.clip.pinned ? helpers.t('unpin') : helpers.t('pinClip')}: ${row.clip.title}`" :title="row.clip.pinned ? helpers.t('unpin') : helpers.t('pinClip')" :aria-pressed="row.clip.pinned" :class="{ active: row.clip.pinned }" @focus="emit('selectClip', row.clip.id)" @pointerdown="emit('selectClip', row.clip.id)" @click="emit('pinClip', row.clip.id)"><Pin :size="15" :fill="row.clip.pinned ? 'currentColor' : 'none'" /></button>
                </div>
              </article>
              <button v-if="state.nativeRuntime && state.nativeHistoryNextCursor" data-testid="history-load-more" class="secondary-button history-load-more" type="button" :disabled="state.nativeHistoryPageLoading" @click="emit('loadMore')">{{ state.nativeHistoryPageLoading ? helpers.t('loadingMoreHistory') : helpers.t('loadMoreHistory') }}</button>
            </div>
          </template>
          <template v-else-if="!state.quickQueryPending">
            <div v-if="state.itemsCount === 0 && !state.query && !state.quickSourceFilter && state.activeFilter === 'all'" data-testid="empty-history" class="empty-state"><span class="empty-symbol"><Database :size="25" /></span><h2>{{ helpers.t('emptyHistory') }}</h2><p>{{ helpers.t('emptyHistoryHint') }}</p></div>
            <div v-else-if="state.quickEmptyCategory" data-testid="empty-category" class="empty-state"><span class="empty-symbol"><component :is="state.quickEmptyCategory.icon" :size="25" /></span><h2>{{ state.quickEmptyCategory.title }}</h2><p>{{ state.quickEmptyCategory.hint }}</p><button class="secondary-button" type="button" @click="emit('setFilter', 'all')">{{ helpers.t('viewAllHistory') }}</button></div>
            <div v-else data-testid="no-results" class="empty-state"><span class="empty-symbol"><Search :size="25" /></span><h2>{{ helpers.t('noResults') }}</h2><p>{{ helpers.t('noResultsHint') }}</p><button class="secondary-button" type="button" @click="emit('clearSearch', true)">{{ helpers.t('clearFilters') }}</button></div>
          </template>
        </div>
      </Transition>
      <Transition name="hover-preview">
        <aside
          v-if="!state.previewActive && state.hoverPreviewClip"
          data-testid="clip-hover-preview"
          class="clip-hover-preview"
          :class="{ 'is-top': hoverPreviewTop, 'is-code': state.hoverPreviewClip.kind === 'code' }"
          :data-hover-clip-id="state.hoverPreviewClip.id"
          :style="{ '--source-color': state.hoverPreviewClip.color }"
          aria-hidden="true"
        >
          <div class="clip-hover-preview-heading">
            <component :is="helpers.kindIcon(state.hoverPreviewClip.kind)" :size="15" />
            <span>{{ state.hoverPreviewClip.title }}</span>
          </div>
          <div v-if="state.hoverPreviewClip.kind === 'image'" data-testid="clip-hover-preview-image" class="clip-hover-preview-image">
            <ClipImageThumbnail :clip-id="state.hoverPreviewClip.id" :image-url="state.hoverPreviewClip.imageUrl" :image-hash="state.hoverPreviewClip.imageHash" :lazy="false" />
          </div>
          <p v-else data-testid="clip-hover-preview-text" class="clip-hover-preview-text">{{ hoverPreviewText(state.hoverPreviewClip) }}</p>
        </aside>
      </Transition>
    </div>
  </section>
</template>
