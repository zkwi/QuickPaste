<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  AlignLeft,
  Check,
  Clock3,
  Code2,
  Download,
  Image as ImageIcon,
  LayoutList,
  Link2,
  Pin,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-vue-next'
import { demoClips } from './data/demoClips'
import { translate, type Locale, type MessageKey } from './i18n'
import { DEFAULT_GLOBAL_SHORTCUT, displayShortcut, shortcutConflict } from './domain/shortcut'
import {
  applyClipFilter,
  clearUnpinnedHistory,
  createClipboardItem,
  mergeCapturedClipIntoHistory,
  moveSelection,
  normalizeSourceAppIcon,
  parseClipboardItems,
  promoteUsedClip,
  pruneExpiredClips,
  removeClip,
  restoreClip,
  togglePinned,
  type ClipboardItem,
  type ClipKind,
  type ClipKindFilter,
  type FiniteRetentionPeriod,
  type LoadedClipboardItem,
  type RemovedClip,
  type RetentionPeriod,
} from './domain/clipboard'
import {
  defaultPasteMode,
  getClipActions,
  type ClipAction,
  type PasteMode,
} from './domain/clipActions'
import { inferCodeLanguage } from './domain/codeLanguage'
import {
  DEFAULT_HISTORY_POLICY,
  SETTINGS_SCHEMA_VERSION,
  UNLIMITED_HISTORY_RECORDS,
  defaultStoredSettings,
  parseStoredSettingsJson,
  retentionPeriodForPolicy,
  type StoredSettings,
  type Theme,
} from './domain/settings'
import { createSearchHighlighter, type HighlightSegment, type SearchHighlighter } from './domain/searchHighlight'
import { isSafeExternalUrl } from './domain/externalLink'
import { parseQuickSearch, suggestSourceApps } from './domain/quickSearch'
import {
  encodeHistoryCursor,
  historyMatchBadge,
  historyQueryKey,
  normalizeHistoryQuery,
  type HistoryGlobalCounts,
  type HistoryPage,
  type HistoryQuery,
} from './domain/historyQuery'
import {
  createAllMatchingSelection,
  emptyManagerSelection,
  isManagerItemSelected,
  managerSelectedCount as countManagerSelection,
  managerSelectionState,
  normalizeCollectionName,
  selectManagerRange,
  toBatchTarget,
  toggleManagerSelection,
  type BatchAction,
  type Collection,
  type ManagerSelection,
  type SnippetDraft,
} from './domain/collections'
import { formatUpdateSize } from './domain/update'
import { copyFiles, copyFormats, copyImage, copyText, pasteFiles, pasteFormats, pasteImage, pasteText, type PasteResult } from './platform/clipboard'
import {
  cancelNativeQuit,
  connectCaptureAvailability,
  connectCaptureState,
  connectLibraryOpenRequested,
  connectNativeClipboard,
  connectPasteTarget,
  connectQuickPanelSession,
  connectQuitRequested,
  exitNativeApp,
  getNativeCaptureAvailability,
  isTauriRuntime,
  setNativeCapturePaused,
  type CaptureAvailability,
  type PasteTargetInfo,
} from './platform/desktop'
import {
  applyNativeHistoryBatch,
  applyNativeHistoryMutation,
  clearNativeOrdinaryHistory,
  createIncrementalHistoryPersistence,
  createNativeHistoryCollection,
  createSerializedHistoryOperationLane,
  deleteNativeHistoryCollection,
  getNativeStorageStats,
  listNativeHistoryCollections,
  renameNativeHistoryCollection,
  saveNativeHistorySnippet,
  type CapacityPolicy,
  type ExternalOcrPatch,
  type HistoryExclusiveLease,
  type StorageOperation,
} from './platform/history'
import {
  createOcrCoordinator,
  invalidateNativeClipboardOcr,
  listNativePendingOcrImages,
  markNativeClipOcrFailed,
  pumpStoredPendingOcr,
  recognizeNativeClipImage,
  setNativeClipboardOcrEnabled,
} from './platform/ocr'
import {
  clearClipThumbnailCache,
  evictClipThumbnailById,
} from './platform/thumbnailCache'
import { acknowledgeQuickPanelFirstFrame } from './platform/metrics'
import { detectNativeClipQr } from './platform/qr'
import { getLaunchAtStartup, loadPortableSettings, savePortableSettings, setCaptureExclusions, setElevatedPasteEnabled, setGlobalShortcut, setScreenCaptureProtection } from './platform/settings'
import { openExternalLink, openFilePath, revealFilePath, saveClipboardImage } from './platform/system'
import {
  observeWindowMaximizedState,
  runWindowAction,
  setOnboardingWindowActive,
  setQuickPanelPinned,
  setWindowMode,
  type WindowAction,
} from './platform/window'
import { useUpdater } from './composables/useUpdater'
import ClipContextMenu from './components/ClipContextMenu.vue'
import SnippetEditor from './components/SnippetEditor.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import ClipPreview from './components/ClipPreview.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import QuickPanel from './components/QuickPanel.vue'
import type { QuickClipRowView, QuickPanelHelpers } from './components/QuickPanel.types'
import LibraryManager from './components/LibraryManager.vue'
import type { LibraryManagerHelpers, LibrarySection, ManagerClipRowView, ManagerCollectionFilter } from './components/LibraryManager.types'
import OnboardingDialog from './components/OnboardingDialog.vue'
import { ONBOARDING_SAMPLE_ID, useOnboarding } from './composables/useOnboarding'
import { useNativeSettingsSync } from './composables/useNativeSettingsSync'
import { useStorageOperations } from './composables/useStorageOperations'
import { descriptorQueryKey, useNativeHistory, type NativeQueryDescriptor } from './composables/useNativeHistory'
import { useGlobalKeyboard } from './composables/useGlobalKeyboard'

type AppView = 'quick' | 'library'
type HistoryState = 'loading' | 'ready' | 'error'
type ClipFocusSurface = 'quick' | 'manager'
type ClipContextSurface = ClipFocusSurface | 'preview'
type NativeCapturePayload = Parameters<typeof createClipboardItem>[0]

interface ClipContextMenuState {
  clipId: string
  surface: ClipContextSurface
  x: number
  y: number
  restoreFocus: HTMLElement | null
  searchHadFocus: boolean
}

interface PendingRetentionChange {
  value: FiniteRetentionPeriod
  removedCount: number | null
}

interface SerializedManagerOperationOptions {
  policy?: CapacityPolicy
  retention?: RetentionPeriod
}

interface CollectionEditorState {
  mode: 'create' | 'rename'
  id?: string
  name: string
}

interface PermanentSnippetDeleteTarget {
  id: string
  title: string
  surface: ClipFocusSurface
}

// 品牌重命名不改已有持久化 key，避免 WebView/浏览器模式中的设置和演示历史失效。
const ITEMS_STORAGE_KEY = 'mypaste-demo-items-v1'
const SETTINGS_STORAGE_KEY = 'mypaste-ui-settings-v1'
const PORTABLE_SETTINGS_PENDING_KEY = 'quickpaste-portable-settings-pending'
const MAX_HISTORY_ITEMS = DEFAULT_HISTORY_POLICY.maxRecords
const MAX_PENDING_NATIVE_CAPTURES = 500
const HISTORY_RETRY_ATTEMPTS = 3
const HISTORY_RETRY_DELAY_MS = 200
const HISTORY_QUIT_FLUSH_TIMEOUT_MS = 900
const DELETE_UNDO_TIMEOUT_MS = 6_000
const EVENT_SUBSCRIPTION_ATTEMPTS = 3
const DIRECT_PASTE_ITEM_COUNT = 10
const NATIVE_HISTORY_PAGE_SIZE = 50
const UNFILTERED_NATIVE_QUERY_KEY = historyQueryKey(normalizeHistoryQuery({
  text: '',
  kinds: [],
  sourceApps: [],
  collection: { mode: 'any' },
  limit: NATIVE_HISTORY_PAGE_SIZE,
}))
const nativeRuntime = isTauriRuntime()

function writeStoredValue(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 浏览器存储被禁用或空间不足时，界面仍应保持可用。
  }
}

function readStoredItems(): ClipboardItem[] {
  // 原生端的 SQLite 历史是唯一真值，不能让旧版 localStorage 在空库时复活。
  if (nativeRuntime) return []
  try {
    const raw = localStorage.getItem(ITEMS_STORAGE_KEY)
    const parsed = raw ? parseClipboardItems(JSON.parse(raw)) : null
    if (parsed) return parsed
  } catch {
    // 损坏的演示状态不应阻止界面启动。
  }
  return demoClips.map((clip): LoadedClipboardItem => ({
    ...clip,
    searchTerms: [...clip.searchTerms],
  }))
}

function readStoredSettings(): StoredSettings {
  try {
    return parseStoredSettingsJson(localStorage.getItem(SETTINGS_STORAGE_KEY))
  } catch {
    return defaultStoredSettings()
  }
}

const storedSettings = readStoredSettings()
const storedRetentionPeriod = retentionPeriodForPolicy(storedSettings.historyPolicy)
const items = ref<ClipboardItem[]>(pruneExpiredClips(readStoredItems(), storedRetentionPeriod))
const knownSourceApps = ref(suggestSourceApps(items.value.map((clip) => clip.sourceApp), '', 200))
const knownSourceAppKeys = new Set(
  knownSourceApps.value.map((app) => app.normalize('NFKC').toLocaleLowerCase().trim()),
)
const query = ref('')
const quickSourceFilter = ref('')
const sourceSuggestionIndex = ref(0)
const managerQuery = ref('')
const committedQuickHighlightText = ref('')
const committedManagerHighlightText = ref('')
const managerKinds = ref<ClipKind[]>([])
const managerCollectionFilter = ref<ManagerCollectionFilter>('any')
let lastManagerSection: Exclude<LibrarySection, 'settings'> = 'all'
const managerSelectedId = ref(items.value[0]?.id ?? '')
const managerSelection = ref<ManagerSelection>(emptyManagerSelection())
const managerRangeAnchorId = ref<string | undefined>(undefined)
const managerBulkToolbarKey = ref(0)
const collections = ref<Collection[]>([])
const collectionEditor = ref<CollectionEditorState | null>(null)
const collectionDeleteTarget = ref<Collection | null>(null)
const permanentSnippetDeleteTarget = ref<PermanentSnippetDeleteTarget | null>(null)
const permanentSnippetDeleteError = ref('')
const collectionError = ref('')
const snippetDraft = ref<SnippetDraft | null>(null)
const snippetEditorKey = ref(0)
const snippetError = ref('')
const managerBatchError = ref('')
const managerOperationBusy = ref(false)
const snippetLoading = ref(false)
const activeFilter = ref<ClipKindFilter>('all')
const selectedId = ref(items.value[0]?.id ?? '')
const previewId = ref<string | null>(null)
const appStage = ref<HTMLElement | null>(null)
const quickPanel = ref<InstanceType<typeof QuickPanel> | null>(null)
const libraryManager = ref<InstanceType<typeof LibraryManager> | null>(null)
const hoverPreviewClip = ref<ClipboardItem | null>(null)
const qrScanState = ref<'idle' | 'scanning' | 'complete'>('idle')
const qrResults = ref<string[]>([])
const clipContextMenu = ref<ClipContextMenuState | null>(null)
const lastRemoved = ref<RemovedClip | null>(null)
const capturePaused = ref(storedSettings.capturePaused)
const captureHealth = ref<CaptureAvailability>({ available: !nativeRuntime, initialized: !nativeRuntime })
const clipboardSubscriptionReady = ref(true)
const captureHealthSubscriptionReady = ref(true)
const captureStateSubscriptionReady = ref(true)
const quitSubscriptionReady = ref(true)
const isComposing = ref(false)
const quickSearchComposing = ref(false)
const managerSearchComposing = ref(false)
const sensitiveAppComposing = ref(false)
const collectionNameComposing = ref(false)
const managerBulkDeleteConfirmOpen = ref(false)
const nativeGlobalCounts = ref<HistoryGlobalCounts | null>(null)
const currentView = ref<AppView>('quick')
const librarySection = ref<LibrarySection>('all')
const theme = ref<Theme>(storedSettings.theme)
const locale = ref<Locale>(storedSettings.locale)
const toastMessage = ref('')
const toastUrgent = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
const managerSearchInput = ref<HTMLInputElement | null>(null)
const libraryContent = ref<HTMLElement | null>(null)
const sensitiveAppInput = ref<HTMLInputElement | null>(null)
const sensitiveAppsTrigger = ref<HTMLButtonElement | null>(null)
const clearHistoryTrigger = ref<HTMLButtonElement | null>(null)
const retentionSelect = ref<HTMLSelectElement | null>(null)
const undoButton = ref<HTMLButtonElement | null>(null)
const libraryBackButton = ref<HTMLButtonElement | null>(null)
const previewPasteButton = ref<InstanceType<typeof ClipPreview> | null>(null)
const retentionDays = ref<RetentionPeriod>(storedRetentionPeriod)
const historyMaxRecords = ref(storedSettings.historyPolicy.maxRecords)
const historyMaxImageBytes = ref(storedSettings.historyPolicy.maxImageBytes)
const historyRetentionDays = ref<number | null>(storedSettings.historyPolicy.retentionDays)
const launchAtStartup = ref(storedSettings.launchAtStartup)
const hideDuringSharing = ref(storedSettings.hideDuringSharing)
const elevatedPasteEnabled = ref(storedSettings.elevatedPasteEnabled)
const excludedApps = ref([...storedSettings.excludedApps])
const sensitiveAppsOpen = ref(false)
const clearHistoryOpen = ref(false)
const clearHistoryError = ref('')
const pendingRetentionChange = ref<PendingRetentionChange | null>(null)
const retentionChangeInFlight = ref(false)
const retentionChangeError = ref('')
const sensitiveAppDraft = ref('')
const globalShortcut = ref(storedSettings.globalShortcut)
const globalShortcutAvailable = ref(!nativeRuntime)
const shortcutRecording = ref(false)
const targetApp = ref<string | null>(null)
const targetAppIcon = ref<string | null>(null)
const targetElevated = ref(false)
const quickPanelPinned = ref(storedSettings.quickPanelPinned)
const singleClickPaste = ref(storedSettings.singleClickPaste)
const autoCheckUpdates = ref(storedSettings.autoCheckUpdates)
const ocrEnabled = ref(storedSettings.ocrEnabled)
const quickPanelPinInFlight = ref(false)
const windowModeTransitioning = ref(false)
const windowActionInFlight = ref(false)
const windowMaximized = ref(false)
const pasteInFlight = ref(false)
const shortcutApplyInFlight = ref(false)
const relativeTimeNow = ref(new Date())
const historyState = ref<HistoryState>(nativeRuntime ? 'loading' : 'ready')
let toastTimer: ReturnType<typeof setTimeout> | undefined
let shortcutRecordingToastActive = false
let undoTimer: ReturnType<typeof setTimeout> | undefined
let relativeTimeTimer: ReturnType<typeof setInterval> | undefined
let disconnectNativeClipboard: (() => void) | undefined
let disconnectPasteTarget: (() => void) | undefined
let disconnectQuickPanelSession: (() => void) | undefined
let disconnectLibraryOpenRequested: (() => void) | undefined
let disconnectCaptureState: (() => void) | undefined
let disconnectCaptureAvailability: (() => void) | undefined
let disconnectQuitRequested: (() => void) | undefined
let disconnectWindowMaximizedState: (() => void) | undefined
let appUnmounted = false
let quitFlushInProgress = false
let capturedSequence = 0
const pendingNativeCaptures: NativeCapturePayload[] = []
const deferredStorageCaptures: NativeCapturePayload[] = []
let nativeRefreshAfterExclusive = false
let nativeRefreshAfterExclusiveForced = false
let suppressRetentionPolicySync = false
let previewLoadGeneration = 0
let hoverPreviewLoadGeneration = 0
let suppressedNativeHistoryItems: ClipboardItem[] | null = null
let quickSessionGeneration = 0
let qrScanGeneration = 0
let systemActionGeneration = 0
let snippetSessionGeneration = 0
let collectionDeleteRestoreFocus: HTMLElement | null = null
let permanentSnippetDeleteRestoreFocus: HTMLElement | null = null
let windowModeGeneration = 0
let activeQuickSessionId = 0
let quickFirstFrameGeneration = 0
let quickFirstFrameAcknowledgedSessionId = 0
let savedQuickListScrollTop = 0
let pendingSearchActionGeneration = 0
const nativeSettingsReady = ref(!nativeRuntime)
const {
  onboardingCompleted,
  onboardingPracticePending,
  onboardingStep,
  onboardingSampleBusy,
  onboardingDialog,
  onboardingSteps,
  currentOnboardingStep,
  onboardingPracticeVisible,
  finishOnboarding,
  finishOnboardingWithSample,
  dismissOnboardingPractice,
  focusOnboardingStep,
  advanceOnboarding,
} = useOnboarding({
  completed: storedSettings.onboardingCompleted,
  practicePending: storedSettings.onboardingPracticePending,
  nativeRuntime,
  globalShortcut,
  items,
  selectedId,
  searchInput,
  t,
  persistNativeSample: async (sample) => {
    const result = await runSerializedManagerOperation(() => applyNativeHistoryMutation({
      upserts: [sample],
      deleteIds: [],
      policy: currentHistoryPolicy(),
    }), 0)
    return result.status !== 'failed'
  },
  showToast,
})
// 字符串模板 ref 由 Vue 绑定，显式读取避免 TypeScript 将其误判为未使用。
void onboardingDialog
const {
  currentVersion,
  updateStatus,
  updateProgress,
  updateState,
  updateNoticeVisible,
  updateFailurePhase,
  updateBusy,
  updateStatusText,
  hideUpdateNotice,
  runUpdateCheck,
  installAvailableUpdate,
  retryFailedUpdate,
  openOfficialReleases,
  connectUpdaterBridge,
} = useUpdater({
  nativeRuntime,
  autoCheckUpdates,
  nativeSettingsReady,
  t,
  showToast,
  openSettings: () => openLibrary('settings'),
  flushHistory: flushHistoryWithRetry,
  isUnmounted: () => appUnmounted,
})
let restoreResultFocusAfterPreview = false
let previewOpenedFromSearch = false
let storedOcrPumpGeneration = 0
let storedOcrPumpPromise: Promise<void> | null = null

const { syncBooleanSetting: syncNativeBooleanSetting, resetExcludedApps: resetNativeExcludedApps } = useNativeSettingsSync({
  nativeRuntime,
  ready: nativeSettingsReady,
  capturePaused,
  launchAtStartup,
  hideDuringSharing,
  elevatedPasteEnabled,
  excludedApps,
  t,
  showToast,
})

const {
  nextCursor: nativeHistoryNextCursor,
  totalCount: nativeHistoryTotalCount,
  pageLoading: nativeHistoryPageLoading,
  refreshGeneration: nativeHistoryRefreshGeneration,
  searching: nativeHistorySearching,
  appliedQueryKey: nativeAppliedQueryKey,
  pendingUpserts: pendingNativeUpserts,
  invalidateQuery: invalidateNativeHistoryQuery,
  isCurrentGeneration: isCurrentNativeHistoryGeneration,
  cachedPayload,
  resolvePayload: resolveClipPayload,
  queryWithRetry: queryHistoryWithRetry,
  applyPageState: commitNativeHistoryPageState,
  runQuery: runNativeHistoryQuery,
  hasPendingSearch: hasPendingNativeHistorySearch,
  settlePendingSearch: settlePendingNativeHistorySearch,
  cancelSearchRefresh: cancelNativeHistorySearchRefresh,
  scheduleSearchRefresh: scheduleNativeHistorySearchRefresh,
  queueRefresh: queueNativeHistoryRefresh,
} = useNativeHistory({
  nativeRuntime,
  nativeSettingsReady,
  historyState,
  items,
  currentDescriptor: currentNativeQueryDescriptor,
  isFrozen: () => historyPersistence.isFrozen(),
  flush: () => historyPersistence.flush(),
  isUnmounted: () => appUnmounted,
  deferRefresh: (force) => {
    nativeRefreshAfterExclusive = true
    nativeRefreshAfterExclusiveForced ||= force
  },
  prepareRefresh: (force) => {
    if (currentView.value === 'library' && librarySection.value === 'settings'
      || historyPersistence.isFrozen()) {
      nativeRefreshAfterExclusive = true
      nativeRefreshAfterExclusiveForced ||= force
      return null
    }
    if (nativeRefreshAfterExclusive) {
      force ||= nativeRefreshAfterExclusiveForced
      nativeRefreshAfterExclusive = false
      nativeRefreshAfterExclusiveForced = false
    }
    return force
  },
  onPayloadsInvalidated: () => {
    previewLoadGeneration += 1
    hoverPreviewLoadGeneration += 1
    hoverPreviewClip.value = null
  },
  onQueryStarted: () => {
    previewId.value = null
    hoverPreviewLoadGeneration += 1
    hoverPreviewClip.value = null
  },
  applyPage: applyNativeHistoryPage,
})

const {
  storageStats,
  historyHealth,
  preparedRestore,
  busyStorageOperation,
  storageStatusMessage,
  refreshStorageState,
  createHistoryBackup,
  prepareHistoryRestore,
  commitHistoryRestore,
  discardHistoryRestore,
  compactHistoryDatabase,
  refreshHistoryStorage,
  openHistoryDataDirectory,
} = useStorageOperations({
  nativeRuntime,
  historyState,
  ocrEnabled,
  t,
  isUnmounted: () => appUnmounted,
  acquireLease: acquireStorageOperationLease,
  releaseLease: releaseStorageOperationLease,
  beforeRestore: async () => {
    clearClipThumbnailCache()
    invalidateStoredOcrPump()
    ocrCoordinator.invalidate()
    return invalidateNativeClipboardOcr()
  },
  adoptPolicy: adoptRestoredHistoryPolicy,
  reloadHistory: reloadHistoryAfterRestore,
  refreshCollections: refreshManagerCollections,
  resumePendingOcr: () => resumePendingOcr(),
})

