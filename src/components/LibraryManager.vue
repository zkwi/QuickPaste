<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { ChevronLeft, Clock3, Copy, Image as ImageIcon, LoaderCircle, Maximize2, Minimize2, Minus, Moon, Pencil, Pin, Plus, Search, Settings2, ShieldCheck, Sun, Trash2, X } from 'lucide-vue-next'
import { formatExactTimestamp, formatRelativeTime, type ClipboardItem, type ClipKind } from '../domain/clipboard'
import type { WindowAction } from '../platform/window'
import ClipImageThumbnail from './ClipImageThumbnail.vue'
import ManagerBulkToolbar from './ManagerBulkToolbar.vue'
import ManagerFilters from './ManagerFilters.vue'
import SourceAppIcon from './SourceAppIcon.vue'
import type { BatchAction, Collection, LibraryManagerHelpers, LibraryManagerState, LibrarySection, ManagerCollectionFilter } from './LibraryManager.types'

const props = defineProps<{ state: LibraryManagerState; helpers: LibraryManagerHelpers }>()
const emit = defineEmits<{
  selectSection: [section: LibrarySection]
  selectCollection: [filter: ManagerCollectionFilter]
  createCollection: []
  renameCollection: [collection: Collection]
  deleteCollection: [collection: Collection, event: Event]
  updateCollectionName: [event: Event]
  saveCollection: []
  closeCollectionEditor: []
  collectionCompositionStart: []
  collectionCompositionEnd: []
  collectionCompositionBlur: []
  returnQuick: []
  toggleTheme: []
  windowAction: [action: WindowAction]
  updateManagerQuery: [value: string]
  updateManagerKinds: [value: ClipKind[]]
  managerSearchArrowDown: [event: KeyboardEvent]
  compositionStart: []
  compositionEnd: []
  compositionBlur: []
  clearManagerSearch: []
  newSnippet: []
  clearHistory: []
  selectAll: []
  clearSelection: []
  bulkDeleteConfirmOpenChange: [open: boolean]
  applyBatch: [action: BatchAction]
  retryHistory: []
  focusManagerClip: [id: string]
  toggleManagerClipSelection: [clip: ClipboardItem, contiguous?: boolean]
  managerRowClick: [event: MouseEvent, clip: ClipboardItem]
  managerRowKeydown: [event: KeyboardEvent, index: number, id: string]
  editSnippet: [clip: ClipboardItem]
  copyClip: [clip: ClipboardItem]
  pinClip: [id: string]
  deleteClip: [id: string]
  loadMore: []
  managerSearchElement: [element: HTMLInputElement | null]
  libraryContentElement: [element: HTMLElement | null]
  backButtonElement: [element: HTMLButtonElement | null]
  clearHistoryElement: [element: HTMLButtonElement | null]
}>()

const managerSearchInput = ref<HTMLInputElement | null>(null)
const libraryContent = ref<HTMLElement | null>(null)
const backButton = ref<HTMLButtonElement | null>(null)
const clearHistoryButton = ref<HTMLButtonElement | null>(null)
const bulkToolbar = ref<InstanceType<typeof ManagerBulkToolbar> | null>(null)
const AUTO_LOAD_THRESHOLD_PX = 120
let nextCheckboxContiguous = false

watch(managerSearchInput, (element) => emit('managerSearchElement', element), { flush: 'sync' })
watch(libraryContent, (element) => emit('libraryContentElement', element), { flush: 'sync' })
watch(backButton, (element) => emit('backButtonElement', element), { flush: 'sync' })
watch(clearHistoryButton, (element) => emit('clearHistoryElement', element), { flush: 'sync' })
onBeforeUnmount(() => {
  emit('managerSearchElement', null)
  emit('libraryContentElement', null)
  emit('backButtonElement', null)
  emit('clearHistoryElement', null)
})

function updateQuery(event: Event) {
  if (event.target instanceof HTMLInputElement) emit('updateManagerQuery', event.target.value)
}

function handleListScroll(event: Event) {
  if (!props.state.nativeRuntime
    || !props.state.nativeHistoryNextCursor
    || props.state.nativeHistoryPageLoading) return
  const container = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!container || container.scrollHeight <= container.clientHeight) return
  if (container.scrollTop + container.clientHeight >= container.scrollHeight - AUTO_LOAD_THRESHOLD_PX) {
    emit('loadMore')
  }
}

function handleManagerRowMouseDown(event: MouseEvent) {
  if (!event.shiftKey) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
  event.preventDefault()
}

function handleCheckboxClick(event: MouseEvent) {
  nextCheckboxContiguous = event.shiftKey
}

