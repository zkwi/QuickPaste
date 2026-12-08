import type { Component } from 'vue'
import type { ClipboardItem, ClipKind, ClipKindFilter } from '../domain/clipboard'
import type { HighlightSegment } from '../domain/searchHighlight'
import type { Locale, MessageKey } from '../i18n'

export interface QuickClipRowView {
  clip: ClipboardItem
  contentSegments: HighlightSegment[]
  sourceSegments: HighlightSegment[]
  badgeKind: 'ocr' | 'phonetic' | 'ocrStatus' | null
  badgeText: string
  missingFilesLabel: string | null
}

export interface QuickPanelState {
  inert: boolean
  nativeRuntime: boolean
  quitSubscriptionReady: boolean
  captureAvailability: 'starting' | 'available' | 'unavailable'
  capturePaused: boolean
  captureStatusText: string
  targetApp: string | null
  targetAppIcon: string | null
  targetElevated: boolean
  quickPanelPinned: boolean
  singleClickPaste: boolean
  quickPanelPinInFlight: boolean
  nativeSettingsReady: boolean
  theme: 'light' | 'dark'
  windowModeTransitioning: boolean
  windowActionInFlight: boolean
  query: string
  searchLoading: boolean
  quickQueryPending: boolean
  quickSourceFilter: string
  permanentSearch: boolean
  sourceSuggestions: string[]
  sourceSuggestionIndex: number
  activeDescendant?: string
  filters: Array<{ id: ClipKindFilter; label: string }>
  activeFilter: ClipKindFilter
  pinnedCount: number
  onboardingPracticeVisible: boolean
  globalShortcut: string
  previewActive: boolean
  hoverPreviewClip: ClipboardItem | null
  historyState: 'loading' | 'ready' | 'error'
  selectionAnnouncement: string
  visibleItems: ClipboardItem[]
  visibleRows: QuickClipRowView[]
  nativeHistoryTotalCount: number
  selectedId: string
  nativeHistoryNextCursor?: string
  nativeHistoryPageLoading: boolean
  itemsCount: number
  quickEmptyCategory: { icon: Component; title: string; hint: string } | null
  relativeTimeNow: Date
  locale: Locale
}

export interface QuickPanelHelpers {
  t: (key: MessageKey, replacements?: Record<string, string | number>) => string
  kindIcon: (kind: ClipKind) => Component
  clipResultId: (id: string) => string
  directPasteAriaShortcuts: (index: number) => string | undefined
  directPasteLabel: (index: number, modifier?: 'Alt' | 'Ctrl') => string
}