const retentionSelectValue = computed(() => (
  historyRetentionDays.value === null ? 'forever' : String(historyRetentionDays.value)
))
const customRetentionDays = computed(() => {
  const value = historyRetentionDays.value
  return value !== null && ![7, 30, 90].includes(value) ? value : null
})

// 组合态只更新输入框，候选字未确认前，搜索结果、来源建议和管理页勾选保持原样。
const quickQueryBeforeComposition = ref('')
const quickSearchIntent = computed(() => parseQuickSearch(
  quickSearchComposing.value ? quickQueryBeforeComposition.value : query.value, quickSourceFilter.value,
))
const managerFilterQuery = computed(() => managerSearchComposing.value
  ? committedManagerHighlightText.value
  : managerQuery.value)
const sourceSuggestions = computed(() => (
  quickSearchIntent.value.sourceFragment === undefined
    ? []
    : suggestSourceApps(knownSourceApps.value, quickSearchIntent.value.sourceFragment)
))
const visibleItems = computed(() => nativeRuntime
  ? items.value
  : applyClipFilter(items.value, {
      query: quickSearchIntent.value.text,
      kind: activeFilter.value,
      ...(quickSearchIntent.value.sourceApp
        ? { sourceApps: [quickSearchIntent.value.sourceApp] }
        : {}),
      ...(quickSearchIntent.value.permanent ? { permanent: true } : {}),
    }))

const directSearchHighlighter = computed(() => createSearchHighlighter(committedQuickHighlightText.value))
const managerSearchHighlighter = computed(() => createSearchHighlighter(committedManagerHighlightText.value))

watch(() => quickSearchIntent.value.text, (text) => {
  if (!quickSearchComposing.value) committedQuickHighlightText.value = text
}, { immediate: true })

function hasVisibleSearchMatch(clip: ClipboardItem, highlighter: SearchHighlighter): boolean {
  if (!highlighter.hasTerms) return false
  return highlighter.hasMatch(clip.title)
    || highlighter.hasMatch(clip.content)
    || highlighter.hasMatch(clip.sourceApp)
}

function isOcrOnlyMatch(clip: ClipboardItem, highlighter: SearchHighlighter): boolean {
  return nativeRuntime && historyMatchBadge(clip, highlighter.hasTerms) === 'ocr'
}

function isPhoneticOnlyMatch(clip: ClipboardItem, highlighter: SearchHighlighter): boolean {
  if (!highlighter.hasTerms) return false
  if (nativeRuntime && clip.payloadLoaded === false) {
    return historyMatchBadge(clip, highlighter.hasTerms) === 'index'
  }
  return !hasVisibleSearchMatch(clip, highlighter)
}

function hasMissingFiles(clip: ClipboardItem): boolean {
  return clip.kind === 'file' && Boolean(clip.files?.some((file) => !file.exists))
}

function fileAvailabilityLabel(clip: ClipboardItem): string {
  const files = clip.files ?? []
  return t('fileAvailability', {
    available: files.filter((file) => file.exists).length,
    total: files.length,
  })
}

function ocrStatusLabel(clip: ClipboardItem): string {
  if (clip.ocrStatus === 'pending') return t('ocrPending')
  if (clip.ocrStatus === 'completed') return t('ocrCompleted')
  if (clip.ocrStatus === 'unavailable') return t('ocrUnavailable')
  if (clip.ocrStatus === 'oversized') return t('ocrOversized')
  return t('ocrFailed')
}

function isTitleRepeatingContent(title: string, content: string): boolean {
  if (!title || title === content || content.startsWith(title) || title.startsWith(content)) {
    return true
  }
  const comparableTitle = title.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ')
  const comparableContent = content.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ')
  return !comparableTitle
    || comparableTitle === comparableContent
    || comparableContent.startsWith(comparableTitle)
    || comparableTitle.startsWith(comparableContent)
}

function clipSummaryText(
  clip: ClipboardItem,
  highlighter: SearchHighlighter,
  phoneticOnly: boolean,
  preserveDistinctTitle = false,
): string {
  const title = clip.title.trim()
  const content = clip.content.trim()
  if (!content) return title

  if (highlighter.hasTerms && !phoneticOnly) {
    const titleMatches = highlighter.hasMatch(title)
    const contentMatches = highlighter.hasMatch(content)
    if (titleMatches && !contentMatches) return highlighter.preview(title)
    if (!titleMatches && !contentMatches) return title || highlighter.preview(content)
    if (preserveDistinctTitle && title && clip.kind !== 'image' && clip.kind !== 'link' && clip.kind !== 'file') {
      if (!isTitleRepeatingContent(title, content)) {
        return `${title} · ${highlighter.preview(content)}`
      }
    }
    return highlighter.preview(content)
  }

  if (clip.kind === 'image') return title
  if (clip.kind === 'link') return highlighter.preview(content)
  if (clip.kind === 'file') {
    return (clip.files?.length ?? 0) > 1
      ? `${title} · ${highlighter.preview(content)}`
      : highlighter.preview(content)
  }

  return isTitleRepeatingContent(title, content)
    ? highlighter.preview(content)
    : `${title} · ${highlighter.preview(content)}`
}

function buildClipRowView(
  clip: ClipboardItem,
  highlighter: SearchHighlighter,
  preserveDistinctTitle: boolean,
): QuickClipRowView & ManagerClipRowView {
  const ocrOnly = isOcrOnlyMatch(clip, highlighter)
  const phoneticOnly = !ocrOnly && isPhoneticOnlyMatch(clip, highlighter)
  const summaryText = clipSummaryText(clip, highlighter, phoneticOnly, preserveDistinctTitle)
  const contentSegments: HighlightSegment[] = highlighter.hasTerms
    ? highlighter.segments(summaryText)
    : [{ text: summaryText, matched: false }]
  const sourceSegments: HighlightSegment[] = highlighter.hasTerms
    ? highlighter.segments(clip.sourceApp)
    : [{ text: clip.sourceApp, matched: false }]

  let badgeKind: 'ocr' | 'phonetic' | 'ocrStatus' | null = null
  let badgeText = ''
  if (ocrOnly) {
    badgeKind = 'ocr'
    badgeText = t('ocrMatch')
  } else if (phoneticOnly) {
    badgeKind = 'phonetic'
    badgeText = t(nativeRuntime ? 'indexMatch' : 'pinyinMatch')
  } else if (clip.kind === 'image' && clip.ocrStatus) {
    badgeKind = 'ocrStatus'
    badgeText = ocrStatusLabel(clip)
  }

  return {
    clip,
    contentSegments,
    sourceSegments,
    badgeKind,
    badgeText,
    missingFilesLabel: hasMissingFiles(clip) ? fileAvailabilityLabel(clip) : null,
  }
}

let lastSerializedOperationUpdatedGlobalCounts = false
let quickRowCacheHighlighter: SearchHighlighter | null = null
let quickRowCacheLocale: Locale | null = null
let quickRowCache = new WeakMap<ClipboardItem, QuickClipRowView>()
let managerRowCacheHighlighter: SearchHighlighter | null = null
let managerRowCacheLocale: Locale | null = null
let managerRowCache = new WeakMap<ClipboardItem, ManagerClipRowView>()

const quickClipRows = computed<QuickClipRowView[]>(() => {
  const highlighter = directSearchHighlighter.value
  const currentLocale = locale.value
  if (highlighter !== quickRowCacheHighlighter || currentLocale !== quickRowCacheLocale) {
    quickRowCacheHighlighter = highlighter
    quickRowCacheLocale = currentLocale
    quickRowCache = new WeakMap<ClipboardItem, QuickClipRowView>()
  }
  return visibleItems.value.map((clip) => {
    const cached = quickRowCache.get(clip)
    if (cached) return cached
    const row = buildClipRowView(clip, highlighter, false)
    quickRowCache.set(clip, row)
    return row
  })
})

const selectedIndex = computed(() => visibleItems.value.findIndex((clip) => clip.id === selectedId.value))
const selectedClip = computed(() => visibleItems.value.find((clip) => clip.id === selectedId.value) ?? null)
const selectionAnnouncement = computed(() => {
  if (!selectedClip.value || selectedIndex.value < 0) return t('noClipboardSelection')
  return t('clipboardSelection', {
    position: selectedIndex.value + 1,
    count: visibleItems.value.length,
    title: selectedClip.value.title,
    source: selectedClip.value.sourceApp,
  })
})
const previewClip = computed(() => {
  const clip = items.value.find((candidate) => candidate.id === previewId.value)
  return clip ? cachedPayload(clip) : null
})
const previewCodeLanguage = computed(() => {
  const clip = previewClip.value
  return clip?.kind === 'code' ? inferCodeLanguage(clip.title, clip.content) : undefined
})
const shortcutConflictMessage = computed(() => {
  const conflict = shortcutConflict(globalShortcut.value)
  if (conflict === 'plainTextPaste') return t('shortcutConflictPlainTextPaste')
  if (conflict === 'pasteSpecial') return t('shortcutConflictPasteSpecial')
  return ''
})
watch(previewClip, (clip) => {
  const generation = ++qrScanGeneration
  qrResults.value = []
  qrScanState.value = 'idle'
  if (!clip || clip.kind !== 'image') return

  qrScanState.value = 'scanning'
  void detectNativeClipQr(clip.id).then((results) => {
    if (appUnmounted
      || generation !== qrScanGeneration
      || previewId.value !== clip.id) return
    if (results === null) {
      qrScanState.value = 'idle'
      return
    }
    qrResults.value = results
    qrScanState.value = 'complete'
  })
})
const contextMenuClip = computed(() => (
  clipContextMenu.value
    ? (() => {
        const clip = items.value.find((candidate) => candidate.id === clipContextMenu.value?.clipId)
        if (!clip) return null
        return cachedPayload(clip) ?? clip
      })()
    : null
))
const allHistoryCount = computed(() => {
  if (!nativeRuntime) return items.value.length
  if (nativeGlobalCounts.value) return nativeGlobalCounts.value.all
  if (storageStats.value && storageStats.value.recordCount > 0) return storageStats.value.recordCount
  return nativeHistoryTotalCount.value
})
const pinnedCount = computed(() => {
  if (!nativeRuntime) return items.value.filter((clip) => clip.pinned).length
  if (nativeGlobalCounts.value) return nativeGlobalCounts.value.pinned
  if (storageStats.value && storageStats.value.recordCount > 0) return storageStats.value.pinnedCount
  return items.value.filter((clip) => clip.pinned).length
})
const ordinaryHistoryCount = computed(() => items.value.filter((clip) => (
  !clip.pinned && clip.permanent !== true
)).length)
const ordinaryClearLabel = computed(() => t('clearOrdinaryHistory'))
const ordinaryClearDescription = computed(() => nativeRuntime
  ? t('clearOrdinaryHistoryNativeDescription')
  : t('clearOrdinaryHistoryDescription', { count: ordinaryHistoryCount.value }))
const imageCount = computed(() => {
  if (!nativeRuntime) return items.value.filter((clip) => clip.kind === 'image').length
  if (nativeGlobalCounts.value) return nativeGlobalCounts.value.image
  return items.value.filter((clip) => clip.kind === 'image').length
})
const captureAvailability = computed<'starting' | 'available' | 'unavailable'>(() => {
  if (!nativeRuntime) return 'available'
  if (!clipboardSubscriptionReady.value
    || !captureHealthSubscriptionReady.value
    || !captureStateSubscriptionReady.value) return 'unavailable'
  if (!captureHealth.value.initialized) return 'starting'
  return captureHealth.value.available ? 'available' : 'unavailable'
})
const captureStatusText = computed(() => {
  if (captureAvailability.value === 'starting') return t('captureStarting')
  if (captureAvailability.value === 'unavailable') return t('captureUnavailable')
  return capturePaused.value ? t('paused') : t('recording')
})
const libraryItems = computed(() => {
  if (nativeRuntime) {
    return librarySection.value === 'pinned' ? items.value.filter((clip) => clip.pinned) : items.value
  }
  const sectionItems = librarySection.value === 'pinned'
    ? items.value.filter((clip) => clip.pinned)
    : librarySection.value === 'images'
      ? items.value.filter((clip) => clip.kind === 'image')
      : items.value
  const filtered = sectionItems.filter((clip) => (
    (managerKinds.value.length === 0 || managerKinds.value.includes(clip.kind))
  ))
  return applyClipFilter(filtered, { query: managerFilterQuery.value, kind: 'all' })
})
const managerClipRows = computed<ManagerClipRowView[]>(() => {
  const highlighter = managerSearchHighlighter.value
  const currentLocale = locale.value
  if (highlighter !== managerRowCacheHighlighter || currentLocale !== managerRowCacheLocale) {
    managerRowCacheHighlighter = highlighter
    managerRowCacheLocale = currentLocale
    managerRowCache = new WeakMap<ClipboardItem, ManagerClipRowView>()
  }
  return libraryItems.value.map((clip) => {
    const cached = managerRowCache.get(clip)
    if (cached) return cached
    const row = buildClipRowView(clip, highlighter, true)
    managerRowCache.set(clip, row)
    return row
  })
})
const managerSelectedCount = computed(() => countManagerSelection(managerSelection.value))
const managerTotalCount = computed(() => nativeRuntime ? nativeHistoryTotalCount.value : libraryItems.value.length)
const managerBulkSelectionState = computed(() => {
  try {
    return managerSelectionState(managerSelection.value, managerTotalCount.value)
  } catch {
    return 'none'
  }
})
const managerSelectionIncludesPinned = computed(() => {
  const selection = managerSelection.value
  if (selection.mode === 'allMatching') return true
  return libraryItems.value.some((clip) => selection.ids.has(clip.id) && clip.pinned)
})
const managerSelectionIncludesPermanent = computed(() => {
  const selection = managerSelection.value
  if (selection.mode === 'allMatching') return true
  return libraryItems.value.some((clip) => selection.ids.has(clip.id) && clip.permanent === true)
})
const managerSelectionBusy = computed(() => (
  managerOperationBusy.value || nativeQueryPending.value
))
const managerEmptyState = computed(() => {
  if (managerFilterQuery.value.trim()) {
    return { icon: Search, title: t('noResults'), hint: t('noResultsHint'), canClear: true }
  }
  if (librarySection.value === 'images') {
    return { icon: ImageIcon, title: t('noImages'), hint: t('noImagesHint'), canClear: false }
  }
  if (librarySection.value === 'pinned') {
    return { icon: Pin, title: t('managerEmpty'), hint: t('managerEmptyHint'), canClear: false }
  }
  return { icon: Clock3, title: t('emptyHistory'), hint: t('emptyHistoryHint'), canClear: false }
})
const canAddSensitiveApp = computed(() => {
  const candidate = sensitiveAppDraft.value.trim()
  return Boolean(candidate)
    && !excludedApps.value.some((app) => app.toLocaleLowerCase() === candidate.toLocaleLowerCase())
})
const excludedAppSuggestions = computed(() => {
  const excluded = new Set(excludedApps.value.map((app) => app.toLocaleLowerCase()))
  return knownSourceApps.value.filter((app) => !excluded.has(app.toLocaleLowerCase())).slice(0, 12)
})
const modalOverlayOpen = computed(() => (
  sensitiveAppsOpen.value
  || clearHistoryOpen.value
  || pendingRetentionChange.value !== null
  || collectionDeleteTarget.value !== null
  || permanentSnippetDeleteTarget.value !== null
  || snippetDraft.value !== null
  || managerBulkDeleteConfirmOpen.value
))
const filters = computed<Array<{ id: ClipKindFilter; label: string }>>(() => [
  { id: 'all', label: t('all') },
  { id: 'text', label: t('text') },
  { id: 'code', label: t('code') },
  { id: 'link', label: t('link') },
  { id: 'image', label: t('image') },
  { id: 'file', label: t('file') },
  { id: 'pinned', label: t('pinned') },
])
const quickEmptyCategory = computed(() => {
  if (query.value.trim() || quickSourceFilter.value || activeFilter.value === 'all') return null
  if (activeFilter.value === 'pinned') {
    return { icon: Pin, title: t('emptyPinned'), hint: t('emptyPinnedHint') }
  }
  if (activeFilter.value === 'image') {
    return { icon: ImageIcon, title: t('noImages'), hint: t('noImagesHint') }
  }
  const category = t(activeFilter.value)
  return {
    icon: kindIcon(activeFilter.value),
    title: t('emptyCategory', { category }),
    hint: t('emptyCategoryHint', { category }),
  }
})

const nativeQueryPending = computed(() => {
  if (!nativeRuntime || historyState.value !== 'ready') return false
  if (nativeHistoryRefreshGeneration.value !== null) return true
  const descriptor = currentNativeQueryDescriptor()
  if (!descriptor) return false
  return descriptorQueryKey(descriptor) !== nativeAppliedQueryKey.value
})

const quickPanelState = computed(() => ({
  inert: onboardingStep.value >= 0 || modalOverlayOpen.value,
  nativeRuntime,
  quitSubscriptionReady: quitSubscriptionReady.value,
  captureAvailability: captureAvailability.value,
  capturePaused: capturePaused.value,
  captureStatusText: captureStatusText.value,
  targetApp: targetApp.value,
  targetAppIcon: targetAppIcon.value,
  targetElevated: targetElevated.value,
  quickPanelPinned: quickPanelPinned.value,
  singleClickPaste: singleClickPaste.value,
  quickPanelPinInFlight: quickPanelPinInFlight.value,
  nativeSettingsReady: nativeSettingsReady.value,
  theme: theme.value,
  windowModeTransitioning: windowModeTransitioning.value,
  windowActionInFlight: windowActionInFlight.value,
  query: query.value,
  searchLoading: currentView.value === 'quick' && nativeHistorySearching.value,
  quickQueryPending: nativeQueryPending.value,
  quickSourceFilter: quickSourceFilter.value,
  permanentSearch: Boolean(quickSearchIntent.value.permanent),
  sourceSuggestions: sourceSuggestions.value,
  sourceSuggestionIndex: sourceSuggestionIndex.value,
  activeDescendant: sourceSuggestions.value.length > 0
    ? `source-suggestion-${sourceSuggestionIndex.value}`
    : undefined,
  filters: filters.value,
  activeFilter: activeFilter.value,
  pinnedCount: pinnedCount.value,
  onboardingPracticeVisible: onboardingPracticeVisible.value,
  globalShortcut: globalShortcut.value,
  previewActive: previewClip.value !== null,
  hoverPreviewClip: hoverPreviewClip.value,
  historyState: historyState.value,
  selectionAnnouncement: selectionAnnouncement.value,
  visibleItems: visibleItems.value,
  visibleRows: quickClipRows.value,
  nativeHistoryTotalCount: nativeHistoryTotalCount.value,
  selectedId: selectedId.value,
  nativeHistoryNextCursor: nativeQueryPending.value ? undefined : nativeHistoryNextCursor.value,
  nativeHistoryPageLoading: nativeHistoryPageLoading.value,
  itemsCount: items.value.length,
  quickEmptyCategory: quickEmptyCategory.value,
  relativeTimeNow: relativeTimeNow.value,
  locale: locale.value,
}))

const quickPanelHelpers: QuickPanelHelpers = {
  t,
  kindIcon,
  clipResultId,
  directPasteAriaShortcuts,
  directPasteLabel,
}

const libraryManagerState = computed(() => ({
  inert: modalOverlayOpen.value,
  modalHost: appStage.value,
  section: librarySection.value,
  nativeRuntime,
  allHistoryCount: allHistoryCount.value,
  nativeHistoryTotalCount: nativeHistoryTotalCount.value,
  itemsCount: items.value.length,
  pinnedCount: pinnedCount.value,
  imageCount: imageCount.value,
  collections: collections.value,
  collectionEditor: collectionEditor.value,
  collectionError: collectionError.value,
  managerOperationBusy: managerOperationBusy.value,
  managerCollectionFilter: managerCollectionFilter.value,
  theme: theme.value,
  windowModeTransitioning: windowModeTransitioning.value,
  windowActionInFlight: windowActionInFlight.value,
  windowMaximized: windowMaximized.value,
  managerQuery: managerQuery.value,
  searchLoading: currentView.value === 'library' && librarySection.value !== 'settings' && nativeHistorySearching.value,
  managerKinds: managerKinds.value,
  locale: locale.value,
  historyState: historyState.value,
  libraryItems: libraryItems.value,
  libraryRows: managerClipRows.value,
  snippetLoading: snippetLoading.value,
  ordinaryHistoryCount: ordinaryHistoryCount.value,
  ordinaryClearLabel: ordinaryClearLabel.value,
  managerBulkToolbarKey: managerBulkToolbarKey.value,
  managerBulkSelectionState: managerBulkSelectionState.value,
  managerSelectedCount: managerSelectedCount.value,
  managerSelectionBusy: managerSelectionBusy.value,
  managerBatchError: managerBatchError.value,
  managerSelectionIncludesPinned: managerSelectionIncludesPinned.value,
  managerSelectionIncludesPermanent: managerSelectionIncludesPermanent.value,
  managerSelectedId: managerSelectedId.value,
  nativeHistoryNextCursor: nativeQueryPending.value ? undefined : nativeHistoryNextCursor.value,
  nativeHistoryPageLoading: nativeHistoryPageLoading.value,
  managerEmptyState: managerEmptyState.value,
  relativeTimeNow: relativeTimeNow.value,
}))

const libraryManagerHelpers: LibraryManagerHelpers = {
  t,
  kindIcon,
  managerClipSelected,
}