function handleCheckboxChange(event: Event, clip: ClipboardItem) {
  const contiguous = nextCheckboxContiguous
  nextCheckboxContiguous = false
  emit('toggleManagerClipSelection', clip, contiguous)
  if (event.target instanceof HTMLInputElement) {
    event.target.checked = props.helpers.managerClipSelected(clip)
  }
}

function closeBulkDeleteConfirmation() {
  void bulkToolbar.value?.closeDeleteConfirmation()
}

defineExpose({ closeBulkDeleteConfirmation })
</script>

<template>
  <section data-testid="library-view" class="library-shell" :aria-label="helpers.t('clipboardManager')" :inert="state.inert">
    <aside class="library-sidebar">
      <div class="sidebar-brand"><span class="brand-mark" aria-hidden="true"><span></span><span></span></span><span>{{ helpers.t('productName') }}</span></div>
      <nav :aria-label="helpers.t('managerCategories')">
        <button data-testid="library-section-all" :class="{ active: state.section === 'all' }" type="button" :title="helpers.t('allHistory')" :aria-current="state.section === 'all' ? 'page' : undefined" @click="emit('selectSection', 'all')"><Clock3 :size="17" />{{ helpers.t('allHistory') }}<span>{{ state.allHistoryCount }}</span></button>
        <button data-testid="library-section-pinned" :class="{ active: state.section === 'pinned' }" type="button" :title="helpers.t('pinned')" :aria-current="state.section === 'pinned' ? 'page' : undefined" @click="emit('selectSection', 'pinned')"><Pin :size="17" />{{ helpers.t('pinned') }}<span>{{ state.pinnedCount }}</span></button>
        <button data-testid="library-section-images" :class="{ active: state.section === 'images' }" type="button" :title="helpers.t('images')" :aria-current="state.section === 'images' ? 'page' : undefined" @click="emit('selectSection', 'images')"><ImageIcon :size="17" />{{ helpers.t('images') }}<span>{{ state.imageCount }}</span></button>
      </nav>
      <section v-if="state.nativeRuntime" data-testid="manager-collections" class="manager-collections" :aria-label="helpers.t('managerCollections')">
        <header><strong>{{ helpers.t('managerCollections') }}</strong><button data-testid="manager-create-collection" type="button" :disabled="state.managerOperationBusy" @click="emit('createCollection')">{{ helpers.t('managerNewCollection') }}</button></header>
        <nav :aria-label="helpers.t('managerCollectionFilters')">
          <button data-testid="manager-collection-all" type="button" :aria-current="state.managerCollectionFilter === 'any' ? 'page' : undefined" @click="emit('selectCollection', 'any')">{{ helpers.t('managerAllCollections') }}</button>
          <button data-testid="manager-collection-unfiled" type="button" :aria-current="state.managerCollectionFilter === 'unfiled' ? 'page' : undefined" @click="emit('selectCollection', 'unfiled')">{{ helpers.t('managerUnfiled') }}</button>
          <div v-for="collection in state.collections" :key="collection.id" class="manager-collection-row">
            <button :data-testid="`manager-collection-${collection.id}`" type="button" :aria-current="state.managerCollectionFilter === `collection:${collection.id}` ? 'page' : undefined" @click="emit('selectCollection', `collection:${collection.id}`)">{{ collection.name }}</button>
            <button :data-testid="`manager-rename-collection-${collection.id}`" type="button" :disabled="state.managerOperationBusy" :aria-label="helpers.t('managerRenameCollection', { name: collection.name })" :title="helpers.t('managerRenameCollection', { name: collection.name })" @click="emit('renameCollection', collection)"><Pencil :size="13" aria-hidden="true" /></button>
            <button :data-testid="`manager-delete-collection-${collection.id}`" type="button" :disabled="state.managerOperationBusy" :aria-label="helpers.t('managerDeleteCollectionLabel', { name: collection.name })" :title="helpers.t('managerDeleteCollectionLabel', { name: collection.name })" @click="emit('deleteCollection', collection, $event)"><Trash2 :size="13" aria-hidden="true" /></button>
          </div>
        </nav>
        <form v-if="state.collectionEditor" data-testid="manager-collection-editor" @submit.prevent="emit('saveCollection')">
          <input data-testid="manager-collection-name" type="text" :value="state.collectionEditor.name" :disabled="state.managerOperationBusy" :aria-label="helpers.t('managerCollectionName')" @input="emit('updateCollectionName', $event)" @compositionstart="emit('collectionCompositionStart')" @compositionend="emit('collectionCompositionEnd')" @compositioncancel="emit('collectionCompositionBlur')" @blur="emit('collectionCompositionBlur')" />
          <button data-testid="manager-save-collection" type="submit" :disabled="state.managerOperationBusy" @click.prevent="emit('saveCollection')">{{ helpers.t('managerSave') }}</button><button data-testid="manager-cancel-collection" type="button" :disabled="state.managerOperationBusy" @click="emit('closeCollectionEditor')">{{ helpers.t('cancel') }}</button>
        </form>
        <p v-if="state.collectionError" data-testid="manager-collection-error" role="alert">{{ state.collectionError }}</p>
      </section>
      <div class="sidebar-divider"></div>
      <nav :aria-label="helpers.t('appSettings')"><button data-testid="library-section-settings" :class="{ active: state.section === 'settings' }" type="button" :title="helpers.t('settings')" :aria-current="state.section === 'settings' ? 'page' : undefined" @click="emit('selectSection', 'settings')"><Settings2 :size="17" />{{ helpers.t('settings') }}</button></nav>
      <div class="sidebar-privacy"><ShieldCheck :size="15" /><span>{{ helpers.t('localOnly') }}</span></div>
    </aside>

    <main class="library-main">
      <header class="library-header" data-tauri-drag-region="deep">
        <div><button ref="backButton" class="back-button subtle" type="button" @click="emit('returnQuick')"><ChevronLeft :size="17" />{{ helpers.t('backToQuick') }}</button><h1>{{ state.section === 'settings' ? helpers.t('settings') : helpers.t('manageClipboard') }}</h1><p>{{ state.section !== 'settings' ? helpers.t('manageDescription') : helpers.t('settingsDescription') }}</p></div>
        <div class="library-header-actions">
          <button class="icon-button manager-theme" type="button" :aria-label="helpers.t('toggleTheme')" :title="state.theme === 'light' ? helpers.t('toggleDarkTheme') : helpers.t('toggleLightTheme')" @click="emit('toggleTheme')"><Moon v-if="state.theme === 'light'" :size="17" /><Sun v-else :size="17" /></button>
          <button class="icon-button window-control" type="button" :disabled="state.windowModeTransitioning || state.windowActionInFlight" :aria-label="helpers.t('minimizeWindow')" :title="helpers.t('minimizeWindow')" @click="emit('windowAction', 'minimize')"><Minus :size="17" /></button>
          <button data-testid="window-toggle-maximize" class="icon-button window-control" type="button" :disabled="state.windowModeTransitioning || state.windowActionInFlight" :aria-label="state.windowMaximized ? helpers.t('restoreWindow') : helpers.t('maximizeWindow')" :title="state.windowMaximized ? helpers.t('restoreWindow') : helpers.t('maximizeWindow')" @click="emit('windowAction', 'toggle-maximize')"><Minimize2 v-if="state.windowMaximized" :size="15" /><Maximize2 v-else :size="15" /></button>
          <button class="icon-button window-control close" type="button" :disabled="state.windowModeTransitioning || state.windowActionInFlight" :aria-label="helpers.t('closeWindow')" :title="helpers.t('closeWindow')" @click="emit('windowAction', 'close')"><X :size="17" /></button>
        </div>
      </header>

      <section v-if="state.section !== 'settings'" ref="libraryContent" class="library-content" @scroll.passive="handleListScroll">
        <div class="manager-toolbar">
          <div class="manager-search"><LoaderCircle v-if="state.searchLoading" data-testid="manager-search-loading" class="manager-search-icon is-searching" :size="14" aria-hidden="true" /><Search v-else class="manager-search-icon" :size="14" aria-hidden="true" /><input ref="managerSearchInput" :value="state.managerQuery" data-testid="manager-search-input" type="search" autocomplete="off" spellcheck="false" :aria-label="helpers.t('searchManager')" :placeholder="helpers.t('searchManager')" @input="updateQuery" @keydown.down="emit('managerSearchArrowDown', $event)" @compositionstart="emit('compositionStart')" @compositionend="emit('compositionEnd')" @compositioncancel="emit('compositionBlur')" @blur="emit('compositionBlur')" /><button v-if="state.managerQuery" data-testid="clear-manager-search" class="manager-search-clear" type="button" :aria-label="helpers.t('clearSearch')" @mousedown.prevent @click="emit('clearManagerSearch')"><X :size="13" /></button></div>
          <ManagerFilters :kinds="state.managerKinds" :locale="state.locale" @update:kinds="emit('updateManagerKinds', $event)" />
          <div class="manager-toolbar-actions">
            <span data-testid="manager-results-status" :aria-live="state.historyState === 'ready' ? 'polite' : 'off'" aria-atomic="true">{{ state.historyState === 'ready' ? state.nativeRuntime ? helpers.t('showingHistoryPage', { loaded: state.libraryItems.length, total: state.nativeHistoryTotalCount }) : helpers.t('showingItems', { count: state.libraryItems.length }) : '' }}</span>
            <button v-if="state.nativeRuntime" data-testid="new-snippet" class="manager-primary-action" type="button" :disabled="state.managerOperationBusy || state.snippetLoading" @click="emit('newSnippet')"><Plus :size="14" />{{ helpers.t('managerNewSnippet') }}</button>
            <button v-if="state.section === 'all'" ref="clearHistoryButton" data-testid="clear-history" class="manager-clear" type="button" :disabled="state.nativeRuntime ? state.historyState !== 'ready' || state.managerOperationBusy : state.ordinaryHistoryCount === 0" @click="emit('clearHistory')"><Trash2 :size="14" />{{ state.ordinaryClearLabel }}</button>
          </div>
        </div>
        <ManagerBulkToolbar v-if="state.nativeRuntime" ref="bulkToolbar" :key="state.managerBulkToolbarKey" :locale="state.locale" :selection-state="state.managerBulkSelectionState" :selected-count="state.managerSelectedCount" :collections="state.collections" :busy="state.managerSelectionBusy" :error-message="state.managerBatchError" :includes-pinned="state.managerSelectionIncludesPinned" :includes-permanent="state.managerSelectionIncludesPermanent" :teleport-to="state.modalHost" @select-all="emit('selectAll')" @clear-selection="emit('clearSelection')" @confirmation-open-change="emit('bulkDeleteConfirmOpenChange', $event)" @apply="emit('applyBatch', $event)" />
        <div class="manager-list" :class="{ 'is-searching': state.searchLoading }" role="list" :aria-label="helpers.t('clipboardResults')" :aria-busy="state.historyState === 'loading' || state.searchLoading" @scroll.passive="handleListScroll">
          <div v-if="state.historyState === 'loading'" class="empty-state compact" role="status"><span class="history-loader compact" aria-hidden="true"><span></span><span></span><span></span></span><h2>{{ helpers.t('historyLoading') }}</h2><p>{{ helpers.t('historyLoadingHint') }}</p></div>
          <div v-else-if="state.historyState === 'error'" class="empty-state compact history-state error" role="alert"><ShieldCheck :size="22" /><h2>{{ helpers.t('historyUnavailable') }}</h2><p>{{ helpers.t('historyLoadFailed') }}</p><button data-testid="history-retry" class="secondary-button" type="button" @click="emit('retryHistory')">{{ helpers.t('retryHistory') }}</button></div>
          <article
            v-for="(row, index) in state.historyState === 'ready' ? state.libraryRows : []"
            :key="row.clip.id"
            v-memo="[row, index, state.managerSelectedId === row.clip.id, helpers.managerClipSelected(row.clip), state.managerSelectionBusy, state.relativeTimeNow, state.locale]"
            :data-manager-clip-id="row.clip.id"
            class="manager-row"
            :class="{
              'has-snippet-edit': row.clip.permanent && (row.clip.kind === 'text' || row.clip.kind === 'code'),
              'is-checked': helpers.managerClipSelected(row.clip),
            }"
            role="listitem"
            :tabindex="state.managerSelectedId === row.clip.id ? 0 : -1"
            :aria-current="state.managerSelectedId === row.clip.id ? 'true' : undefined"
            :aria-label="`${row.clip.title}, ${row.clip.sourceApp}`"
            @focus="emit('focusManagerClip', row.clip.id)"
            @mousedown="handleManagerRowMouseDown"
            @click="emit('managerRowClick', $event, row.clip)"
            @keydown="emit('managerRowKeydown', $event, index, row.clip.id)"
          >
            <input class="manager-select" :data-testid="`manager-select-${row.clip.id}`" type="checkbox" :tabindex="state.managerSelectedId === row.clip.id ? 0 : -1" :checked="helpers.managerClipSelected(row.clip)" :disabled="state.managerSelectionBusy" :aria-label="helpers.t('managerSelectClip', { title: row.clip.title })" @focus="emit('focusManagerClip', row.clip.id)" @click="handleCheckboxClick" @change="handleCheckboxChange($event, row.clip)" />
            <span class="kind-icon" :style="{ '--source-color': row.clip.color }"><ClipImageThumbnail v-if="row.clip.kind === 'image'" :clip-id="row.clip.id" :image-url="row.clip.imageUrl" :image-hash="row.clip.imageHash" /><component v-else :is="helpers.kindIcon(row.clip.kind)" :size="17" /></span>
            <div class="manager-copy"><span class="manager-summary-text"><template v-for="(segment, segmentIndex) in row.contentSegments" :key="`manager-summary-${segmentIndex}`"><mark v-if="segment.matched" class="search-highlight">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></span><span v-if="row.badgeKind === 'ocr'" class="ocr-match">{{ row.badgeText }}</span><span v-else-if="row.badgeKind === 'phonetic'" class="phonetic-match">{{ row.badgeText }}</span><span v-else-if="row.badgeKind === 'ocrStatus'" :data-testid="`manager-ocr-status-${row.clip.id}`" class="ocr-status compact">{{ row.badgeText }}</span><span v-if="row.missingFilesLabel" :data-testid="`manager-file-availability-${row.clip.id}`" class="file-availability">{{ row.missingFilesLabel }}</span></div>
            <div class="manager-meta"><span class="manager-source"><SourceAppIcon class="manager-app-icon" :source="row.clip.sourceApp" :icon="row.clip.sourceAppIcon" :fallback-color="row.clip.color" /><span><template v-for="(segment, segmentIndex) in row.sourceSegments" :key="`manager-source-${segmentIndex}`"><mark v-if="segment.matched" class="search-highlight">{{ segment.text }}</mark><template v-else>{{ segment.text }}</template></template></span></span><span class="manager-time" :title="formatExactTimestamp(row.clip.copiedAt, state.locale) || undefined">{{ formatRelativeTime(row.clip.copiedAt, state.relativeTimeNow, state.locale) }}</span></div>
            <div class="manager-actions">
              <button v-if="row.clip.permanent && (row.clip.kind === 'text' || row.clip.kind === 'code')" :data-testid="`manager-edit-snippet-${row.clip.id}`" class="manager-edit-action" type="button" :tabindex="state.managerSelectedId === row.clip.id ? 0 : -1" :aria-label="helpers.t('managerEditSnippet', { title: row.clip.title })" :title="helpers.t('managerEdit')" @focus="emit('focusManagerClip', row.clip.id)" @click="emit('editSnippet', row.clip)"><Pencil :size="15" /></button>
              <button :data-testid="`manager-copy-${row.clip.id}`" type="button" :tabindex="state.managerSelectedId === row.clip.id ? 0 : -1" :aria-label="`${helpers.t('copyContent')}: ${row.clip.title}`" :title="helpers.t('copyContent')" @focus="emit('focusManagerClip', row.clip.id)" @click="emit('copyClip', row.clip)"><Copy :size="15" /></button>
              <button :data-testid="`manager-pin-${row.clip.id}`" type="button" :tabindex="state.managerSelectedId === row.clip.id ? 0 : -1" :aria-label="`${row.clip.pinned ? helpers.t('unpin') : helpers.t('pinClip')}: ${row.clip.title}`" :title="row.clip.pinned ? helpers.t('unpin') : helpers.t('pinClip')" :aria-pressed="row.clip.pinned" :class="{ active: row.clip.pinned }" @focus="emit('focusManagerClip', row.clip.id)" @click="emit('pinClip', row.clip.id)"><Pin :size="15" :fill="row.clip.pinned ? 'currentColor' : 'none'" /></button>
              <button :data-testid="`manager-delete-${row.clip.id}`" type="button" :tabindex="state.managerSelectedId === row.clip.id ? 0 : -1" :aria-label="`${helpers.t('deleteClip')}: ${row.clip.title}`" :title="helpers.t('deleteClip')" @focus="emit('focusManagerClip', row.clip.id)" @click="emit('deleteClip', row.clip.id)"><Trash2 :size="15" /></button>
            </div>
          </article>
          <button v-if="state.nativeRuntime && state.nativeHistoryNextCursor" data-testid="history-load-more" class="secondary-button history-load-more" type="button" :disabled="state.nativeHistoryPageLoading" @click="emit('loadMore')">{{ state.nativeHistoryPageLoading ? helpers.t('loadingMoreHistory') : helpers.t('loadMoreHistory') }}</button>
          <div v-if="state.historyState === 'ready' && state.libraryItems.length === 0" data-testid="manager-empty-state" class="empty-state compact"><component :is="state.managerEmptyState.icon" :size="22" /><h2>{{ state.managerEmptyState.title }}</h2><p>{{ state.managerEmptyState.hint }}</p><button v-if="state.managerEmptyState.canClear" data-testid="clear-empty-manager-search" class="secondary-button" type="button" @click="emit('clearManagerSearch')">{{ helpers.t('clearSearch') }}</button></div>
        </div>
      </section>
      <slot v-else name="settings"></slot>
    </main>
  </section>
</template>