function setManagerSearchElement(element: HTMLInputElement | null) {
  managerSearchInput.value = element
}

function setLibraryContentElement(element: HTMLElement | null) {
  libraryContent.value = element
}

function setLibraryBackButton(element: HTMLButtonElement | null) {
  libraryBackButton.value = element
}

function setClearHistoryTrigger(element: HTMLButtonElement | null) {
  clearHistoryTrigger.value = element
}

function setQuickSearchElement(element: HTMLInputElement | null) {
  searchInput.value = element
}

function currentNativeQueryDescriptor(cursor?: string): NativeQueryDescriptor | null {
  if (!nativeRuntime || currentView.value === 'library' && librarySection.value === 'settings') return null

  let kinds: ClipKind[] = []
  let sourceApps: string[] = []
  let pinned: boolean | undefined
  let permanent: boolean | undefined
  let text = query.value
  let collection: HistoryQuery['collection'] = { mode: 'any' }
  let impossible = false

  if (currentView.value === 'quick') {
    text = quickSearchIntent.value.text
    sourceApps = quickSearchIntent.value.sourceApp ? [quickSearchIntent.value.sourceApp] : []
    permanent = quickSearchIntent.value.permanent ? true : undefined
    if (quickSearchIntent.value.sourceFragment !== undefined) impossible = true
    if (activeFilter.value !== 'all' && activeFilter.value !== 'pinned') kinds = [activeFilter.value]
    if (activeFilter.value === 'pinned') pinned = true
  } else {
    text = managerFilterQuery.value
    kinds = [...managerKinds.value]
    collection = managerCollectionFilter.value === 'unfiled'
      ? { mode: 'unfiled' }
      : managerCollectionFilter.value.startsWith('collection:')
        ? { mode: 'collection', id: managerCollectionFilter.value.slice('collection:'.length) }
        : { mode: 'any' }
    if (librarySection.value === 'images') {
      impossible = kinds.length > 0 && !kinds.includes('image')
      kinds = ['image']
    }
    if (librarySection.value === 'pinned') {
      impossible = pinned === false
      pinned = true
    }
  }

  return {
    query: normalizeHistoryQuery({
      text,
      kinds,
      sourceApps,
      collection,
      ...(pinned === undefined ? {} : { pinned }),
      ...(permanent === undefined ? {} : { permanent }),
      limit: NATIVE_HISTORY_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    }),
    impossible,
  }
}

function currentHistoryPolicy(): CapacityPolicy {
  return {
    maxRecords: historyMaxRecords.value,
    maxImageBytes: historyMaxImageBytes.value,
    retentionDays: historyRetentionDays.value,
  }
}

function nativePersistenceTarget(visible: ClipboardItem[]): ClipboardItem[] {
  if (pendingNativeUpserts.size === 0) return visible
  let target = visible
  for (const clip of pendingNativeUpserts.values()) {
    target = mergeCapturedClipIntoHistory(
      target,
      clip,
      retentionDays.value,
      Math.max(historyMaxRecords.value, target.length + 1),
    )
  }
  return target
}

function applyNativeGlobalCounts(page: HistoryPage, queryKey: string, append = false): boolean {
  if (page.globalCounts) {
    nativeGlobalCounts.value = { ...page.globalCounts }
    return true
  }
  if (!append && queryKey === UNFILTERED_NATIVE_QUERY_KEY) {
    nativeGlobalCounts.value = {
      all: page.totalCount,
      pinned: Math.min(page.totalCount, page.items.filter((clip) => clip.pinned).length),
      image: Math.min(page.totalCount, page.items.filter((clip) => clip.kind === 'image').length),
    }
    return true
  }
  return false
}

function handleCapacityPruned(ids: string[], updateGlobalCounts = true) {
  const prunedIds = new Set(ids)
  for (const id of prunedIds) {
    pendingNativeUpserts.delete(id)
    evictClipThumbnailById(id)
  }
  if (nativeRuntime && updateGlobalCounts && prunedIds.size > 0 && nativeGlobalCounts.value !== null) {
    const nextAll = Math.max(0, nativeGlobalCounts.value.all - prunedIds.size)
    const removedVisibleImages = items.value.filter((clip) => prunedIds.has(clip.id) && clip.kind === 'image').length
    nativeGlobalCounts.value = {
      all: nextAll,
      pinned: Math.min(nextAll, nativeGlobalCounts.value.pinned),
      image: Math.min(nextAll, Math.max(0, nativeGlobalCounts.value.image - removedVisibleImages)),
    }
  }
  if (prunedIds.size > 0 && countManagerSelection(managerSelection.value) > 0) {
    clearManagerSelection()
    managerBulkToolbarKey.value += 1
  }
  if (!items.value.some((clip) => prunedIds.has(clip.id))) return

  const removedVisibleCount = items.value.filter((clip) => prunedIds.has(clip.id)).length
  items.value = items.value.filter((clip) => !prunedIds.has(clip.id))
  if (nativeRuntime) nativeHistoryTotalCount.value = Math.max(0, nativeHistoryTotalCount.value - removedVisibleCount)
  if (!visibleItems.value.some((clip) => clip.id === selectedId.value)) {
    selectedId.value = visibleItems.value[0]?.id ?? ''
  }
  if (!libraryItems.value.some((clip) => clip.id === managerSelectedId.value)) {
    managerSelectedId.value = libraryItems.value[0]?.id ?? ''
  }
  if (previewId.value && prunedIds.has(previewId.value)) {
    previewId.value = null
    restoreResultFocusAfterPreview = false
  }
  if (clipContextMenu.value && prunedIds.has(clipContextMenu.value.clipId)) {
    clipContextMenu.value = null
  }
  if (lastRemoved.value && prunedIds.has(lastRemoved.value.clip.id)) {
    lastRemoved.value = null
    if (undoTimer) clearTimeout(undoTimer)
    undoTimer = undefined
  }
}

const historyPersistence = createIncrementalHistoryPersistence(applyNativeHistoryMutation, {
  onSaveFailed: () => showToast(t('historySaveFailed'), true),
  onCapacityPruned: handleCapacityPruned,
})
const historyOperationLane = createSerializedHistoryOperationLane(historyPersistence)

function currentOcrItem(id: string): ClipboardItem | undefined {
  return pendingNativeUpserts.get(id) ?? items.value.find((item) => item.id === id)
}

function withOcrPatch(
  item: ClipboardItem,
  id: string,
  imageHash: string,
  patch: ExternalOcrPatch,
): ClipboardItem {
  if (item.id !== id
    || item.kind !== 'image'
    || item.imageHash !== imageHash
    || item.ocrStatus !== 'pending') return item
  if (item.payloadLoaded === false) {
    return { ...item, imageHash, ocrStatus: patch.ocrStatus }
  }
  const next: LoadedClipboardItem = { ...item, imageHash, ocrStatus: patch.ocrStatus }
  if (patch.ocrStatus === 'completed') next.ocrText = patch.ocrText
  else delete next.ocrText
  return next
}

const ocrCoordinator = createOcrCoordinator({
  enabled: () => nativeRuntime && ocrEnabled.value && !appUnmounted,
  getItem: currentOcrItem,
  recognize: recognizeNativeClipImage,
  fail: markNativeClipOcrFailed,
  acknowledge: (id, imageHash, patch) => (
    historyPersistence.acknowledgeExternalOcrPatch(id, imageHash, patch)
  ),
  apply: (id, imageHash, patch) => {
    const pending = pendingNativeUpserts.get(id)
    if (pending) pendingNativeUpserts.set(id, withOcrPatch(pending, id, imageHash, patch))
    items.value = items.value.map((item) => withOcrPatch(item, id, imageHash, patch))
  },
})

function resumePendingOcr(candidates: readonly ClipboardItem[] = items.value): void {
  if (!nativeRuntime || !ocrEnabled.value || appUnmounted) return
  // 新捕获会在持久化后直接入队；恢复路径从 SQLite 游标分页，避免只覆盖当前 UI 页。
  void candidates
  if (storedOcrPumpPromise) return
  const generation = storedOcrPumpGeneration
  const pump = pumpStoredPendingOcr(ocrCoordinator, {
    enabled: () => nativeRuntime && ocrEnabled.value && !appUnmounted,
    current: () => generation === storedOcrPumpGeneration,
    list: listNativePendingOcrImages,
  })
  storedOcrPumpPromise = pump
  void pump.finally(() => {
    if (storedOcrPumpPromise === pump) storedOcrPumpPromise = null
  })
}

function invalidateStoredOcrPump(): void {
  storedOcrPumpGeneration += 1
  storedOcrPumpPromise = null
}

async function refreshManagerCollections(): Promise<boolean> {
  if (!nativeRuntime) return false
  const loaded = await listNativeHistoryCollections()
  if (appUnmounted || loaded === null) return false
  collections.value = loaded
  if (managerCollectionFilter.value.startsWith('collection:')) {
    const id = managerCollectionFilter.value.slice('collection:'.length)
    if (!loaded.some((collection) => collection.id === id)) managerCollectionFilter.value = 'unfiled'
  }
  return true
}

async function replayDeferredManagerCaptures(): Promise<void> {
  const captures = deferredStorageCaptures.splice(0)
  if (captures.length === 0 || appUnmounted) return
  const replayed = await mergeNativeCaptures(captures, false)
  if (replayed) return
  for (const payload of captures) {
    pendingNativeCaptures.push(payload)
    if (pendingNativeCaptures.length > MAX_PENDING_NATIVE_CAPTURES) pendingNativeCaptures.shift()
  }
}

async function runSerializedManagerOperation<T>(
  mutate: () => Promise<T | null>,
  oldVisualIndex = Math.max(0, libraryItems.value.findIndex((clip) => clip.id === managerSelectedId.value)),
  options: SerializedManagerOperationOptions = {},
) {
  if (!nativeRuntime || managerOperationBusy.value || historyState.value !== 'ready') {
    return { status: 'failed' as const }
  }
  managerOperationBusy.value = true
  lastSerializedOperationUpdatedGlobalCounts = false
  historyOperationLane.invalidate()
  const operationGeneration = invalidateNativeHistoryQuery()
  let refreshedPage: HistoryPage | null = null
  let refreshedQueryKey = ''
  try {
    const result = await historyOperationLane.run({
      mutate,
      refresh: async () => {
        const descriptor = currentNativeQueryDescriptor()
        if (!descriptor) return null
        refreshedQueryKey = descriptorQueryKey(descriptor)
        if (descriptor.impossible) {
          const countsPage = await queryHistoryWithRetry(normalizeHistoryQuery({
            text: '',
            kinds: [],
            sourceApps: [],
            collection: { mode: 'any' },
            limit: 1,
          }), operationGeneration)
          refreshedPage = {
            items: [],
            totalCount: 0,
            ...(countsPage?.globalCounts ? { globalCounts: countsPage.globalCounts } : {}),
          }
        } else {
          refreshedPage = await queryHistoryWithRetry(descriptor.query, operationGeneration)
        }
        if (!refreshedPage) return null
        const latest = currentNativeQueryDescriptor()
        if (!latest || descriptorQueryKey(latest) !== refreshedQueryKey) return null
        return { items: refreshedPage.items, policy: options.policy ?? currentHistoryPolicy() }
      },
      commit: (snapshot) => {
        if (!refreshedPage) return
        pendingNativeUpserts.clear()
        const nextItems = pruneExpiredClips(snapshot.items, options.retention ?? retentionDays.value)
        suppressedNativeHistoryItems = nextItems
        items.value = nextItems
        commitNativeHistoryPageState(refreshedPage, refreshedQueryKey)
        lastSerializedOperationUpdatedGlobalCounts = applyNativeGlobalCounts(
          refreshedPage,
          refreshedQueryKey,
          false,
        )
        historyState.value = 'ready'
        const focusedStillVisible = libraryItems.value.some((clip) => clip.id === managerSelectedId.value)
        if (!focusedStillVisible) {
          managerSelectedId.value = libraryItems.value[
            Math.min(oldVisualIndex, Math.max(0, libraryItems.value.length - 1))
          ]?.id ?? ''
        }
        nextTick(() => {
          if (suppressedNativeHistoryItems === nextItems) suppressedNativeHistoryItems = null
        })
      },
    })
    if (result.status === 'committedRefreshFailed' && !appUnmounted) {
      queueNativeHistoryRefresh(true)
    }
    return result
  } finally {
    managerOperationBusy.value = false
    await replayDeferredManagerCaptures()
  }
}

function mergeKnownSourceApps(clips: readonly ClipboardItem[]) {
  const additions: string[] = []
  for (const clip of clips) {
    const trimmed = clip.sourceApp.trim()
    if (!trimmed) continue
    const key = trimmed.normalize('NFKC').toLocaleLowerCase()
    if (knownSourceAppKeys.has(key)) continue
    knownSourceAppKeys.add(key)
    additions.push(trimmed)
  }
  if (additions.length === 0) return
  knownSourceApps.value = suggestSourceApps([
    ...knownSourceApps.value,
    ...additions,
  ], '', 200)
}

watch(items, (value, previous) => {
  mergeKnownSourceApps(value)
  if (clipContextMenu.value && !value.some((clip) => clip.id === clipContextMenu.value?.clipId)) {
    closeClipContextMenu()
  }
  if (nativeRuntime) {
    if (suppressedNativeHistoryItems === value) {
      suppressedNativeHistoryItems = null
      return
    }
    if (historyState.value !== 'ready') return
    historyPersistence.schedule(previous, nativePersistenceTarget(value), currentHistoryPolicy())
  } else {
    writeStoredValue(ITEMS_STORAGE_KEY, value)
  }
})

watch(retentionDays, () => {
  if (!suppressRetentionPolicySync) {
    historyRetentionDays.value = retentionDays.value === 'forever' ? null : Number(retentionDays.value)
  }
  if (!nativeRuntime || historyState.value !== 'ready') return
  historyPersistence.schedule(items.value, nativePersistenceTarget(items.value), currentHistoryPolicy())
})

watch(theme, (value) => {
  document.documentElement.dataset.theme = value
}, { immediate: true })

function currentUserSettings(): StoredSettings {
  return {
    settingsVersion: SETTINGS_SCHEMA_VERSION,
    theme: theme.value,
    locale: locale.value,
    retentionDays: historyRetentionDays.value === null ? 'forever' : String(historyRetentionDays.value),
    historyPolicy: currentHistoryPolicy(),
    launchAtStartup: launchAtStartup.value,
    hideDuringSharing: hideDuringSharing.value,
    elevatedPasteEnabled: elevatedPasteEnabled.value,
    capturePaused: capturePaused.value,
    excludedApps: [...excludedApps.value],
    globalShortcut: globalShortcut.value,
    onboardingCompleted: onboardingCompleted.value,
    onboardingPracticePending: onboardingPracticePending.value,
    quickPanelPinned: quickPanelPinned.value,
    singleClickPaste: singleClickPaste.value,
    autoCheckUpdates: autoCheckUpdates.value,
    ocrEnabled: ocrEnabled.value,
  }
}

function hasPendingPortableSettings(): boolean {
  try {
    return localStorage.getItem(PORTABLE_SETTINGS_PENDING_KEY) === 'true'
  } catch {
    return false
  }
}

let portableSettingsWrite = Promise.resolve()
let portableSettingsRevision = 0
function persistUserSettings(settings: StoredSettings) {
  writeStoredValue(SETTINGS_STORAGE_KEY, settings)
  if (nativeRuntime && nativeSettingsReady.value) {
    const revision = ++portableSettingsRevision
    writeStoredValue(PORTABLE_SETTINGS_PENDING_KEY, true)
    portableSettingsWrite = portableSettingsWrite.then(async () => {
      const saved = await savePortableSettings(settings)
      if (saved && revision === portableSettingsRevision) writeStoredValue(PORTABLE_SETTINGS_PENDING_KEY, false)
    })
  }
}

watch(currentUserSettings, persistUserSettings, { immediate: true })

function applyPortableSettings(settings: StoredSettings) {
  theme.value = settings.theme
  locale.value = settings.locale
  historyMaxRecords.value = settings.historyPolicy.maxRecords
  historyMaxImageBytes.value = settings.historyPolicy.maxImageBytes
  historyRetentionDays.value = settings.historyPolicy.retentionDays
  suppressRetentionPolicySync = true
  retentionDays.value = retentionPeriodForPolicy(settings.historyPolicy)
  launchAtStartup.value = settings.launchAtStartup
  hideDuringSharing.value = settings.hideDuringSharing
  elevatedPasteEnabled.value = settings.elevatedPasteEnabled
  capturePaused.value = settings.capturePaused
  excludedApps.value = [...settings.excludedApps]
  globalShortcut.value = settings.globalShortcut
  onboardingCompleted.value = settings.onboardingCompleted
  onboardingPracticePending.value = settings.onboardingPracticePending
  onboardingStep.value = settings.onboardingCompleted ? -1 : 0
  quickPanelPinned.value = settings.quickPanelPinned
  singleClickPaste.value = settings.singleClickPaste
  autoCheckUpdates.value = settings.autoCheckUpdates
  ocrEnabled.value = settings.ocrEnabled
}

watch(locale, (value) => {
  document.documentElement.lang = value
}, { immediate: true })

watch(ocrEnabled, (enabled, previous) => {
  invalidateStoredOcrPump()
  ocrCoordinator.invalidate()
  syncNativeBooleanSetting('ocrEnabled', enabled, previous, async (value) => {
    const applied = await setNativeClipboardOcrEnabled(value)
    if (applied && value) resumePendingOcr([
      ...items.value,
      ...pendingNativeUpserts.values(),
    ])
    return applied
  }, (value) => {
    ocrEnabled.value = value
    if (value) resumePendingOcr([
      ...items.value,
      ...pendingNativeUpserts.values(),
    ])
  })
})

watch([currentView, librarySection, locale], () => {
  closeClipContextMenu()
  const sectionTitle = currentView.value === 'quick'
    ? t('quickPanel')
    : librarySection.value === 'settings'
      ? t('settings')
      : t('manageClipboard')
  document.title = `${t('productName')} · ${sectionTitle}`
  if (nativeRuntime && nativeSettingsReady.value) {
    if (currentView.value === 'library' && librarySection.value === 'settings') void refreshStorageState()
    else queueNativeHistoryRefresh()
  }
}, { immediate: true })

watch(visibleItems, (value) => {
  if (!value.some((clip) => clip.id === selectedId.value)) {
    selectedId.value = value[0]?.id ?? ''
  }
})

watch(sourceSuggestions, (value) => {
  sourceSuggestionIndex.value = Math.min(sourceSuggestionIndex.value, Math.max(0, value.length - 1))
})

watch(
  () => (currentView.value === 'library' && librarySection.value !== 'settings'
    ? libraryItems.value
    : null),
  (value) => {
    if (!value) return
    if (!value.some((clip) => clip.id === managerSelectedId.value)) {
      managerSelectedId.value = value[0]?.id ?? ''
    }
  },
)

function resetManagerSearchScrollAndSelection() {
  closeClipContextMenu()
  managerSelectedId.value = libraryItems.value[0]?.id ?? ''
  nextTick(() => {
    const list = document.querySelector<HTMLElement>('.manager-list')
    if (list) list.scrollTop = 0
    if (libraryContent.value) libraryContent.value.scrollTop = 0
  })
}

function resetQuickSearchScrollAndSelection() {
  if (quickSearchIntent.value.sourceFragment !== undefined) sourceSuggestionIndex.value = 0
  closeClipContextMenu()
  savedQuickListScrollTop = 0
  selectedId.value = visibleItems.value[0]?.id ?? ''
  previewId.value = null
  nextTick(() => {
    const list = document.querySelector<HTMLElement>('.clip-list')
    if (list) list.scrollTop = 0
  })
}

watch(managerQuery, () => {
  if (managerSearchComposing.value) return
  committedManagerHighlightText.value = managerQuery.value
  resetManagerSearchScrollAndSelection()
  if (nativeRuntime
    && currentView.value === 'library'
    && librarySection.value !== 'settings') {
    if (!managerQuery.value) queueNativeHistoryRefresh()
    else scheduleNativeHistorySearchRefresh()
  }
})

watch([managerKinds, managerCollectionFilter], () => {
  closeClipContextMenu()
  managerSelectedId.value = ''
  if (nativeRuntime && currentView.value === 'library' && librarySection.value !== 'settings') {
    queueNativeHistoryRefresh()
  }
}, { deep: true })

watch(
  [managerFilterQuery, managerKinds, managerCollectionFilter, librarySection],
  () => {
    managerSelection.value = emptyManagerSelection()
    managerRangeAnchorId.value = undefined
    managerBatchError.value = ''
    historyOperationLane.invalidate()
  },
  { deep: true, flush: 'sync' },
)

watch(currentView, (view) => {
  historyOperationLane.invalidate()
  if (view === 'library') return
  managerSelection.value = emptyManagerSelection()
  managerRangeAnchorId.value = undefined
  managerBatchError.value = ''
})

watch(query, () => {
  if (quickSearchComposing.value) return
  resetQuickSearchScrollAndSelection()
  if (nativeRuntime && currentView.value === 'quick') {
    if (!query.value) queueNativeHistoryRefresh()
    else scheduleNativeHistorySearchRefresh()
  }
})

watch([activeFilter, quickSourceFilter], () => {
  resetQuickSearchScrollAndSelection()
  if (nativeRuntime && currentView.value === 'quick') queueNativeHistoryRefresh()
})

function t(key: MessageKey, replacements?: Record<string, string | number>): string {
  return translate(locale.value, key, replacements)
}

function kindIcon(kind: ClipKind) {
  return {
    text: AlignLeft,
    code: Code2,
    link: Link2,
    image: ImageIcon,
    file: LayoutList,
  }[kind]
}

function sourceInitial(source: string): string {
  return Array.from(source.trim())[0]?.toLocaleUpperCase() ?? '?'
}

function showToast(message: string, urgent = false) {
  shortcutRecordingToastActive = false
  toastMessage.value = message
  toastUrgent.value = urgent
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastMessage.value = ''
    toastUrgent.value = false
    shortcutRecordingToastActive = false
  }, 2600)
}

async function applyNativeHistoryPage(
  page: HistoryPage,
  append: boolean,
  generation: number,
  queryKey: string,
  resolvedUpsertIds: string[],
): Promise<boolean> {
  for (const id of resolvedUpsertIds) pendingNativeUpserts.delete(id)
  const confirmed = append ? [...items.value] : [...page.items]
  if (append) {
    const seen = new Set(confirmed.map((item) => item.id))
    for (const item of page.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      confirmed.push(item)
    }
  }
  const nextItems = pruneExpiredClips(confirmed, retentionDays.value)
  const pending = append ? [] : pendingNativeCaptures.splice(0)
  for (const payload of pending) {
    const clip = createClipboardItem(payload, `captured-${Date.now()}-${capturedSequence++}`)
    pendingNativeUpserts.set(clip.id, clip)
  }

  if (appUnmounted || !isCurrentNativeHistoryGeneration(generation)) return false
  historyPersistence.reset(confirmed, currentHistoryPolicy())
  suppressedNativeHistoryItems = nextItems
  items.value = nextItems
  commitNativeHistoryPageState(page, queryKey)
  applyNativeGlobalCounts(page, queryKey, append)
  historyState.value = 'ready'
  if (currentView.value === 'quick') {
    if (!append || !items.value.some((clip) => clip.id === selectedId.value)) {
      selectedId.value = items.value[0]?.id ?? ''
    }
  } else if (!libraryItems.value.some((clip) => clip.id === managerSelectedId.value)
    || (!append && !document.activeElement?.closest('[data-manager-clip-id]'))) {
    managerSelectedId.value = items.value[0]?.id ?? ''
  }

  const persistenceTarget = nativePersistenceTarget(nextItems)
  const hasLocalDelta = nextItems.length !== confirmed.length || pendingNativeUpserts.size > 0
  if (hasLocalDelta) {
    historyPersistence.schedule(confirmed, persistenceTarget, currentHistoryPolicy())
    const saved = await historyPersistence.flush()
    if (!saved) return false
    if (appUnmounted || !isCurrentNativeHistoryGeneration(generation)) return false
    if (pending.length > 0) queueNativeHistoryRefresh(true)
  }
  nextTick(() => {
    if (suppressedNativeHistoryItems === nextItems) suppressedNativeHistoryItems = null
  })
  resumePendingOcr(persistenceTarget)
  return true
}

async function acquireStorageOperationLease(
  operation: Exclude<StorageOperation, null | 'refresh'>,
  allowReadOnly = false,
): Promise<HistoryExclusiveLease | null> {
  if (busyStorageOperation.value !== null || !nativeRuntime || historyState.value !== 'ready') return null
  if (!allowReadOnly && historyHealth.value?.status === 'readOnlyError') {
    storageStatusMessage.value = t('storageOperationReadOnly')
    return null
  }

  busyStorageOperation.value = operation
  storageStatusMessage.value = ''
  invalidateNativeHistoryQuery()
  try {
    return await historyPersistence.acquireExclusiveLease()
  } catch {
    busyStorageOperation.value = null
    storageStatusMessage.value = t('storageOperationPendingWrites')
    if (nativeRefreshAfterExclusive) queueNativeHistoryRefresh(nativeRefreshAfterExclusiveForced)
    return null
  }
}

async function releaseStorageOperationLease(lease: HistoryExclusiveLease): Promise<void> {
  lease.release()
  const captures = deferredStorageCaptures.splice(0)
  try {
    if (historyState.value === 'error') {
      for (const payload of captures) {
        pendingNativeCaptures.push(payload)
        if (pendingNativeCaptures.length > MAX_PENDING_NATIVE_CAPTURES) pendingNativeCaptures.shift()
      }
    } else if (!appUnmounted && captures.length > 0) {
      const replayed = await mergeNativeCaptures(captures)
      if (!replayed) {
        storageStatusMessage.value = t('storageDeferredCapturesPending')
      }
    }
  } catch {
    for (const payload of captures) {
      pendingNativeCaptures.push(payload)
      if (pendingNativeCaptures.length > MAX_PENDING_NATIVE_CAPTURES) pendingNativeCaptures.shift()
    }
    storageStatusMessage.value = t('storageDeferredCapturesRetry')
  } finally {
    const shouldRefresh = nativeRefreshAfterExclusive
    const forceRefresh = nativeRefreshAfterExclusiveForced
    nativeRefreshAfterExclusive = false
    nativeRefreshAfterExclusiveForced = false
    busyStorageOperation.value = null
    if (shouldRefresh && !appUnmounted) queueNativeHistoryRefresh(forceRefresh)
  }
}

async function reloadHistoryAfterRestore(): Promise<boolean> {
  clearClipThumbnailCache()
  const query = normalizeHistoryQuery({
    text: '',
    kinds: [],
    sourceApps: [],
    collection: { mode: 'any' },
    limit: NATIVE_HISTORY_PAGE_SIZE,
  })
  const generation = invalidateNativeHistoryQuery()
  nativeHistoryNextCursor.value = undefined
  const page = await queryHistoryWithRetry(query, generation)
  if (!page || appUnmounted || !isCurrentNativeHistoryGeneration(generation)) return false
  const resolvedUpsertIds = [...pendingNativeUpserts.keys()]
  return applyNativeHistoryPage(
    page,
    false,
    generation,
    historyQueryKey(query),
    resolvedUpsertIds,
  )
}

async function adoptRestoredHistoryPolicy(policy: CapacityPolicy): Promise<void> {
  suppressRetentionPolicySync = true
  historyMaxRecords.value = UNLIMITED_HISTORY_RECORDS
  historyMaxImageBytes.value = policy.maxImageBytes
  historyRetentionDays.value = policy.retentionDays
  retentionDays.value = retentionPeriodForPolicy(policy)
  await nextTick()
  suppressRetentionPolicySync = false
}

function loadMoreNativeHistory() {
  if (!nativeRuntime) return
  void runNativeHistoryQuery(true)
}

async function retryHistoryLoad() {
  if (!nativeRuntime || historyState.value === 'loading') return
  const retryView = currentView.value
  historyState.value = 'loading'
  const loaded = await runNativeHistoryQuery(false)
  if (appUnmounted) return
  if (!loaded) {
    historyState.value = 'error'
    nextTick(() => document.querySelector<HTMLElement>('[data-testid="history-retry"]')?.focus())
    return
  }
  if (retryView === currentView.value) nextTick(focusCurrentSurfaceFallback)
}

async function flushHistoryWithRetry(): Promise<boolean> {
  for (let attempt = 0; attempt < HISTORY_RETRY_ATTEMPTS; attempt += 1) {
    let timeout: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), HISTORY_QUIT_FLUSH_TIMEOUT_MS)
    })
    const saved = await Promise.race([historyPersistence.flush(), timedOut])
    if (timeout) clearTimeout(timeout)
    if (saved) return true
    if (attempt < HISTORY_RETRY_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, HISTORY_RETRY_DELAY_MS))
    }
  }
  return false
}

function pinClip(id: string, focusSurface?: ClipFocusSurface) {
  const surfaceItems = focusSurface === 'manager' ? libraryItems.value : visibleItems.value
  const changedIndex = surfaceItems.findIndex((clip) => clip.id === id)
  const nextFocusId = changedIndex < 0
    ? null
    : surfaceItems[changedIndex + 1]?.id ?? surfaceItems[changedIndex - 1]?.id ?? null

  const targetClip = items.value.find((clip) => clip.id === id)
  items.value = togglePinned(items.value, id)
  if (nativeRuntime && targetClip && nativeGlobalCounts.value) {
    nativeGlobalCounts.value = {
      ...nativeGlobalCounts.value,
      pinned: targetClip.pinned
        ? Math.max(0, nativeGlobalCounts.value.pinned - 1)
        : Math.min(nativeGlobalCounts.value.all, nativeGlobalCounts.value.pinned + 1),
    }
  }
  if (nativeRuntime && currentNativeQueryDescriptor()?.query.pinned !== undefined) {
    queueNativeHistoryRefresh(true)
  }
  const remainsVisible = focusSurface === 'manager'
    ? libraryItems.value.some((clip) => clip.id === id)
    : visibleItems.value.some((clip) => clip.id === id)
  if (!focusSurface || remainsVisible) return

  if (focusSurface === 'quick') {
    if (previewId.value === id) previewId.value = null
    selectedId.value = nextFocusId ?? ''
  } else {
    managerSelectedId.value = nextFocusId ?? ''
  }
  nextTick(() => {
    if (focusSurface === 'quick') {
      const nextResult = nextFocusId
        ? document.querySelector<HTMLElement>(`[data-clip-id="${nextFocusId}"] .clip-primary`)
        : null
      ;(nextResult ?? searchInput.value)?.focus()
      return
    }
    const nextPinAction = nextFocusId
      ? document.querySelector<HTMLElement>(`[data-testid="manager-pin-${nextFocusId}"]`)
      : null
    ;(nextPinAction ?? managerSearchInput.value)?.focus()
  })
}

function deleteClip(id: string, focusSurface?: ClipFocusSurface) {
  if (nativeQueryPending.value) {
    showToast(t('searchPendingAction'))
    return
  }
  const clip = items.value.find((item) => item.id === id)
  if (clip?.permanent === true) {
    if (managerOperationBusy.value || permanentSnippetDeleteTarget.value) return
    const surface: ClipFocusSurface = focusSurface ?? (currentView.value === 'quick' ? 'quick' : 'manager')
    permanentSnippetDeleteRestoreFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    permanentSnippetDeleteTarget.value = { id: clip.id, title: clip.title, surface }
    permanentSnippetDeleteError.value = ''
    nextTick(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="manager-cancel-delete-permanent"]')?.focus()
    })
    return
  }
  deleteClipImmediately(id, focusSurface)
}

function deleteClipImmediately(id: string, focusSurface?: ClipFocusSurface) {
  const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const focusedRow = focusSurface === 'quick'
    ? activeElement?.closest<HTMLElement>('.clip-row')
    : focusSurface === 'manager'
      ? activeElement?.closest<HTMLElement>('.manager-row')
      : null
  const focusedRowId = focusSurface === 'quick'
    ? focusedRow?.dataset.clipId
    : focusedRow?.dataset.managerClipId
  const managerAction = focusSurface === 'manager'
    ? activeElement?.dataset.testid?.match(/^manager-(copy|pin|delete)-/)?.[1] ?? 'row'
    : null
  const surfaceItems = focusSurface === 'manager' ? libraryItems.value : visibleItems.value
  const removedIndex = surfaceItems.findIndex((clip) => clip.id === id)
  const nextFocusId = removedIndex < 0
    ? null
    : surfaceItems[removedIndex + 1]?.id ?? surfaceItems[removedIndex - 1]?.id ?? null

  const result = removeClip(items.value, id)
  if (!result.undo) return
  items.value = result.items
  if (focusSurface === 'manager') {
    clearManagerSelection()
    managerBulkToolbarKey.value += 1
  }
  if (nativeRuntime) {
    nativeHistoryTotalCount.value = Math.max(0, nativeHistoryTotalCount.value - 1)
    if (nativeGlobalCounts.value) {
      const removed = result.undo.clip
      nativeGlobalCounts.value = {
        all: Math.max(0, nativeGlobalCounts.value.all - 1),
        pinned: removed.pinned
          ? Math.max(0, nativeGlobalCounts.value.pinned - 1)
          : nativeGlobalCounts.value.pinned,
        image: removed.kind === 'image'
          ? Math.max(0, nativeGlobalCounts.value.image - 1)
          : nativeGlobalCounts.value.image,
      }
    }
  }
  lastRemoved.value = result.undo
  if (previewId.value === id) previewId.value = null
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = setTimeout(() => {
    const undoHadFocus = document.activeElement === undoButton.value
    lastRemoved.value = null
    undoTimer = undefined
    if (undoHadFocus) nextTick(focusCurrentSurfaceFallback)
  }, DELETE_UNDO_TIMEOUT_MS)

  if (focusSurface === 'quick' && (selectedId.value === id || focusedRowId === id)) {
    selectedId.value = nextFocusId ?? ''
  }
  if (focusSurface === 'manager' && (managerSelectedId.value === id || focusedRowId === id)) {
    managerSelectedId.value = nextFocusId ?? ''
  }
  if (focusedRowId !== id) return
  nextTick(() => {
    if (focusSurface === 'quick') {
      const nextResult = nextFocusId
        ? document.querySelector<HTMLElement>(`[data-clip-id="${nextFocusId}"] .clip-primary`)
        : null
      ;(nextResult ?? searchInput.value)?.focus()
      return
    }
    const managerSelector = managerAction === 'row'
      ? `[data-manager-clip-id="${nextFocusId}"]`
      : `[data-testid="manager-${managerAction}-${nextFocusId}"]`
    const nextManagerAction = nextFocusId
      ? document.querySelector<HTMLElement>(managerSelector)
      : null
    ;(nextManagerAction ?? managerSearchInput.value)?.focus()
  })
}

function restoreFocus(element: HTMLElement | null) {
  nextTick(() => element?.focus())
}

function focusCurrentSurfaceFallback() {
  if (currentView.value === 'quick') {
    searchInput.value?.focus()
  } else if (librarySection.value === 'settings') {
    libraryBackButton.value?.focus()
  } else {
    ;(managerSearchInput.value ?? libraryBackButton.value)?.focus()
  }
}

function closeClipContextMenu(restoreSourceFocus = false) {
  const menu = clipContextMenu.value
  if (!menu) return
  clipContextMenu.value = null
  if (!restoreSourceFocus) return
  nextTick(() => {
    if (menu.restoreFocus?.isConnected) {
      menu.restoreFocus.focus({ preventScroll: true })
    } else {
      focusCurrentSurfaceFallback()
    }
  })
}

function openClipContextMenu(
  clipId: string,
  surface: ClipContextSurface,
  x: number,
  y: number,
  restoreFocus: HTMLElement | null,
) {
  if (modalOverlayOpen.value || onboardingStep.value >= 0) return
  if (!items.value.some((clip) => clip.id === clipId)) return
  quickPanel.value?.clearHoverPreview()
  void showHoverPreview(null)
  if (surface === 'manager') managerSelectedId.value = clipId
  else selectedId.value = clipId
  clipContextMenu.value = {
    clipId, surface, x, y, restoreFocus,
    searchHadFocus: surface === 'quick' && document.activeElement === searchInput.value,
  }
}

function contextMenuTarget(target: Element) {
  const managerRow = target.closest<HTMLElement>('[data-manager-clip-id]')
  if (managerRow?.dataset.managerClipId) {
    return { clipId: managerRow.dataset.managerClipId, surface: 'manager' as const, host: managerRow }
  }
  const preview = target.closest<HTMLElement>('[data-preview-clip-id]')
  if (preview?.dataset.previewClipId) {
    return { clipId: preview.dataset.previewClipId, surface: 'preview' as const, host: preview }
  }
  const quickRow = target.closest<HTMLElement>('[data-clip-id]')
  if (quickRow?.dataset.clipId) {
    return { clipId: quickRow.dataset.clipId, surface: 'quick' as const, host: quickRow }
  }
  return null
}

function contextRestoreTarget(target: Element, surface: ClipContextSurface, host: HTMLElement) {
  const focusedControl = target.closest<HTMLElement>('button, a, [tabindex]')
  if (focusedControl) return focusedControl
  if (surface === 'quick') return host.querySelector<HTMLElement>('.clip-primary')
  if (surface === 'preview') return previewPasteButton.value?.primaryButton() ?? null
  return host
}

function isEditableContextTarget(target: Element): boolean {
  const input = target.closest<HTMLInputElement>('input')
  if (input) return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(input.type)
  return Boolean(target.closest('textarea, [contenteditable]:not([contenteditable="false"])'))
}

function preservesNativeManagerSelectionKeys(target: EventTarget | null): boolean {
  return target instanceof Element
    && (isEditableContextTarget(target) || Boolean(target.closest('select')))
}

function handleContextMenu(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  if (isEditableContextTarget(target)) {
    closeClipContextMenu()
    return
  }

  event.preventDefault()
  const contextTarget = contextMenuTarget(target)
  if (!contextTarget || modalOverlayOpen.value || onboardingStep.value >= 0) {
    closeClipContextMenu()
    return
  }
  const bounds = contextTarget.host.getBoundingClientRect()
  const x = event.clientX || bounds.left + 18
  const y = event.clientY || bounds.bottom - 4
  openClipContextMenu(
    contextTarget.clipId,
    contextTarget.surface,
    x,
    y,
    contextRestoreTarget(target, contextTarget.surface, contextTarget.host),
  )
}

function handleContextMenuPointerDown(event: PointerEvent) {
  if (!clipContextMenu.value) return
  const target = event.target instanceof Element ? event.target : null
  if (!target?.closest('[data-testid="clip-context-menu"]')) closeClipContextMenu()
}

function handleContextMenuScroll(event: Event) {
  const target = event.target
  if (target instanceof Element && target.closest('[data-testid="clip-context-menu"]')) return
  closeClipContextMenu()
}

function openKeyboardContextMenu(target: Element): boolean {
  const contextTarget = contextMenuTarget(target)
  if (!contextTarget) return false
  const bounds = contextTarget.host.getBoundingClientRect()
  openClipContextMenu(
    contextTarget.clipId,
    contextTarget.surface,
    bounds.left + Math.min(28, bounds.width / 2),
    bounds.bottom - 4,
    contextRestoreTarget(target, contextTarget.surface, contextTarget.host),
  )
  return true
}

function runContextPreview() {
  const clip = contextMenuClip.value
  if (!clip) return
  closeClipContextMenu()
  openPreview(clip.id)
}

async function runClipSystemAction(
  clip: ClipboardItem,
  actionId: 'open-link' | 'open-file' | 'reveal-file' | 'save-image',
  actionSurface: ClipContextSurface,
) {
  const generation = ++systemActionGeneration
  const sessionGeneration = quickSessionGeneration
  const actionView = currentView.value
  const isCurrentAction = () => !appUnmounted
    && generation === systemActionGeneration
    && sessionGeneration === quickSessionGeneration
    && actionView === currentView.value
    && items.value.some((item) => item.id === clip.id)
  const actionClip = await resolveClipPayload(clip)
  if (!actionClip || !isCurrentAction()) {
    if (!actionClip && isCurrentAction()) showToast(t('historyUnavailable'), true)
    return
  }
  const validationSurface = actionSurface === 'preview' ? 'quick' : actionSurface
  const resolvedAction = getClipActions(actionClip, validationSurface)
    .find((candidate) => candidate.id === actionId)
  let succeeded = false
  let succeededFileActions = 0
  let attemptedFileActions = 0
  if (!resolvedAction || resolvedAction.disabled) {
    succeeded = false
  } else if (actionId === 'open-link') {
    succeeded = await openExternalLink(actionClip.content)
  } else if (actionId === 'open-file' || actionId === 'reveal-file') {
    const availableFiles = actionClip.files?.filter((file) => file.exists) ?? []
    attemptedFileActions = availableFiles.length
    for (const file of availableFiles) {
      const completed = actionId === 'open-file'
        ? await openFilePath(file.path)
        : await revealFilePath(file.path)
      if (completed) succeededFileActions += 1
      if (!isCurrentAction()) return
    }
    succeeded = attemptedFileActions > 0 && succeededFileActions === attemptedFileActions
  } else if (actionId === 'save-image' && actionClip.imageUrl) {
    const result = await saveClipboardImage(actionClip.imageUrl)
    if (!isCurrentAction()) return
    if (result === 'cancelled') return
    succeeded = result === 'saved'
  }

  if (!isCurrentAction()) return
  if (succeededFileActions > 0 && succeededFileActions < attemptedFileActions) {
    showToast(t('systemActionPartiallyCompleted', {
      succeeded: succeededFileActions,
      total: attemptedFileActions,
    }), true)
  } else if (!succeeded) {
    showToast(t('systemActionFailed'), true)
  } else if (actionId === 'reveal-file') {
    showToast(t('revealedInExplorer'))
  } else if (actionId === 'save-image') {
    showToast(t('imageSaved'))
  } else {
    showToast(t('openedWithSystem'))
  }
}

function runPreviewSystemAction(actionId: 'open-link' | 'reveal-file' | 'save-image') {
  const clip = previewClip.value
  if (clip) void runClipSystemAction(clip, actionId, 'preview')
}

async function runContextAction(action: ClipAction) {
  const clip = contextMenuClip.value
  if (!clip || action.disabled) return
  const menu = clipContextMenu.value
  const actionSurface = menu?.surface ?? 'quick'
  const focusSurface = actionSurface === 'manager' ? 'manager' : 'quick'
  if (action.id === 'delete') {
    closeClipContextMenu()
    await nextTick()
    const focus = menu?.searchHadFocus ? searchInput.value : menu?.restoreFocus
    if (focus?.isConnected) focus.focus({ preventScroll: true })
    else focusCurrentSurfaceFallback()
    deleteClip(clip.id, focusSurface)
    return
  }
  closeClipContextMenu(true)
  if (action.pasteMode) {
    await pasteClip(clip, action.pasteMode)
    return
  }
  if (action.id === 'copy') {
    await copyClip(clip)
    return
  }
  if (action.id === 'pin' || action.id === 'unpin') {
    pinClip(clip.id, focusSurface)
    return
  }
  if (action.id === 'exclude-source') {
    if (addExcludedSourceApp(clip.sourceApp)) showToast(t('sourceAppExcluded', { app: clip.sourceApp }))
    return
  }
  if (action.id === 'open-link'
    || action.id === 'open-file'
    || action.id === 'reveal-file'
    || action.id === 'save-image') {
    await runClipSystemAction(clip, action.id, actionSurface)
  }
}

function openSensitiveApps(trigger?: HTMLButtonElement) {
  if (trigger) sensitiveAppsTrigger.value = trigger
  cancelShortcutRecording()
  sensitiveAppComposing.value = false
  sensitiveAppsOpen.value = true
  nextTick(() => sensitiveAppInput.value?.focus())
}

function closeSensitiveApps() {
  sensitiveAppsOpen.value = false
  sensitiveAppDraft.value = ''
  sensitiveAppComposing.value = false
  restoreFocus(sensitiveAppsTrigger.value)
}

function requestClearHistory() {
  if (nativeRuntime ? historyState.value !== 'ready' || managerOperationBusy.value : ordinaryHistoryCount.value <= 0) return
  clearHistoryError.value = ''
  clearHistoryOpen.value = true
  nextTick(() => document.querySelector<HTMLElement>('[data-testid="cancel-clear-history"]')?.focus())
}

function closeClearHistory() {
  if (managerOperationBusy.value) return
  clearHistoryOpen.value = false
  restoreFocus(clearHistoryTrigger.value)
}

function isFiniteRetentionPeriod(value: string): value is FiniteRetentionPeriod {
  return value === '7' || value === '30' || value === '90'
}

function retentionPeriodLabel(value: FiniteRetentionPeriod): string {
  return t('daysOption', { count: value })
}

function applyRetentionPeriod(value: FiniteRetentionPeriod) {
  const controlChanged = retentionDays.value !== value
  historyRetentionDays.value = Number(value)
  retentionDays.value = value
  if (!controlChanged && nativeRuntime && historyState.value === 'ready') {
    historyPersistence.schedule(items.value, nativePersistenceTarget(items.value), currentHistoryPolicy())
  }
}

async function commitRetentionPeriod(value: FiniteRetentionPeriod): Promise<boolean> {
  if (!nativeRuntime) {
    applyRetentionPeriod(value)
    items.value = pruneExpiredClips(items.value, value)
    return true
  }

  const nextPolicy: CapacityPolicy = {
    ...currentHistoryPolicy(),
    maxRecords: UNLIMITED_HISTORY_RECORDS,
    retentionDays: Number(value),
  }
  const result = await runSerializedManagerOperation(
    () => applyNativeHistoryMutation({ upserts: [], deleteIds: [], policy: nextPolicy }),
    Math.max(0, libraryItems.value.findIndex((clip) => clip.id === managerSelectedId.value)),
    { policy: nextPolicy, retention: value },
  )
  if (result.status === 'failed') return false

  const alreadyRefreshedAllCount = result.status === 'committed' && lastSerializedOperationUpdatedGlobalCounts
  applyRetentionPeriod(value)
  handleCapacityPruned(result.value.prunedIds, !alreadyRefreshedAllCount)
  items.value = pruneExpiredClips(items.value, value)
  void refreshStorageState()
  return true
}

async function requestRetentionChange(event: Event) {
  const select = event.target as HTMLSelectElement
  retentionSelect.value = select
  if (historyState.value !== 'ready' || retentionChangeInFlight.value) {
    select.value = retentionSelectValue.value
    return
  }
  const value = select.value
  if (!isFiniteRetentionPeriod(value)) {
    select.value = retentionSelectValue.value
    return
  }
  const numericValue = Number(value)
  if (numericValue === historyRetentionDays.value) return

  const isShortening = historyRetentionDays.value === null || numericValue < historyRetentionDays.value
  const nextItems = pruneExpiredClips(items.value, value)
  const loadedRemovedCount = items.value.length - nextItems.length
  let requireConfirmation = loadedRemovedCount > 0
  let confirmedRemovedCount: number | null = loadedRemovedCount

  if (nativeRuntime) {
    const stats = storageStats.value
    const ordinaryCount = stats
      ? Math.max(0, stats.recordCount - Math.max(stats.pinnedCount, stats.permanentCount))
      : null
    const cutoff = Date.now() - numericValue * 86_400_000
    const oldestTimestamp = stats?.oldestCopiedAt ? new Date(stats.oldestCopiedAt).getTime() : Number.NaN
    const mayHaveExpiredInDatabase = isShortening
      && (stats === null
        || (ordinaryCount !== null
          && ordinaryCount > 0
          && (!Number.isFinite(oldestTimestamp) || oldestTimestamp < cutoff)))
    const databaseHasUnloadedRecords = stats === null || stats.recordCount > items.value.length

    requireConfirmation = loadedRemovedCount > 0 || mayHaveExpiredInDatabase
    if (requireConfirmation) {
      confirmedRemovedCount = loadedRemovedCount > 0 && !databaseHasUnloadedRecords
        ? loadedRemovedCount
        : null
    }
  }

  if (!requireConfirmation) {
    retentionChangeInFlight.value = true
    const committed = await commitRetentionPeriod(value)
    retentionChangeInFlight.value = false
    if (committed) {
      showToast(t('retentionUpdated', { period: retentionPeriodLabel(value) }))
    } else {
      select.value = retentionSelectValue.value
      showToast(t('retentionChangeFailed'), true)
      restoreFocus(select)
    }
    return
  }

  retentionChangeError.value = ''
  pendingRetentionChange.value = { value, removedCount: confirmedRemovedCount }
  nextTick(() => document.querySelector<HTMLElement>('[data-testid="cancel-retention-change"]')?.focus())
}

function closeRetentionChange() {
  if (retentionChangeInFlight.value) return
  pendingRetentionChange.value = null
  retentionChangeError.value = ''
  if (retentionSelect.value) retentionSelect.value.value = retentionSelectValue.value
  restoreFocus(retentionSelect.value)
}

async function confirmRetentionChange() {
  const pending = pendingRetentionChange.value
  if (!pending || retentionChangeInFlight.value) return
  retentionChangeInFlight.value = true
  retentionChangeError.value = ''
  const committed = await commitRetentionPeriod(pending.value)
  retentionChangeInFlight.value = false
  if (!committed) {
    retentionChangeError.value = t('retentionChangeFailed')
    if (retentionSelect.value) retentionSelect.value.value = retentionSelectValue.value
    nextTick(() => document.querySelector<HTMLElement>('[data-testid="confirm-retention-change"]')?.focus())
    return
  }

  pendingRetentionChange.value = null
  retentionChangeError.value = ''
  if (!items.value.some((clip) => clip.id === selectedId.value)) {
    selectedId.value = items.value[0]?.id ?? ''
  }
  showToast(t('retentionUpdated', { period: retentionPeriodLabel(pending.value) }))
  restoreFocus(retentionSelect.value)
}

function trapModalFocus(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  const dialog = event.currentTarget as HTMLElement | null
  if (!dialog) return
  const focusable = [...dialog.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => !element.hasAttribute('hidden'))
  if (focusable.length === 0) return

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

async function confirmClearHistory() {
  if (!clearHistoryOpen.value || managerOperationBusy.value) return
  clearHistoryError.value = ''
  let removedCount: number
  if (nativeRuntime) {
    const result = await runSerializedManagerOperation(clearNativeOrdinaryHistory)
    if (result.status === 'failed') {
      clearHistoryError.value = t('clearOrdinaryHistoryFailed')
      return
    }
    removedCount = result.value
    clearClipThumbnailCache()
    clearManagerSelection()
    managerBulkToolbarKey.value += 1
    void refreshStorageState()
  } else {
    const previousItems = items.value
    const result = clearUnpinnedHistory(previousItems)
    const keptIds = new Set(result.items.map((clip) => clip.id))
    items.value = result.items
    removedCount = result.removedCount
    for (const clip of previousItems) {
      if (!keptIds.has(clip.id)) evictClipThumbnailById(clip.id)
    }
  }
  clearHistoryOpen.value = false
  lastRemoved.value = null
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = undefined
  previewId.value = null
  selectedId.value = items.value[0]?.id ?? ''
  showToast(t('ordinaryHistoryCleared', { count: removedCount }))
  nextTick(() => managerSearchInput.value?.focus())
}

function undoDelete() {
  const restoredClip = lastRemoved.value?.clip ?? null
  const restoredId = restoredClip?.id ?? null
  items.value = restoreClip(items.value, lastRemoved.value)
  if (nativeRuntime && restoredClip) {
    nativeHistoryTotalCount.value += 1
    if (nativeGlobalCounts.value) {
      const nextAll = nativeGlobalCounts.value.all + 1
      nativeGlobalCounts.value = {
        all: nextAll,
        pinned: restoredClip.pinned
          ? Math.min(nextAll, nativeGlobalCounts.value.pinned + 1)
          : nativeGlobalCounts.value.pinned,
        image: restoredClip.kind === 'image'
          ? Math.min(nextAll, nativeGlobalCounts.value.image + 1)
          : nativeGlobalCounts.value.image,
      }
    }
  }
  if (restoredId) selectedId.value = restoredId
  lastRemoved.value = null
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = undefined
  nextTick(() => {
    if (!restoredId) return
    if (currentView.value === 'quick') {
      const restoredResult = document.querySelector<HTMLElement>(`[data-clip-id="${restoredId}"] .clip-primary`)
      ;(restoredResult ?? searchInput.value)?.focus()
    } else {
      const restoredAction = document.querySelector<HTMLElement>(`[data-manager-clip-id="${restoredId}"] .manager-actions button`)
      if (restoredAction) restoredAction.focus()
      else focusCurrentSurfaceFallback()
    }
  })
}

function setFilter(filter: ClipKindFilter, focusSearch = true) {
  activeFilter.value = filter
  previewId.value = null
  if (focusSearch) nextTick(() => searchInput.value?.focus())
}

function handleFilterKeydown(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const lastIndex = filters.value.length - 1
  const nextIndex = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? lastIndex
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + filters.value.length) % filters.value.length
  const filter = filters.value[nextIndex]
  if (!filter) return
  setFilter(filter.id, false)
  nextTick(() => {
    document.querySelector<HTMLElement>(`[data-testid="filter-${filter.id}"]`)?.focus()
  })
}

function clearSearchAndFocus(resetFilter = false) {
  query.value = ''
  quickSourceFilter.value = ''
  if (resetFilter) activeFilter.value = 'all'
  nextTick(() => searchInput.value?.focus())
}

function clearQuickSourceFilter() {
  quickSourceFilter.value = ''
  nextTick(() => searchInput.value?.focus())
}

function clearQuickSourceFragment() {
  if (quickSearchIntent.value.sourceFragment === undefined) return
  query.value = quickSearchIntent.value.text
  sourceSuggestionIndex.value = 0
  nextTick(() => searchInput.value?.focus())
}

function selectSourceSuggestion(sourceApp: string) {
  if (!sourceSuggestions.value.includes(sourceApp)) return
  const remainingText = quickSearchIntent.value.text
  quickSourceFilter.value = sourceApp
  query.value = remainingText
  sourceSuggestionIndex.value = 0
  nextTick(() => searchInput.value?.focus())
}

function clearManagerSearch() {
  managerQuery.value = ''
  nextTick(() => managerSearchInput.value?.focus())
}

function startSearchComposition(surface: ClipFocusSurface) {
  cancelNativeHistorySearchRefresh()
  isComposing.value = true
  if (surface === 'quick') {
    quickQueryBeforeComposition.value = query.value
    quickSearchComposing.value = true
  } else {
    managerSearchComposing.value = true
  }
}

function finishSearchComposition(surface: ClipFocusSurface, triggerRefresh = true) {
  const wasComposing = surface === 'quick' ? quickSearchComposing.value : managerSearchComposing.value
  isComposing.value = false
  if (surface === 'quick') {
    quickSearchComposing.value = false
    const nextHighlight = quickSearchIntent.value.text
    const changed = query.value !== quickQueryBeforeComposition.value
    quickQueryBeforeComposition.value = ''
    committedQuickHighlightText.value = nextHighlight
    if (wasComposing && triggerRefresh) {
      if (changed) resetQuickSearchScrollAndSelection()
      if (nativeRuntime && currentView.value === 'quick' && (changed || hasPendingNativeHistorySearch())) {
        queueNativeHistoryRefresh()
      }
    }
  } else {
    managerSearchComposing.value = false
    const nextHighlight = managerQuery.value
    const changed = committedManagerHighlightText.value !== nextHighlight
    committedManagerHighlightText.value = nextHighlight
    if (wasComposing && triggerRefresh) {
      if (changed) resetManagerSearchScrollAndSelection()
      if (nativeRuntime
        && currentView.value === 'library'
        && librarySection.value !== 'settings'
        && (changed || hasPendingNativeHistorySearch())) {
        queueNativeHistoryRefresh()
      }
    }
  }
}

function resetQuickSession(focusSearch = true) {
  const wasUnfilteredQuick = currentView.value === 'quick'
    && !query.value
    && !quickSourceFilter.value
    && activeFilter.value === 'all'
  quickSessionGeneration += 1
  pendingSearchActionGeneration += 1
  savedQuickListScrollTop = 0
  closeClipContextMenu()
  quickPanel.value?.dismissSearchHelp()
  query.value = ''
  committedQuickHighlightText.value = ''
  quickSourceFilter.value = ''
  sourceSuggestionIndex.value = 0
  activeFilter.value = 'all'
  previewId.value = null
  lastRemoved.value = null
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = undefined
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = undefined
  toastMessage.value = ''
  toastUrgent.value = false
  shortcutRecordingToastActive = false
  sensitiveAppsOpen.value = false
  sensitiveAppDraft.value = ''
  sensitiveAppComposing.value = false
  clearHistoryOpen.value = false
  pendingRetentionChange.value = null
  collectionEditor.value = null
  collectionNameComposing.value = false
  collectionDeleteTarget.value = null
  permanentSnippetDeleteTarget.value = null
  permanentSnippetDeleteError.value = ''
  permanentSnippetDeleteRestoreFocus = null
  collectionDeleteRestoreFocus = null
  collectionError.value = ''
  snippetSessionGeneration += 1
  snippetDraft.value = null
  snippetError.value = ''
  managerBulkDeleteConfirmOpen.value = false
  clearManagerSelection()
  shortcutRecording.value = false
  isComposing.value = false
  quickSearchComposing.value = false
  managerSearchComposing.value = false
  restoreResultFocusAfterPreview = false
  previewOpenedFromSearch = false
  if (nativeRuntime
    && wasUnfilteredQuick
    && historyState.value === 'ready'
    && items.value.length > NATIVE_HISTORY_PAGE_SIZE) {
    const trimmed = items.value.slice(0, NATIVE_HISTORY_PAGE_SIZE)
    const boundary = trimmed[trimmed.length - 1]
    const collapsedCursor = boundary ? encodeHistoryCursor(boundary.copiedAt, boundary.id) : undefined
    if (!historyPersistence.isDirty()
      && !historyPersistence.isFrozen()
      && pendingNativeUpserts.size === 0
      && !nativeHistoryPageLoading.value
      && collapsedCursor) {
      historyPersistence.reset(trimmed, currentHistoryPolicy())
      suppressedNativeHistoryItems = trimmed
      items.value = trimmed
      nativeHistoryNextCursor.value = collapsedCursor
      nextTick(() => {
        if (suppressedNativeHistoryItems === trimmed) suppressedNativeHistoryItems = null
      })
    } else {
      queueNativeHistoryRefresh(true)
    }
  }
  selectedId.value = onboardingPracticePending.value
    && items.value.some((clip) => clip.id === ONBOARDING_SAMPLE_ID)
    ? ONBOARDING_SAMPLE_ID
    : items.value[0]?.id ?? ''
  nextTick(() => {
    const list = document.querySelector<HTMLElement>('.clip-list')
    if (list) list.scrollTop = 0
    if (focusSearch && currentView.value === 'quick' && onboardingStep.value < 0) {
      searchInput.value?.focus()
    }
  })
}

async function toggleQuickPanelPinned() {
  if (quickPanelPinInFlight.value) return
  const previous = quickPanelPinned.value
  quickPanelPinned.value = !previous
  quickPanelPinInFlight.value = true
  try {
    if (nativeRuntime && !await setQuickPanelPinned(quickPanelPinned.value)) {
      quickPanelPinned.value = previous
      showToast(t('settingApplyFailed'), true)
    }
  } finally {
    quickPanelPinInFlight.value = false
  }
}

async function openPreview(id: string) {
  const fromSearch = document.activeElement === searchInput.value
  const list = document.querySelector<HTMLElement>('.clip-list')
  if (list) savedQuickListScrollTop = list.scrollTop
  showHoverPreview(null)
  selectedId.value = id
  const clip = items.value.find((candidate) => candidate.id === id)
  if (!clip) return
  if (cachedPayload(clip)) {
    previewOpenedFromSearch = fromSearch
    previewId.value = id
    restoreResultFocusAfterPreview = false
    return
  }
  const generation = ++previewLoadGeneration
  const payload = await resolveClipPayload(clip)
  if (!payload
    || appUnmounted
    || generation !== previewLoadGeneration
    || selectedId.value !== id
    || !items.value.some((candidate) => candidate.id === id)) {
    if (!payload && generation === previewLoadGeneration && items.value.some((candidate) => candidate.id === id)) {
      showToast(t('historyUnavailable'), true)
    }
    return
  }
  previewOpenedFromSearch = fromSearch
  previewId.value = id
  restoreResultFocusAfterPreview = false
}

async function showHoverPreview(id: string | null) {
  const generation = ++hoverPreviewLoadGeneration
  if (!id || previewId.value) {
    hoverPreviewClip.value = null
    return
  }

  const clip = items.value.find((candidate) => candidate.id === id)
  if (!clip || !['text', 'code', 'link', 'file', 'image'].includes(clip.kind)) {
    hoverPreviewClip.value = null
    return
  }

  hoverPreviewClip.value = cachedPayload(clip) ?? clip
  const payload = await resolveClipPayload(clip)
  if (!payload
    || appUnmounted
    || generation !== hoverPreviewLoadGeneration
    || previewId.value !== null
    || !items.value.some((candidate) => candidate.id === id)) return
  hoverPreviewClip.value = payload
}

function restoreQuickListScroll() {
  if (previewId.value || currentView.value !== 'quick') return
  const list = document.querySelector<HTMLElement>('.clip-list')
  if (list) list.scrollTop = savedQuickListScrollTop
  const row = selectedId.value
    ? document.querySelector<HTMLElement>(`[data-clip-id="${selectedId.value}"]`)
    : null
  row?.scrollIntoView({ block: 'nearest' })
}

function closePreview() {
  previewLoadGeneration += 1
  restoreResultFocusAfterPreview = !previewOpenedFromSearch
  previewId.value = null
  const openedFromSearch = previewOpenedFromSearch
  previewOpenedFromSearch = false
  nextTick(() => {
    restoreQuickListScroll()
    if (openedFromSearch) searchInput.value?.focus({ preventScroll: true })
  })
}

function focusCurrentView() {
  nextTick(() => {
    if (currentView.value === 'library') libraryBackButton.value?.focus()
    else if (onboardingStep.value < 0) searchInput.value?.focus()
  })
}

function focusCurrentQuickContent() {
  nextTick(() => {
    if (previewId.value) {
      previewPasteButton.value?.focusPrimary()
      return
    }
    restoreQuickListScroll()
    if (restoreResultFocusAfterPreview) {
      restoreResultFocusAfterPreview = false
      const row = document.querySelector<HTMLElement>(`[data-clip-id="${selectedId.value}"] .clip-primary`)
      ;(row ?? searchInput.value)?.focus({ preventScroll: true })
    }
  })
}

async function releaseInputFocusBeforePaste(): Promise<HTMLElement | null> {
  const activeElement = document.activeElement
  if (!(activeElement instanceof HTMLElement) || activeElement === document.body) return null

  finishSearchComposition(currentView.value === 'quick' ? 'quick' : 'manager', false)
  activeElement.blur()
  // 先让 WebView 提交失焦与输入法组合态，再进入会隐藏窗口的原生粘贴调用。
  await nextTick()
  return activeElement
}

function showPasteFeedback(result: PasteResult, app: string) {
  const message = result.clipboardChanged
    ? t('clipboardChangedBeforePaste')
    : result.requiresElevation
      ? t('elevatedPasteApprovalRequired')
      : result.pasted
        ? t('pastedTo', { app })
        : result.copied
          ? t('pasteFallbackCopied', { app })
          : t('clipboardUnavailable')
  showToast(message, !result.pasted)
}

async function pasteClip(clip: ClipboardItem, mode: PasteMode = defaultPasteMode(clip)) {
  if (pasteInFlight.value) return
  const sessionGeneration = quickSessionGeneration
  const view = currentView.value
  const fromQuick = view === 'quick'
  const isCurrent = () => sessionGeneration === quickSessionGeneration && view === currentView.value
  const pasteTargetLabel = (fromQuick ? targetApp.value : null) ?? t('currentApp')
  pasteInFlight.value = true
  try {
    const payload = await resolveClipPayload(clip)
    if (!payload || !isCurrent()) {
      if (!payload && isCurrent()) showToast(t('historyUnavailable'), true)
      return
    }
    const action = getClipActions(payload, 'quick').find((candidate) => candidate.pasteMode === mode)
    if (!action || action.disabled) return
    const focusBeforePaste = await releaseInputFocusBeforePaste()
    if (!isCurrent()) return
    const result = mode === 'files'
      ? await pasteFiles(payload.files ?? [])
      : mode === 'preserve'
        ? await pasteFormats(payload.content, payload.html, payload.rtfBase64)
        : mode === 'image' && payload.imageUrl
          ? await pasteImage(payload.imageUrl)
          : await pasteText(payload.content)
    if (!isCurrent()) return
    if (!result.pasted && !result.panelHidden) restoreFocus(focusBeforePaste)
    if (payload.id === ONBOARDING_SAMPLE_ID && result.pasted) {
      onboardingPracticePending.value = false
    }
    showPasteFeedback(result, pasteTargetLabel)
    if (fromQuick && (result.pasted || result.copied)) promoteQuickClip(clip.id)
  } finally {
    pasteInFlight.value = false
  }
}

function pastePreviewClip(mode?: PasteMode) {
  const clip = previewClip.value
  if (clip) void pasteClip(clip, mode)
}

function resolveKeyboardPasteMode(clip: ClipboardItem, plainOnly = false): PasteMode {
  const preferred = defaultPasteMode(clip)
  if (plainOnly && preferred === 'preserve') return 'plain'
  return preferred
}

function selectedQuickResult() {
  return selectedClip.value ?? visibleItems.value[0] ?? null
}

async function runQuickResultAction(
  pickClip: () => ClipboardItem | null,
  action: (clip: ClipboardItem) => Promise<void>,
) {
  if (pasteInFlight.value) return
  const requestGeneration = ++pendingSearchActionGeneration
  if (!nativeRuntime || !hasPendingNativeHistorySearch()) {
    const clip = pickClip()
    if (clip) await action(clip)
    return
  }

  const sessionGeneration = quickSessionGeneration
  const enteredQuery = query.value
  const enteredFilter = activeFilter.value
  const enteredSource = quickSourceFilter.value
  const settled = await settlePendingNativeHistorySearch()
  if (!settled
    || appUnmounted
    || pasteInFlight.value
    || modalOverlayOpen.value
    || previewId.value !== null
    || clipContextMenu.value !== null
    || isComposing.value
    || quickSearchComposing.value
    || requestGeneration !== pendingSearchActionGeneration
    || sessionGeneration !== quickSessionGeneration
    || currentView.value !== 'quick'
    || query.value !== enteredQuery
    || activeFilter.value !== enteredFilter
    || quickSourceFilter.value !== enteredSource) return

  const clip = pickClip()
  if (!clip) {
    showToast(t('noResults'))
    return
  }
  await action(clip)
}

function promoteQuickClip(id: string) {
  items.value = promoteUsedClip(items.value, id)
  selectedId.value = id
  if (nativeRuntime) queueNativeHistoryRefresh(true)
}

async function copyClip(clip: ClipboardItem) {
  if (pasteInFlight.value) return
  const sessionGeneration = quickSessionGeneration
  const view = currentView.value
  const isCurrent = () => sessionGeneration === quickSessionGeneration && view === currentView.value
  pasteInFlight.value = true
  try {
    const payload = await resolveClipPayload(clip)
    if (!payload || !isCurrent()) {
      if (!payload && isCurrent()) showToast(t('historyUnavailable'), true)
      return
    }
    let copied: boolean
    switch (defaultPasteMode(payload)) {
      case 'image':
        copied = Boolean(payload.imageUrl && await copyImage(payload.imageUrl))
        break
      case 'files': {
        const result = await copyFiles(payload.files ?? [])
        if (result === 'missing') {
          if (isCurrent()) showToast(t('fileCopySourceUnavailable'), true)
          return
        }
        copied = result === 'copied'
        break
      }
      case 'preserve':
        copied = await copyFormats(payload.content, payload.html, payload.rtfBase64)
        break
      default:
        copied = await copyText(payload.content)
    }
    if (!isCurrent()) return
    if (copied && view === 'quick') {
      promoteQuickClip(clip.id)
      if (nativeRuntime && !quickPanelPinned.value) {
        await releaseInputFocusBeforePaste()
        if (isCurrent()) await runWindowAction('close', undefined, isCurrent)
      }
    }
    if (isCurrent()) {
      showToast(copied ? t('copiedFrom', { source: payload.sourceApp }) : t('clipboardUnavailable'), !copied)
    }
  } finally {
    pasteInFlight.value = false
  }
}

function copyPreviewClip() {
  const clip = previewClip.value
  if (clip) void copyClip(clip)
}

async function pasteRecognizedText(text: string) {
  if (pasteInFlight.value || !text) return
  const sessionGeneration = quickSessionGeneration
  const pasteTargetLabel = targetApp.value ?? t('currentApp')
  pasteInFlight.value = true
  try {
    const focusBeforePaste = await releaseInputFocusBeforePaste()
    const result = await pasteText(text)
    if (sessionGeneration !== quickSessionGeneration) return
    if (!result.pasted && !result.panelHidden) restoreFocus(focusBeforePaste)
    showPasteFeedback(result, pasteTargetLabel)
  } finally {
    pasteInFlight.value = false
  }
}

async function copyRecognizedText(text: string, sourceApp: string) {
  if (pasteInFlight.value || !text) return
  const sessionGeneration = quickSessionGeneration
  pasteInFlight.value = true
  try {
    const copied = await copyText(text)
    if (sessionGeneration !== quickSessionGeneration) return
    showToast(copied ? t('copiedFrom', { source: sourceApp }) : t('clipboardUnavailable'), !copied)
  } finally {
    pasteInFlight.value = false
  }
}

async function openQrLink(value: string) {
  if (!isSafeExternalUrl(value)) return
  const opened = await openExternalLink(value)
  showToast(opened ? t('qrLinkOpened') : t('qrLinkOpenFailed'), !opened)
}

async function mergeNativeCaptures(payloads: NativeCapturePayload[], announce = true): Promise<boolean> {
  if (payloads.length === 0) return true
  const clips = payloads.map((payload) => (
    createClipboardItem(payload, `captured-${Date.now()}-${capturedSequence++}`)
  ))
  if (!nativeRuntime) {
    for (const clip of clips) {
      items.value = mergeCapturedClipIntoHistory(items.value, clip, retentionDays.value, MAX_HISTORY_ITEMS)
    }
    const latest = clips.at(-1)!
    selectedId.value = latest.id
    if (announce) showToast(latest.kind === 'image' ? t('capturedImage') : t('capturedContent'))
    return true
  }

  for (const clip of clips) pendingNativeUpserts.set(clip.id, clip)
  const persistenceTarget = nativePersistenceTarget(items.value)
  historyPersistence.schedule(items.value, persistenceTarget, currentHistoryPolicy())
  const saved = await historyPersistence.flush()
  if (!saved || appUnmounted) return false
  for (const clip of clips) {
    const persisted = persistenceTarget.find((candidate) => candidate.id === clip.id)
    // 批量回放也逐个接纳；队列溢出的失败写回必须完成后再处理下一条。
    if (persisted) await ocrCoordinator.enqueue(persisted)
  }
  const latest = clips.at(-1)!
  if (announce) showToast(latest.kind === 'image' ? t('capturedImage') : t('capturedContent'))
  queueNativeHistoryRefresh(true)
  return true
}

async function mergeNativeCapture(payload: NativeCapturePayload, announce = true): Promise<boolean> {
  return mergeNativeCaptures([payload], announce)
}

function acceptNativeCapture(payload: NativeCapturePayload) {
  if (!nativeSettingsReady.value || capturePaused.value) return
  if (nativeRuntime && historyPersistence.isFrozen()) {
    deferredStorageCaptures.push(payload)
    if (deferredStorageCaptures.length > MAX_PENDING_NATIVE_CAPTURES) deferredStorageCaptures.shift()
    return
  }
  if (nativeRuntime && historyState.value !== 'ready') {
    pendingNativeCaptures.push(payload)
    if (pendingNativeCaptures.length > MAX_PENDING_NATIVE_CAPTURES) pendingNativeCaptures.shift()
    if (historyState.value === 'loading') showToast(t('historyLoading'))
    return
  }

  void mergeNativeCapture(payload)
}

function clipResultId(id: string): string {
  return `clip-result-${id}`
}

function selectIndexWithKeyboard(index: number, moveFocus = false) {
  const lastIndex = visibleItems.value.length - 1
  const nextIndex = lastIndex < 0 ? -1 : Math.min(Math.max(index, 0), lastIndex)
  selectedId.value = visibleItems.value[nextIndex]?.id ?? ''
  nextTick(() => {
    const row = document.querySelector<HTMLElement>(`[data-clip-id="${selectedId.value}"]`)
    row?.scrollIntoView({ block: 'nearest' })
    if (moveFocus) row?.querySelector<HTMLElement>('.clip-primary')?.focus()
  })
}

function selectWithKeyboard(delta: number, moveFocus = false) {
  const lastIndex = visibleItems.value.length - 1
  const currentIndex = selectedIndex.value
  const nextIndex = moveSelection(currentIndex, delta, visibleItems.value.length)
  selectIndexWithKeyboard(nextIndex, moveFocus)
  if (delta > 0
    && nativeRuntime
    && nativeHistoryNextCursor.value
    && !nativeHistoryPageLoading.value
    && (lastIndex < 0 || currentIndex >= lastIndex || nextIndex >= lastIndex)) {
    loadMoreNativeHistory()
  }
}

function directPasteNumber(index: number): string {
  return index === DIRECT_PASTE_ITEM_COUNT - 1 ? '0' : String(index + 1)
}

function cycleQuickFilter(direction: 1 | -1) {
  const list = filters.value
  if (list.length === 0) return
  const currentIndex = list.findIndex((filter) => filter.id === activeFilter.value)
  const baseIndex = currentIndex < 0 ? 0 : currentIndex
  const nextFilter = list[(baseIndex + direction + list.length) % list.length]
  if (nextFilter) setFilter(nextFilter.id, false)
}

function directPasteLabel(index: number, modifier: 'Alt' | 'Ctrl' = 'Alt'): string {
  return `${modifier} ${directPasteNumber(index)}`
}

function directPasteAriaShortcuts(index: number): string | undefined {
  if (index >= DIRECT_PASTE_ITEM_COUNT) return undefined
  const key = directPasteNumber(index)
  return `Alt+${key} Control+${key}`
}

function focusManagerIndex(index: number) {
  const lastIndex = libraryItems.value.length - 1
  const nextIndex = lastIndex < 0 ? -1 : Math.min(Math.max(index, 0), lastIndex)
  managerSelectedId.value = libraryItems.value[nextIndex]?.id ?? ''
  nextTick(() => {
    const row = document.querySelector<HTMLElement>(`[data-manager-clip-id="${managerSelectedId.value}"]`)
    row?.scrollIntoView({ block: 'nearest' })
    ;(row ?? managerSearchInput.value)?.focus()
  })
}

function clearManagerSelection() {
  managerSelection.value = emptyManagerSelection()
  managerRangeAnchorId.value = undefined
  managerBatchError.value = ''
}

function selectManagerCollection(filter: ManagerCollectionFilter) {
  managerCollectionFilter.value = filter
  if (librarySection.value === 'settings') selectLibrarySection('all')
}

function managerClipCoordinate(clip: ClipboardItem) {
  return { id: clip.id, copiedAt: clip.copiedAt }
}

function managerClipSelected(clip: ClipboardItem): boolean {
  return isManagerItemSelected(managerSelection.value, managerClipCoordinate(clip))
}

function toggleManagerClipSelection(clip: ClipboardItem, contiguous = false) {
  if (managerSelectionBusy.value) return
  try {
    managerSelection.value = contiguous
      ? selectManagerRange(
          managerSelection.value,
          libraryItems.value.map((item) => item.id),
          clip.id,
          managerRangeAnchorId.value,
        )
      : toggleManagerSelection(managerSelection.value, managerClipCoordinate(clip))
    if (!contiguous || managerRangeAnchorId.value === undefined) managerRangeAnchorId.value = clip.id
    managerBatchError.value = ''
  } catch {
    managerBatchError.value = t('managerSelectionUpdateFailed')
  }
}

function toggleManagerClipFromControl(clip: ClipboardItem, contiguous = false) {
  managerSelectedId.value = clip.id
  toggleManagerClipSelection(clip, contiguous)
}

function selectAllManagerMatches() {
  if (managerSelectionBusy.value) return
  if (managerBulkSelectionState.value === 'all') {
    clearManagerSelection()
    return
  }
  const descriptor = currentNativeQueryDescriptor()
  const upperBoundClip = libraryItems.value[0]
  if (!descriptor || descriptor.impossible || !upperBoundClip || managerTotalCount.value === 0) {
    clearManagerSelection()
    return
  }
  try {
    managerSelection.value = createAllMatchingSelection(
      descriptor.query,
      managerClipCoordinate(upperBoundClip),
      managerTotalCount.value,
    )
    managerRangeAnchorId.value = managerSelectedId.value || upperBoundClip.id
    managerBatchError.value = ''
  } catch {
    managerBatchError.value = t('managerSelectAllFailed')
  }
}

function handleManagerRowClick(event: MouseEvent, clip: ClipboardItem) {
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('button, a, input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
  managerSelectedId.value = clip.id
  toggleManagerClipSelection(clip, event.shiftKey)
}

function focusCurrentManagerRow() {
  nextTick(() => {
    const row = managerSelectedId.value
      ? libraryContent.value?.querySelector<HTMLElement>(`[data-manager-clip-id="${managerSelectedId.value}"]`)
      : null
    ;(row ?? managerSearchInput.value)?.focus()
  })
}

async function applyManagerBatch(action: BatchAction) {
  if (managerSelectedCount.value === 0 || managerSelectionBusy.value) return
  const descriptor = currentNativeQueryDescriptor()
  if (!descriptor) return
  let target
  try {
    target = toBatchTarget(managerSelection.value, descriptor.query)
  } catch {
    managerBatchError.value = t('managerSelectionStale')
    return
  }
  const oldVisualIndex = Math.max(0, libraryItems.value.findIndex((clip) => clip.id === managerSelectedId.value))
  const focusBeforeOperation = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null
  managerBatchError.value = ''
  const result = await runSerializedManagerOperation(
    () => applyNativeHistoryBatch(target, action),
    oldVisualIndex,
  )
  if (result.status === 'failed') {
    managerBatchError.value = t('managerBatchFailed')
    await nextTick()
    if (action.type === 'delete' && focusBeforeOperation?.isConnected) {
      focusBeforeOperation.focus()
    } else {
      const row = managerSelectedId.value
        ? libraryContent.value?.querySelector<HTMLElement>(`[data-manager-clip-id="${managerSelectedId.value}"]`)
        : null
      ;(row ?? managerSearchInput.value)?.focus()
    }
    return
  }
  clearManagerSelection()
  managerBulkDeleteConfirmOpen.value = false
  managerBulkToolbarKey.value += 1
  if (action.type === 'delete') {
    if (target.mode === 'ids') {
      for (const id of target.ids) evictClipThumbnailById(id)
    } else {
      clearClipThumbnailCache()
    }
    lastRemoved.value = null
    if (undoTimer) clearTimeout(undoTimer)
    undoTimer = undefined
  }
  focusCurrentManagerRow()
}

function beginCreateCollection() {
  if (managerOperationBusy.value) return
  collectionNameComposing.value = false
  collectionEditor.value = { mode: 'create', name: '' }
  collectionError.value = ''
  nextTick(() => document.querySelector<HTMLInputElement>('[data-testid="manager-collection-name"]')?.focus())
}

function beginRenameCollection(collection: Collection) {
  if (managerOperationBusy.value) return
  collectionNameComposing.value = false
  collectionEditor.value = { mode: 'rename', id: collection.id, name: collection.name }
  collectionError.value = ''
  nextTick(() => document.querySelector<HTMLInputElement>('[data-testid="manager-collection-name"]')?.focus())
}

function closeCollectionEditor() {
  if (managerOperationBusy.value) return
  collectionNameComposing.value = false
  collectionEditor.value = null
  collectionError.value = ''
}

function updateCollectionEditorName(event: Event) {
  if (!collectionEditor.value) return
  collectionEditor.value = {
    ...collectionEditor.value,
    name: (event.target as HTMLInputElement).value,
  }
}

async function saveCollectionEditor() {
  const editor = collectionEditor.value
  if (!editor || managerOperationBusy.value || collectionNameComposing.value) return
  let name: string
  try {
    name = normalizeCollectionName(editor.name, collections.value, editor.id)
  } catch {
    collectionError.value = t('managerCollectionNameInvalid')
    return
  }
  collectionError.value = ''
  const result = await runSerializedManagerOperation(() => editor.mode === 'create'
    ? createNativeHistoryCollection(name)
    : renameNativeHistoryCollection(editor.id!, name))
  if (result.status === 'failed') {
    collectionError.value = t('managerCollectionSaveFailed')
    return
  }
  const saved = result.value
  collections.value = editor.mode === 'create'
    ? [...collections.value, saved].sort((left, right) => left.sortOrder - right.sortOrder)
    : collections.value.map((collection) => collection.id === saved.id ? saved : collection)
  collectionNameComposing.value = false
  collectionEditor.value = null
}

function requestDeleteCollection(collection: Collection, event?: Event) {
  if (managerOperationBusy.value) return
  collectionDeleteRestoreFocus = event?.currentTarget instanceof HTMLElement
    ? event.currentTarget
    : document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  collectionDeleteTarget.value = collection
  collectionError.value = ''
  nextTick(() => document.querySelector<HTMLButtonElement>('[data-testid="manager-confirm-delete-collection"]')?.focus())
}

function closeDeleteCollection() {
  if (managerOperationBusy.value) return
  collectionDeleteTarget.value = null
  const restoreTarget = collectionDeleteRestoreFocus
  collectionDeleteRestoreFocus = null
  nextTick(() => {
    if (restoreTarget?.isConnected) restoreTarget.focus()
  })
}

async function confirmDeleteCollection() {
  const collection = collectionDeleteTarget.value
  if (!collection || managerOperationBusy.value) return
  const result = await runSerializedManagerOperation(() => deleteNativeHistoryCollection(collection.id))
  if (result.status === 'failed') {
    collectionError.value = t('managerCollectionDeleteFailed')
    return
  }
  collections.value = collections.value.filter((candidate) => candidate.id !== collection.id)
  if (managerCollectionFilter.value === `collection:${collection.id}`) {
    managerCollectionFilter.value = 'unfiled'
  }
  collectionDeleteTarget.value = null
  collectionDeleteRestoreFocus = null
  clearManagerSelection()
  managerBulkDeleteConfirmOpen.value = false
  managerBulkToolbarKey.value += 1
  focusCurrentManagerRow()
}

function focusCurrentQuickRow() {
  nextTick(() => {
    const row = selectedId.value
      ? document.querySelector<HTMLElement>(`[data-clip-id="${selectedId.value}"] .clip-primary`)
      : null
    ;(row ?? searchInput.value)?.focus()
  })
}

function closeDeletePermanentSnippet() {
  if (managerOperationBusy.value) return
  const targetSurface = permanentSnippetDeleteTarget.value?.surface
    ?? (currentView.value === 'quick' ? 'quick' : 'manager')
  permanentSnippetDeleteTarget.value = null
  permanentSnippetDeleteError.value = ''
  const restoreTarget = permanentSnippetDeleteRestoreFocus
  permanentSnippetDeleteRestoreFocus = null
  nextTick(() => {
    if (restoreTarget?.isConnected) restoreTarget.focus()
    else if (targetSurface === 'quick') focusCurrentQuickRow()
    else focusCurrentManagerRow()
  })
}

async function confirmDeletePermanentSnippet() {
  const target = permanentSnippetDeleteTarget.value
  if (!target || managerOperationBusy.value) return
  const quickRemovedIndex = visibleItems.value.findIndex((clip) => clip.id === target.id)
  const nextQuickFocusId = quickRemovedIndex < 0
    ? null
    : visibleItems.value[quickRemovedIndex + 1]?.id
      ?? visibleItems.value[quickRemovedIndex - 1]?.id
      ?? null
  const managerRemovedIndex = libraryItems.value.findIndex((clip) => clip.id === target.id)
  const nextManagerFocusId = managerRemovedIndex < 0
    ? null
    : libraryItems.value[managerRemovedIndex + 1]?.id
      ?? libraryItems.value[managerRemovedIndex - 1]?.id
      ?? null

  if (!nativeRuntime) {
    permanentSnippetDeleteTarget.value = null
    permanentSnippetDeleteRestoreFocus = null
    deleteClipImmediately(target.id, target.surface)
    lastRemoved.value = null
    if (undoTimer) clearTimeout(undoTimer)
    undoTimer = undefined
    if (target.surface === 'quick') {
      selectedId.value = nextQuickFocusId ?? ''
      focusCurrentQuickRow()
    } else {
      managerSelectedId.value = nextManagerFocusId ?? ''
      focusCurrentManagerRow()
    }
    return
  }

  const oldVisualIndex = Math.max(
    0,
    target.surface === 'quick' ? quickRemovedIndex : managerRemovedIndex,
  )
  permanentSnippetDeleteError.value = ''
  const result = await runSerializedManagerOperation(
    () => applyNativeHistoryBatch(
      { mode: 'ids', ids: [target.id] },
      { type: 'delete' },
    ),
    oldVisualIndex,
  )
  if (result.status === 'failed') {
    permanentSnippetDeleteError.value = t('managerPermanentDeleteFailed')
    nextTick(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="manager-confirm-delete-permanent"]')?.focus()
    })
    return
  }
  permanentSnippetDeleteTarget.value = null
  permanentSnippetDeleteRestoreFocus = null
  evictClipThumbnailById(target.id)
  if (previewId.value === target.id) previewId.value = null
  lastRemoved.value = null
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = undefined
  clearManagerSelection()
  managerBulkDeleteConfirmOpen.value = false
  managerBulkToolbarKey.value += 1
  if (target.surface === 'quick') {
    selectedId.value = nextQuickFocusId && visibleItems.value.some((clip) => clip.id === nextQuickFocusId)
      ? nextQuickFocusId
      : visibleItems.value[0]?.id ?? ''
    focusCurrentQuickRow()
  } else {
    focusCurrentManagerRow()
  }
}

function openNewSnippet() {
  if (managerOperationBusy.value || snippetLoading.value) return
  snippetSessionGeneration += 1
  snippetEditorKey.value += 1
  snippetError.value = ''
  snippetDraft.value = {
    title: '',
    content: '',
    kind: 'text',
    ...(managerCollectionFilter.value.startsWith('collection:')
      ? { collectionId: managerCollectionFilter.value.slice('collection:'.length) }
      : {}),
  }
}

async function openSnippetEditor(clip: ClipboardItem) {
  if (!clip.permanent || (clip.kind !== 'text' && clip.kind !== 'code') || snippetLoading.value) return
  const generation = ++snippetSessionGeneration
  snippetLoading.value = true
  snippetError.value = ''
  try {
    const payload = await resolveClipPayload(clip)
    if (generation !== snippetSessionGeneration
      || appUnmounted
      || currentView.value !== 'library'
      || !payload
      || !payload.permanent
      || (payload.kind !== 'text' && payload.kind !== 'code')) return
    snippetEditorKey.value += 1
    snippetDraft.value = {
      id: payload.id,
      title: payload.title,
      content: payload.content,
      kind: payload.kind,
      ...(payload.collectionId === undefined ? {} : { collectionId: payload.collectionId }),
    }
  } finally {
    if (generation === snippetSessionGeneration) snippetLoading.value = false
  }
}

function updateSnippetDraft(draft: SnippetDraft) {
  snippetDraft.value = draft
  snippetError.value = ''
}

function closeSnippetEditor() {
  if (managerOperationBusy.value) return
  snippetSessionGeneration += 1
  snippetDraft.value = null
  snippetError.value = ''
}

async function saveSnippet(draft: SnippetDraft) {
  if (managerOperationBusy.value) return
  snippetDraft.value = draft
  snippetError.value = ''
  const result = await runSerializedManagerOperation(() => saveNativeHistorySnippet(draft))
  if (result.status === 'failed') {
    snippetError.value = t('managerSnippetSaveFailed')
    return
  }
  snippetSessionGeneration += 1
  snippetDraft.value = null
  managerSelectedId.value = libraryItems.value.some((clip) => clip.id === result.value.id)
    ? result.value.id
    : managerSelectedId.value
  focusCurrentManagerRow()
}

function handleManagerSearchArrowDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || isComposing.value) return
  event.preventDefault()
  focusManagerIndex(0)
}

const MANAGER_PAGE_NAVIGATION_STEP = 8

function handleManagerRowKeydown(event: KeyboardEvent, index: number, clipId: string) {
  if (event.target !== event.currentTarget) return
  if (event.isComposing || event.keyCode === 229 || isComposing.value) return
  const clip = libraryItems.value.find((item) => item.id === clipId)
  const copyShortcut = event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'c'
  const pasteShortcut = event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey
  if (nativeQueryPending.value && (copyShortcut || pasteShortcut)) {
    event.preventDefault()
    if (!event.repeat) showToast(t('searchPendingAction'))
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault()
    const step = event.key === 'PageDown' || event.key === 'PageUp' ? MANAGER_PAGE_NAVIGATION_STEP : 1
    const delta = event.key === 'ArrowDown' || event.key === 'PageDown' ? step : -step
    focusManagerIndex(index + delta)
    if (delta > 0
      && nativeRuntime
      && nativeHistoryNextCursor.value
      && !nativeHistoryPageLoading.value
      && index + delta >= libraryItems.value.length - 1) {
      loadMoreNativeHistory()
    }
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    focusManagerIndex(event.key === 'Home' ? 0 : libraryItems.value.length - 1)
  } else if (event.key === 'Delete') {
    event.preventDefault()
    if (!event.repeat) deleteClip(clipId, 'manager')
  } else if (pasteShortcut) {
    event.preventDefault()
    if (clip && !event.repeat) void pasteClip(clip, resolveKeyboardPasteMode(clip, event.shiftKey))
  } else if (event.key === ' ' && clip) {
    event.preventDefault()
    if (!event.repeat) toggleManagerClipSelection(clip, event.shiftKey)
  } else if (copyShortcut) {
    event.preventDefault()
    if (clip && !event.repeat) void copyClip(clip)
  }
}

async function openLibrary(section?: LibrarySection) {
  if (currentView.value === 'library') {
    if (section) selectLibrarySection(section)
    return
  }
  if (windowModeTransitioning.value) return
  const generation = ++windowModeGeneration
  windowModeTransitioning.value = true
  currentView.value = 'library'
  selectLibrarySection(section ?? lastManagerSection)
  previewId.value = null
  const applied = !nativeRuntime || await setWindowMode('library')
  if (generation !== windowModeGeneration) return
  if (!applied) {
    currentView.value = 'quick'
    showToast(t('windowModeFailed'), true)
    nextTick(() => searchInput.value?.focus())
  }
  windowModeTransitioning.value = false
}

async function returnToQuickPanel() {
  if (windowModeTransitioning.value) return
  const generation = ++windowModeGeneration
  windowModeTransitioning.value = true
  currentView.value = 'quick'
  const applied = !nativeRuntime || await setWindowMode('quick')
  if (generation !== windowModeGeneration) return
  if (!applied) {
    currentView.value = 'library'
    showToast(t('windowModeFailed'), true)
    nextTick(() => libraryBackButton.value?.focus())
  } else {
    resetQuickSession()
  }
  windowModeTransitioning.value = false
}

function selectLibrarySection(section: LibrarySection) {
  if (librarySection.value === 'settings' && section !== 'settings') {
    cancelShortcutRecording()
  }
  if (section === 'settings' && librarySection.value !== 'settings') {
    finishSearchComposition('manager', false)
  }
  if (section !== 'settings') lastManagerSection = section
  librarySection.value = section
  if (section !== 'settings') managerSelectedId.value = libraryItems.value[0]?.id ?? ''
  nextTick(() => {
    if (libraryContent.value) libraryContent.value.scrollTop = 0
  })
}

function toggleTheme() {
  theme.value = theme.value === 'light' ? 'dark' : 'light'
}

async function performWindowAction(action: WindowAction) {
  if (windowModeTransitioning.value || windowActionInFlight.value) return
  const sessionGeneration = quickSessionGeneration
  const modeGeneration = windowModeGeneration
  const actionView = currentView.value
  windowActionInFlight.value = true
  try {
    const isCurrentAction = () => sessionGeneration === quickSessionGeneration
      && modeGeneration === windowModeGeneration
      && actionView === currentView.value
    const completed = await runWindowAction(action, undefined, isCurrentAction)
    if (!isCurrentAction()) return
    if (!completed) {
      showToast(t('windowActionFailed'), true)
      return
    }
    if (action === 'close' && currentView.value === 'quick') {
      if (nativeRuntime) stopRelativeTimeTimer()
      resetQuickSession(false)
    }
  } finally {
    windowActionInFlight.value = false
  }
}

function handleWindowBlur() {
  closeClipContextMenu()
  quickPanel.value?.dismissSearchHelp()
  if (currentView.value === 'quick' && !quickPanelPinned.value && !pasteInFlight.value) {
    resetQuickSession(false)
  }
}

function addExcludedSourceApp(value: string): boolean {
  const app = value.trim()
  if (!app || (nativeRuntime && !nativeSettingsReady.value)
    || excludedApps.value.some((existing) => existing.toLocaleLowerCase() === app.toLocaleLowerCase())) return false
  excludedApps.value.push(app)
  return true
}

function addSensitiveApp() {
  if (sensitiveAppComposing.value) return
  if (!addExcludedSourceApp(sensitiveAppDraft.value)) return
  sensitiveAppDraft.value = ''
  nextTick(() => sensitiveAppInput.value?.focus())
}

function addSuggestedSourceApp(app: string) {
  if (addExcludedSourceApp(app)) nextTick(() => sensitiveAppInput.value?.focus())
}

function removeSensitiveApp(app: string) {
  const removedIndex = excludedApps.value.indexOf(app)
  excludedApps.value = excludedApps.value.filter((current) => current !== app)
  nextTick(() => {
    const removeButtons = [...document.querySelectorAll<HTMLElement>('.sensitive-app-row button')]
    const nextButton = removeButtons[Math.min(Math.max(removedIndex, 0), removeButtons.length - 1)]
    ;(nextButton ?? sensitiveAppInput.value)?.focus()
  })
}

function startShortcutRecording() {
  if (shortcutApplyInFlight.value) return
  shortcutRecording.value = true
  showToast(t('shortcutRecordingHint'))
  shortcutRecordingToastActive = true
}

function cancelShortcutRecording(announce = false) {
  const wasRecording = shortcutRecording.value
  shortcutRecording.value = false
  if (shortcutRecordingToastActive) {
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = undefined
    toastMessage.value = ''
    toastUrgent.value = false
    shortcutRecordingToastActive = false
  }
  if (announce && wasRecording) showToast(t('shortcutRecordingCancelled'))
}

async function applyRecordedShortcut(shortcut: string) {
  if (shortcutApplyInFlight.value) return
  cancelShortcutRecording()
  shortcutApplyInFlight.value = true
  try {
    const applied = !nativeRuntime || await setGlobalShortcut(shortcut)
    if (!applied) {
      showToast(t('shortcutUnavailable'), true)
      return
    }

    globalShortcut.value = shortcut
    globalShortcutAvailable.value = true
    showToast(t('shortcutUpdated', { shortcut: displayShortcut(shortcut) }))
  } finally {
    shortcutApplyInFlight.value = false
  }
}

const { handleKeydown } = useGlobalKeyboard(() => ({
  modalOverlayOpen: modalOverlayOpen.value,
  pendingRetentionChange: pendingRetentionChange.value !== null,
  clearHistoryOpen: clearHistoryOpen.value,
  sensitiveAppsOpen: sensitiveAppsOpen.value,
  collectionDeleteOpen: collectionDeleteTarget.value !== null,
  permanentSnippetDeleteOpen: permanentSnippetDeleteTarget.value !== null,
  snippetEditorOpen: snippetDraft.value !== null,
  managerBulkDeleteOpen: managerBulkDeleteConfirmOpen.value,
  shortcutRecording: shortcutRecording.value,
  isComposing: isComposing.value || sensitiveAppComposing.value || collectionNameComposing.value,
  onboardingStep: onboardingStep.value,
  clipContextMenuOpen: clipContextMenu.value !== null,
  previewId: previewId.value,
  currentView: currentView.value,
  collectionEditorOpen: collectionEditor.value !== null,
  librarySection: librarySection.value,
  managerSelectedCount: managerSelectedCount.value,
  managerQuery: managerQuery.value,
  query: query.value,
  quickSourceFilter: quickSourceFilter.value,
  sourceFragmentActive: quickSearchIntent.value.sourceFragment !== undefined,
  activeFilter: activeFilter.value,
  captureAvailability: captureAvailability.value,
  searchInput: searchInput.value,
  managerSearchInput: managerSearchInput.value,
  sourceSuggestions: sourceSuggestions.value,
  sourceSuggestionIndex: sourceSuggestionIndex.value,
  visibleItems: visibleItems.value,
  selectedClip: selectedClip.value,
  hasPendingSearch: hasPendingNativeHistorySearch(),
  canUndoDelete: lastRemoved.value !== null && !modalOverlayOpen.value,
}), {
  closeRetentionChange,
  closeClearHistory,
  closeSensitiveApps,
  closeDeleteCollection,
  closeDeletePermanentSnippet,
  closeSnippetEditor,
  closeManagerBulkDelete: () => libraryManager.value?.closeBulkDeleteConfirmation(),
  cancelShortcutRecording,
  applyRecordedShortcut,
  finishOnboarding,
  closeClipContextMenu,
  openKeyboardContextMenu,
  closePreview,
  dismissSearchHelp: () => quickPanel.value?.dismissSearchHelp() ?? false,
  closeCollectionEditor,
  clearManagerSelection,
  clearManagerSearch,
  returnToQuickPanel,
  clearQuickSourceFragment,
  clearSearchAndFocus,
  performWindowClose: () => { void performWindowAction('close') },
  undoDelete,
  toggleCapturePaused: () => { capturePaused.value = !capturePaused.value },
  openLibrary: () => { void openLibrary() },
  selectLibraryAll: () => selectLibrarySection('all'),
  focusManagerSearch: () => nextTick(() => {
    managerSearchInput.value?.focus()
    managerSearchInput.value?.select()
  }),
  selectAllManagerMatches,
  preservesNativeManagerSelectionKeys,
  moveSourceSuggestion: (direction) => {
    const length = sourceSuggestions.value.length
    if (length > 0) sourceSuggestionIndex.value = (sourceSuggestionIndex.value + direction + length) % length
  },
  selectSourceSuggestion,
  clearQuickSourceFilter,
  pasteSelectedClip: (plainOnly = false) => {
    void runQuickResultAction(selectedQuickResult, (clip) => pasteClip(clip, resolveKeyboardPasteMode(clip, plainOnly)))
  },
  pasteDirectClip: (index) => {
    void runQuickResultAction(() => visibleItems.value[index] ?? null, (clip) => pasteClip(clip, resolveKeyboardPasteMode(clip)))
  },
  copySelectedClip: () => { void runQuickResultAction(selectedQuickResult, copyClip) },
  copyPreviewClip,
  deleteClip: (id) => deleteClip(id, 'quick'),
  selectWithKeyboard,
  selectIndexWithKeyboard,
  cycleQuickFilter,
  openPreview: (id) => { void openPreview(id) },
})

function applyPasteTarget(target: PasteTargetInfo) {
  if (typeof target.sessionId === 'number') {
    if (target.sessionId < activeQuickSessionId) return
    // 原生会先发送目标、再发送面板会话；即使后一事件丢失，也忽略更早会话的目标。
    activeQuickSessionId = target.sessionId
  }
  targetApp.value = target.sourceApp || null
  targetAppIcon.value = targetApp.value ? normalizeSourceAppIcon(target.sourceAppIcon) ?? null : null
  targetElevated.value = Boolean(target.sourceApp) && target.elevated
}

async function connectEventWithRetry(
  connect: () => Promise<(() => void) | null>,
): Promise<(() => void) | null> {
  for (let attempt = 0; attempt < EVENT_SUBSCRIPTION_ATTEMPTS; attempt += 1) {
    const disconnect = await connect()
    if (disconnect) return disconnect
    await Promise.resolve()
  }
  return null
}

async function connectSessionBridges() {
  const [quickSessionDisconnect, pasteTargetDisconnect, libraryDisconnect] = await Promise.all([
    connectEventWithRetry(() => connectQuickPanelSession((session) => {
      if (session && Number.isFinite(session.sessionId)) {
        activeQuickSessionId = Math.max(activeQuickSessionId, session.sessionId)
        applyPasteTarget(session)
      }
      windowModeGeneration += 1
      currentView.value = 'quick'
      windowModeTransitioning.value = false
      syncRelativeTimeNow()
      resetQuickSession()
      const sessionId = session?.sessionId
      if (typeof sessionId !== 'number' || !Number.isSafeInteger(sessionId) || sessionId <= 0) return
      const frameGeneration = ++quickFirstFrameGeneration
      void nextTick().then(() => new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve())
      })).then(() => {
        if (appUnmounted
          || frameGeneration !== quickFirstFrameGeneration
          || sessionId !== activeQuickSessionId
          || sessionId === quickFirstFrameAcknowledgedSessionId) return
        quickFirstFrameAcknowledgedSessionId = sessionId
        return acknowledgeQuickPanelFirstFrame(sessionId)
      }).catch(() => undefined)
    })),
    connectEventWithRetry(() => connectPasteTarget(applyPasteTarget)),
    connectEventWithRetry(() => connectLibraryOpenRequested((section) => {
      syncRelativeTimeNow()
      closeClipContextMenu()
      void openLibrary(section).then(() => {
        if (!appUnmounted && !modalOverlayOpen.value && currentView.value === 'library'
          && librarySection.value === section) nextTick(focusCurrentSurfaceFallback)
      })
    })),
  ])

  if (quickSessionDisconnect) {
    if (appUnmounted) quickSessionDisconnect()
    else disconnectQuickPanelSession = quickSessionDisconnect
  } else {
    showToast(t('desktopEventsUnavailable'), true)
  }
  if (pasteTargetDisconnect) {
    if (appUnmounted) pasteTargetDisconnect()
    else disconnectPasteTarget = pasteTargetDisconnect
  } else {
    showToast(t('desktopEventsUnavailable'), true)
  }
  if (libraryDisconnect) {
    if (appUnmounted) libraryDisconnect()
    else disconnectLibraryOpenRequested = libraryDisconnect
  } else {
    showToast(t('desktopEventsUnavailable'), true)
  }
}

async function connectClipboardBridge() {
  const disconnect = await connectNativeClipboard(acceptNativeCapture)
  if (disconnect) {
    if (appUnmounted) disconnect()
    else disconnectNativeClipboard = disconnect
  } else {
    clipboardSubscriptionReady.value = false
  }
}

async function registerInitialGlobalShortcut() {
  shortcutApplyInFlight.value = true
  try {
    if (!await setGlobalShortcut(globalShortcut.value)) {
      if (appUnmounted) return
      const fallbackApplied = globalShortcut.value !== DEFAULT_GLOBAL_SHORTCUT
        && await setGlobalShortcut(DEFAULT_GLOBAL_SHORTCUT)
      if (appUnmounted) return
      if (fallbackApplied) {
        globalShortcut.value = DEFAULT_GLOBAL_SHORTCUT
        globalShortcutAvailable.value = true
      } else {
        globalShortcutAvailable.value = false
      }
      showToast(t('shortcutUnavailable'), true)
    } else if (!appUnmounted) {
      globalShortcutAvailable.value = true
    }
  } finally {
    shortcutApplyInFlight.value = false
  }
}

async function connectDesktopBridges() {
  if (nativeRuntime) {
    const [portable, nativeLaunchAtStartup] = await Promise.all([
      loadPortableSettings(),
      getLaunchAtStartup(),
    ])
    if (appUnmounted) return
    const retryPortableSave = hasPendingPortableSettings()
    if (portable && !retryPortableSave) {
      applyPortableSettings(portable)
      await nextTick()
      suppressRetentionPolicySync = false
      void setOnboardingWindowActive(!onboardingCompleted.value)
      focusCurrentView()
      if (!onboardingCompleted.value) focusOnboardingStep()
    }
    if (nativeLaunchAtStartup !== null) launchAtStartup.value = nativeLaunchAtStartup
    // 先应用排除列表，再允许原生端接收新剪贴板历史。
    const exclusionsApplied = await setCaptureExclusions(excludedApps.value)
    if (!exclusionsApplied) capturePaused.value = true
    const initializationResults = await Promise.all([
      setNativeCapturePaused(capturePaused.value),
      setScreenCaptureProtection(hideDuringSharing.value),
      setElevatedPasteEnabled(elevatedPasteEnabled.value),
      setQuickPanelPinned(quickPanelPinned.value),
      setNativeClipboardOcrEnabled(ocrEnabled.value),
    ])
    const [capturePausedApplied, captureProtectionApplied, elevatedPasteApplied, quickPanelPinnedApplied] = initializationResults
    // 启动阶段失败时，回到本进程已知的原生初始状态，避免 UI 与 Windows 状态相反。
    if (!capturePausedApplied) capturePaused.value = true
    if (!captureProtectionApplied) hideDuringSharing.value = false
    if (!elevatedPasteApplied) elevatedPasteEnabled.value = true
    if (!quickPanelPinnedApplied) quickPanelPinned.value = false
    // OCR 是隐私选择：原生同步失败时保留本地意图，尤其不能把显式关闭改回开启。
    resetNativeExcludedApps(exclusionsApplied ? excludedApps.value : [])
    if (!exclusionsApplied || initializationResults.some((applied) => !applied)) showToast(t('settingApplyFailed'), true)
    // 先让初始化造成的响应式变更在 nativeSettingsReady=false 时完成，避免被误判为用户操作并重复调用。
    await nextTick()
    // 已有历史的保留策略以 SQLite 最后提交的值为准，避免设置镜像滞后时误删记录。
    const useDatabasePolicy = Boolean(portable) || retryPortableSave
    const startupStorage = useDatabasePolicy ? await getNativeStorageStats() : null
    if (appUnmounted) return
    const policyFromDatabase = Boolean(startupStorage?.recordCount)
    if (startupStorage && policyFromDatabase) await adoptRestoredHistoryPolicy(startupStorage)
    nativeSettingsReady.value = true
    if (portable === null || retryPortableSave || policyFromDatabase) persistUserSettings(currentUserSettings())
    // 集合列表与全局快捷键不阻塞首屏历史查询，立即并发启动。
    void refreshManagerCollections()
    void registerInitialGlobalShortcut()
    const policyResult = (!useDatabasePolicy || startupStorage !== null)
      ? await applyNativeHistoryMutation({
          upserts: [],
          deleteIds: [],
          policy: currentHistoryPolicy(),
        })
      : null
    if (appUnmounted) return
    const canReuseStartupStorage = startupStorage !== null
      && policyResult !== null
      && policyResult.prunedIds.length === 0
    void refreshStorageState(canReuseStartupStorage ? startupStorage : undefined)
    const loadedHistory = policyResult ? await runNativeHistoryQuery(false) : false
    if (appUnmounted) return
    if (!loadedHistory) {
      // 未知的数据库状态必须保持只读，避免本次运行中的新捕获覆盖既有历史。
      historyState.value = 'error'
    }
    if (appUnmounted) return
  }

  const availabilityDisconnect = await connectCaptureAvailability((availability) => {
    captureHealth.value = availability
  })
  if (availabilityDisconnect) {
    if (appUnmounted) availabilityDisconnect()
    else disconnectCaptureAvailability = availabilityDisconnect
  } else {
    captureHealthSubscriptionReady.value = false
  }
  const availability = await getNativeCaptureAvailability()
  if (availability) captureHealth.value = availability
  else if (nativeRuntime) captureHealthSubscriptionReady.value = false

  void connectCaptureState((paused) => {
    capturePaused.value = paused
  }).then((disconnect) => {
    if (!disconnect) {
      captureStateSubscriptionReady.value = false
      return
    }
    if (appUnmounted) disconnect()
    else disconnectCaptureState = disconnect
  })
  const quitDisconnect = await connectQuitRequested(() => {
    if (quitFlushInProgress) return
    quitFlushInProgress = true
    void (async () => {
      try {
        if (await flushHistoryWithRetry()) {
          await portableSettingsWrite
          await exitNativeApp()
        } else {
          await cancelNativeQuit()
          showToast(t('historyQuitSaveFailed'), true)
        }
      } finally {
        quitFlushInProgress = false
      }
    })()
  })
  if (quitDisconnect) {
    if (appUnmounted) quitDisconnect()
    else disconnectQuitRequested = quitDisconnect
  } else {
    quitSubscriptionReady.value = false
    showToast(t('desktopExitUnavailable'), true)
  }
}

function startRelativeTimeTimer() {
  if (relativeTimeTimer || appUnmounted) return
  relativeTimeTimer = setInterval(() => {
    if (document.hidden) {
      stopRelativeTimeTimer()
      return
    }
    relativeTimeNow.value = new Date()
  }, 60_000)
}

function stopRelativeTimeTimer() {
  if (!relativeTimeTimer) return
  clearInterval(relativeTimeTimer)
  relativeTimeTimer = undefined
}

function syncRelativeTimeNow() {
  relativeTimeNow.value = new Date()
  if (!document.hidden) startRelativeTimeTimer()
}

function handleDocumentVisibilityChange() {
  if (document.hidden) stopRelativeTimeTimer()
  else syncRelativeTimeNow()
}

function handleWindowFocus() {
  if (!document.hidden && !relativeTimeTimer) syncRelativeTimeNow()
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('blur', handleWindowBlur)
  window.addEventListener('focus', handleWindowFocus)
  window.addEventListener('resize', handleContextMenuScroll)
  document.addEventListener('visibilitychange', handleDocumentVisibilityChange)
  if (!document.hidden) startRelativeTimeTimer()
  if (nativeRuntime && !onboardingCompleted.value) void setOnboardingWindowActive(true)
  // 会话和目标事件必须先于设置/历史加载订阅，避免冷启动期间丢失第一次唤起。
  void connectSessionBridges()
  void connectClipboardBridge()
  void observeWindowMaximizedState((maximized) => {
    windowMaximized.value = maximized
  }).then((disconnect) => {
    if (appUnmounted) disconnect()
    else disconnectWindowMaximizedState = disconnect
  })
  nextTick(() => {
    if (onboardingCompleted.value) searchInput.value?.focus()
    else focusOnboardingStep()
  })
  void connectDesktopBridges()
  void connectUpdaterBridge()
})

onBeforeUnmount(() => {
  appUnmounted = true
  qrScanGeneration += 1
  quickFirstFrameGeneration += 1
  invalidateStoredOcrPump()
  ocrCoordinator.shutdown()
  if (nativeRuntime) void invalidateNativeClipboardOcr()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('blur', handleWindowBlur)
  window.removeEventListener('focus', handleWindowFocus)
  window.removeEventListener('resize', handleContextMenuScroll)
  document.removeEventListener('visibilitychange', handleDocumentVisibilityChange)
  disconnectNativeClipboard?.()
  disconnectPasteTarget?.()
  disconnectQuickPanelSession?.()
  disconnectLibraryOpenRequested?.()
  disconnectCaptureState?.()
  disconnectCaptureAvailability?.()
  disconnectQuitRequested?.()
  disconnectWindowMaximizedState?.()
  historyPersistence.cancel()
  void historyPersistence.flush()
  if (toastTimer) clearTimeout(toastTimer)
  if (undoTimer) clearTimeout(undoTimer)
  stopRelativeTimeTimer()
  invalidateNativeHistoryQuery()
  cancelNativeHistorySearchRefresh()
})
</script>

<template>
  <div
    ref="appStage"
    class="app-stage"
    :class="{ 'is-window-maximized': currentView === 'library' && windowMaximized }"
    :data-theme="theme"
    @contextmenu="handleContextMenu"
    @pointerdown.capture="handleContextMenuPointerDown"
    @scroll.capture="handleContextMenuScroll"
  >
    <Transition name="panel-swap" mode="out-in" @after-enter="focusCurrentView">
      <QuickPanel
        ref="quickPanel"
        v-if="currentView === 'quick'"
        key="quick"
        :state="quickPanelState"
        :helpers="quickPanelHelpers"
        @toggle-pin="toggleQuickPanelPinned"
        @toggle-theme="toggleTheme"
        @open-library="openLibrary"
        @window-action="performWindowAction"
        @resume-capture="capturePaused = false"
        @update-query="query = $event"
        @composition-start="startSearchComposition('quick')"
        @composition-end="finishSearchComposition('quick')"
        @composition-blur="finishSearchComposition('quick')"
        @clear-search="clearSearchAndFocus"
        @clear-source="clearQuickSourceFilter"
        @select-source="selectSourceSuggestion"
        @set-filter="setFilter"
        @filter-keydown="handleFilterKeydown"
        @dismiss-practice="dismissOnboardingPractice"
        @restore-list-scroll="restoreQuickListScroll"
        @focus-content="focusCurrentQuickContent"
        @retry-history="retryHistoryLoad"
        @select-clip="selectedId = $event"
        @use-clip="pasteClip"
        @preview-clip="openPreview"
        @hover-preview-clip="showHoverPreview"
        @pin-clip="pinClip($event, 'quick')"
        @load-more="loadMoreNativeHistory"
        @search-element="setQuickSearchElement"
      >
        <template #preview>
          <ClipPreview
            v-if="previewClip"
            ref="previewPasteButton"
            :clip="previewClip"
            :code-language="previewCodeLanguage"
            :qr-scan-state="qrScanState"
            :qr-results="qrResults"
            :paste-in-flight="pasteInFlight"
            :relative-time-now="relativeTimeNow"
            :locale="locale"
            :t="t"
            @close="closePreview"
            @copy="copyPreviewClip"
            @system-action="runPreviewSystemAction"
            @copy-recognized-text="copyRecognizedText"
            @paste-recognized-text="pasteRecognizedText"
            @open-qr-link="openQrLink"
            @paste="pastePreviewClip"
          />
        </template>
      </QuickPanel>

      <LibraryManager
        ref="libraryManager"
        v-else
        key="library"
        :state="libraryManagerState"
        :helpers="libraryManagerHelpers"
        @select-section="selectLibrarySection"
        @select-collection="selectManagerCollection"
        @create-collection="beginCreateCollection"
        @rename-collection="beginRenameCollection"
        @delete-collection="requestDeleteCollection"
        @update-collection-name="updateCollectionEditorName"
        @save-collection="saveCollectionEditor"
        @close-collection-editor="closeCollectionEditor"
        @collection-composition-start="collectionNameComposing = true"
        @collection-composition-end="collectionNameComposing = false"
        @collection-composition-blur="collectionNameComposing = false"
        @return-quick="returnToQuickPanel"
        @toggle-theme="toggleTheme"
        @window-action="performWindowAction"
        @update-manager-query="managerQuery = $event"
        @update-manager-kinds="managerKinds = $event"
        @manager-search-arrow-down="handleManagerSearchArrowDown"
        @composition-start="startSearchComposition('manager')"
        @composition-end="finishSearchComposition('manager')"
        @composition-blur="finishSearchComposition('manager')"
        @clear-manager-search="clearManagerSearch"
        @new-snippet="openNewSnippet"
        @clear-history="requestClearHistory"
        @select-all="selectAllManagerMatches"
        @clear-selection="clearManagerSelection"
        @bulk-delete-confirm-open-change="managerBulkDeleteConfirmOpen = $event"
        @apply-batch="applyManagerBatch"
        @retry-history="retryHistoryLoad"
        @focus-manager-clip="managerSelectedId = $event"
        @toggle-manager-clip-selection="toggleManagerClipFromControl"
        @manager-row-click="handleManagerRowClick"
        @manager-row-keydown="handleManagerRowKeydown"
        @edit-snippet="openSnippetEditor"
        @copy-clip="copyClip"
        @pin-clip="pinClip($event, 'manager')"
        @delete-clip="deleteClip($event, 'manager')"
        @load-more="loadMoreNativeHistory"
        @manager-search-element="setManagerSearchElement"
        @library-content-element="setLibraryContentElement"
        @back-button-element="setLibraryBackButton"
        @clear-history-element="setClearHistoryTrigger"
      >
        <template #settings>
          <SettingsPanel
            v-model:launch-at-startup="launchAtStartup"
            v-model:theme="theme"
            v-model:locale="locale"
            v-model:hide-during-sharing="hideDuringSharing"
            v-model:ocr-enabled="ocrEnabled"
            v-model:elevated-paste-enabled="elevatedPasteEnabled"
            v-model:auto-check-updates="autoCheckUpdates"
            v-model:single-click-paste="singleClickPaste"
            :native-runtime="nativeRuntime"
            :native-settings-ready="nativeSettingsReady"
            :global-shortcut="globalShortcut"
            :global-shortcut-available="globalShortcutAvailable"
            :shortcut-recording="shortcutRecording"
            :shortcut-apply-in-flight="shortcutApplyInFlight"
            :shortcut-conflict-message="shortcutConflictMessage"
            :history-state="historyState"
            :retention-select-value="retentionSelectValue"
            :custom-retention-days="customRetentionDays"
            :retention-change-in-flight="retentionChangeInFlight"
            :excluded-apps-count="excludedApps.length"
            :storage-stats="storageStats"
            :history-health="historyHealth"
            :prepared-restore="preparedRestore"
            :busy-storage-operation="busyStorageOperation"
            :storage-status-message="storageStatusMessage"
            :current-version="currentVersion"
            :update-status="updateStatus"
            :update-progress="updateProgress"
            :update-state="updateState"
            :update-failure-phase="updateFailurePhase"
            :update-busy="updateBusy"
            :update-status-text="updateStatusText"
            :t="t"
            @open-clipboard="selectLibrarySection(lastManagerSection)"
            @toggle-theme="toggleTheme"
            @start-shortcut-recording="startShortcutRecording"
            @cancel-shortcut-recording="cancelShortcutRecording()"
            @retention-change="requestRetentionChange"
            @open-sensitive-apps="openSensitiveApps"
            @backup="createHistoryBackup"
            @prepare-restore="prepareHistoryRestore"
            @commit-restore="commitHistoryRestore"
            @discard-restore="discardHistoryRestore"
            @compact="compactHistoryDatabase"
            @open-data-directory="openHistoryDataDirectory"
            @refresh-storage="refreshHistoryStorage"
            @check-update="runUpdateCheck(true)"
            @install-update="installAvailableUpdate"
            @retry-update="retryFailedUpdate"
            @open-releases="openOfficialReleases"
          />
        </template>
      </LibraryManager>
    </Transition>

    <Transition name="context-menu">
      <ClipContextMenu
        v-if="clipContextMenu && contextMenuClip"
        :key="`${clipContextMenu.surface}-${clipContextMenu.clipId}-${clipContextMenu.x}-${clipContextMenu.y}`"
        :clip="contextMenuClip"
        :surface="clipContextMenu.surface"
        :locale="locale"
        :x="clipContextMenu.x"
        :y="clipContextMenu.y"
        :paste-disabled="pasteInFlight"
        @close="closeClipContextMenu"
        @action="runContextAction"
        @preview="runContextPreview"
      />
    </Transition>

    <Transition name="modal">
      <SnippetEditor
        v-if="snippetDraft"
        :key="snippetEditorKey"
        :locale="locale"
        :model-value="snippetDraft"
        :collections="collections"
        :busy="managerOperationBusy"
        :error-message="snippetError"
        @update:model-value="updateSnippetDraft"
        @save="saveSnippet"
        @cancel="closeSnippetEditor"
      />
    </Transition>

    <Transition name="modal">
      <ConfirmDialog
        v-if="collectionDeleteTarget"
        test-id="manager-collection-delete-confirmation"
        title-id="manager-collection-delete-title"
        description-id="manager-collection-delete-description"
        :title="t('managerDeleteCollectionTitle')"
        :description="t('managerDeleteCollectionDescription', { name: collectionDeleteTarget.name })"
        :cancel-label="t('cancel')"
        :confirm-label="t('managerDeleteCollectionConfirm')"
        cancel-test-id="manager-cancel-delete-collection"
        confirm-test-id="manager-confirm-delete-collection"
        role="alertdialog"
        :busy="managerOperationBusy"
        :error-message="collectionError"
        error-test-id="manager-collection-delete-error"
        @cancel="closeDeleteCollection"
        @confirm="confirmDeleteCollection"
        @keydown="trapModalFocus"
      />
    </Transition>

    <Transition name="modal">
      <ConfirmDialog
        v-if="permanentSnippetDeleteTarget"
        test-id="manager-permanent-delete-confirmation"
        title-id="manager-permanent-delete-title"
        description-id="manager-permanent-delete-description"
        :title="t('managerPermanentDeleteTitle')"
        :description="t('managerPermanentDeleteDescription', { title: permanentSnippetDeleteTarget.title })"
        :cancel-label="t('cancel')"
        :confirm-label="t('managerConfirmDelete')"
        cancel-test-id="manager-cancel-delete-permanent"
        confirm-test-id="manager-confirm-delete-permanent"
        role="alertdialog"
        :busy="managerOperationBusy"
        :error-message="permanentSnippetDeleteError"
        error-test-id="manager-permanent-delete-error"
        @cancel="closeDeletePermanentSnippet"
        @confirm="confirmDeletePermanentSnippet"
        @keydown="trapModalFocus"
      />
    </Transition>

    <Transition name="modal">
      <div v-if="sensitiveAppsOpen" class="settings-modal-backdrop" @click.self="closeSensitiveApps">
        <section data-testid="sensitive-apps-dialog" class="settings-modal" role="dialog" aria-modal="true" aria-labelledby="sensitive-apps-title" aria-describedby="sensitive-apps-description" @keydown="trapModalFocus">
          <header>
            <div><ShieldCheck :size="19" /><span><strong id="sensitive-apps-title">{{ t('excludeSensitiveApps') }}</strong><small id="sensitive-apps-description">{{ t('sensitiveAppsDescription') }}</small></span></div>
            <button class="icon-button" type="button" :aria-label="t('closeSensitiveApps')" @click="closeSensitiveApps"><X :size="17" /></button>
          </header>
          <div class="sensitive-app-list">
            <div v-for="app in excludedApps" :key="app" class="sensitive-app-row">
              <span class="app-dot neutral">{{ sourceInitial(app) }}</span><strong>{{ app }}</strong>
              <button type="button" :aria-label="t('removeSensitiveApp', { app })" @click="removeSensitiveApp(app)"><X :size="15" /></button>
            </div>
            <p v-if="excludedApps.length === 0" class="sensitive-empty">{{ t('noSensitiveApps') }}</p>
          </div>
          <form class="sensitive-app-form" @submit.prevent="addSensitiveApp">
            <input ref="sensitiveAppInput" data-testid="sensitive-app-input" v-model="sensitiveAppDraft" type="text" autocomplete="off" :aria-label="t('sensitiveAppName')" :placeholder="t('sensitiveAppPlaceholder')" @compositionstart="sensitiveAppComposing = true" @compositionend="sensitiveAppComposing = false" @compositioncancel="sensitiveAppComposing = false" @blur="sensitiveAppComposing = false" />
            <button data-testid="add-sensitive-app" class="primary-button" type="submit" :disabled="!canAddSensitiveApp" @click.prevent="addSensitiveApp">{{ t('add') }}</button>
          </form>
          <div v-if="excludedAppSuggestions.length" class="sensitive-app-suggestions" role="group" :aria-label="t('sourceAppSuggestions')">
            <button v-for="app in excludedAppSuggestions" :key="app" class="filter-chip" type="button" data-testid="exclude-source-suggestion" @click="addSuggestedSourceApp(app)">{{ app }}</button>
          </div>
          <p class="settings-modal-note">{{ t('sensitiveAppsNote') }}</p>
        </section>
      </div>
    </Transition>

    <Transition name="modal">
      <ConfirmDialog
        v-if="clearHistoryOpen"
        test-id="clear-history-dialog"
        title-id="clear-history-title"
        description-id="clear-history-description"
        :title="t('clearHistoryTitle')"
        :description="ordinaryClearDescription"
        :cancel-label="t('cancel')"
        :confirm-label="t('confirmClear')"
        cancel-test-id="cancel-clear-history"
        confirm-test-id="confirm-clear-history"
        :busy="managerOperationBusy"
        :error-message="clearHistoryError"
        error-test-id="clear-history-error"
        @cancel="closeClearHistory"
        @confirm="confirmClearHistory"
        @keydown="trapModalFocus"
      />
    </Transition>

    <Transition name="modal">
      <ConfirmDialog
        v-if="pendingRetentionChange"
        test-id="retention-change-dialog"
        title-id="retention-change-title"
        description-id="retention-change-description"
        :title="t('retentionChangeTitle')"
        :description="pendingRetentionChange.removedCount === null
          ? t('retentionChangeNativeDescription', { period: retentionPeriodLabel(pendingRetentionChange.value) })
          : t('retentionChangeDescription', { count: pendingRetentionChange.removedCount, period: retentionPeriodLabel(pendingRetentionChange.value) })"
        :cancel-label="t('cancel')"
        :confirm-label="t('confirmRetentionChange')"
        cancel-test-id="cancel-retention-change"
        confirm-test-id="confirm-retention-change"
        :busy="retentionChangeInFlight"
        :error-message="retentionChangeError"
        error-test-id="retention-change-error"
        @cancel="closeRetentionChange"
        @confirm="confirmRetentionChange"
        @keydown="trapModalFocus"
      />
    </Transition>

    <Transition name="toast">
      <aside v-if="lastRemoved && !modalOverlayOpen" class="undo-toast" role="status">
        <span><Check :size="16" />{{ t('deletedOne') }}</span>
        <button ref="undoButton" data-testid="undo-delete" type="button" @click="undoDelete">{{ t('undo') }}</button>
      </aside>
    </Transition>

    <Transition name="update-notice">
      <aside
        v-if="updateNoticeVisible && updateStatus?.updateAvailable && !modalOverlayOpen"
        data-testid="update-notice"
        class="update-notice"
        :class="{ busy: updateBusy, error: updateState === 'error' }"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <span class="update-notice-icon" aria-hidden="true"><Download :size="18" /></span>
        <span class="update-notice-copy">
          <strong>{{ updateStatusText }}</strong>
          <small v-if="updateStatus.assetSize">{{ formatUpdateSize(updateStatus.assetSize) }}</small>
        </span>
        <span class="update-notice-actions">
          <button data-testid="update-notice-dismiss" class="update-notice-dismiss" type="button" :aria-label="t('dismissUpdate')" @click="hideUpdateNotice"><X :size="15" /></button>
          <button
            v-if="updateState !== 'error' && updateStatus.automaticInstallAvailable"
            data-testid="update-notice-install"
            class="update-notice-install"
            type="button"
            :disabled="updateBusy"
            @click="installAvailableUpdate"
          >
            <Download :size="14" />{{ updateBusy ? updateStatusText : t('downloadInstall') }}
          </button>
          <button v-if="updateState === 'error' && updateFailurePhase === 'download'" data-testid="update-notice-retry" class="update-notice-install" type="button" :disabled="updateBusy" @click="retryFailedUpdate"><RefreshCw :size="14" />{{ t('retryUpdate') }}</button>
          <button v-if="updateState === 'error'" data-testid="update-notice-open-releases" class="update-notice-install" type="button" @click="openOfficialReleases">{{ t('openReleases') }}</button>
        </span>
        <span v-if="updateProgress && updateBusy" class="update-notice-progress" aria-hidden="true"><span :style="{ width: `${updateProgress.percent}%` }"></span></span>
      </aside>
    </Transition>

    <Transition name="toast">
      <aside
        v-if="toastMessage"
        class="feedback-toast"
        :class="{
          'with-undo': lastRemoved && !modalOverlayOpen,
          'is-urgent': toastUrgent,
          'with-update-notice': updateNoticeVisible && updateStatus?.updateAvailable && !modalOverlayOpen,
        }"
        :role="toastUrgent ? 'alert' : 'status'"
        :aria-live="toastUrgent ? 'assertive' : 'polite'"
        aria-atomic="true"
      >
        {{ toastMessage }}
      </aside>
    </Transition>

    <Transition name="modal">
      <OnboardingDialog
        v-if="onboardingStep >= 0"
        ref="onboardingDialog"
        :step="onboardingStep"
        :steps="onboardingSteps"
        :current-step="currentOnboardingStep"
        :global-shortcut="globalShortcut"
        :sample-busy="onboardingSampleBusy"
        :native-runtime="nativeRuntime"
        :history-ready="historyState === 'ready'"
        :locale="locale"
        :relative-time-now="relativeTimeNow"
        :t="t"
        @skip="finishOnboarding"
        @next="advanceOnboarding"
        @add-sample="finishOnboardingWithSample"
        @keydown="trapModalFocus"
      />
    </Transition>
  </div>
</template>
