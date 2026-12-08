<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { AlignLeft, ArrowLeft, Code2, Copy, Download, ExternalLink, FolderOpen, Image as ImageIcon, LayoutList, Link2, QrCode } from 'lucide-vue-next'
import { defaultPasteMode, getClipActions, isClipCopyDisabled, type PasteMode } from '../domain/clipActions'
import type { CodePreviewLanguage } from '../domain/codeLanguage'
import { countTextStats, formatExactTimestamp, formatRelativeTime, type ClipKind, type LoadedClipboardItem } from '../domain/clipboard'
import { isSafeExternalUrl } from '../domain/externalLink'
import type { Locale, MessageKey } from '../i18n'

type Translator = (key: MessageKey, replacements?: Record<string, string | number>) => string
type PreviewSystemAction = 'open-link' | 'reveal-file' | 'save-image'
const CodePreview = defineAsyncComponent(() => import('./CodePreview.vue'))

const props = defineProps<{
  clip: LoadedClipboardItem
  codeLanguage?: CodePreviewLanguage
  qrScanState: 'idle' | 'scanning' | 'complete'
  qrResults: string[]
  pasteInFlight: boolean
  relativeTimeNow: Date
  locale: Locale
  t: Translator
}>()

const emit = defineEmits<{
  close: []
  copy: []
  systemAction: [action: PreviewSystemAction]
  copyRecognizedText: [text: string, sourceApp: string]
  pasteRecognizedText: [text: string]
  openQrLink: [value: string]
  paste: [mode?: PasteMode]
}>()

const secondaryAction = computed(() => {
  if (props.clip.kind === 'link') {
    return {
      id: 'open-link' as const,
      testId: 'preview-open-link',
      label: props.t('openLink'),
      icon: ExternalLink,
      disabled: !isSafeExternalUrl(props.clip.content),
    }
  }
  if (props.clip.kind === 'file') {
    return {
      id: 'reveal-file' as const,
      testId: 'preview-reveal-file',
      label: props.t('revealFile'),
      icon: FolderOpen,
      disabled: !(props.clip.files?.some((file) => file.exists)),
    }
  }
  if (props.clip.kind === 'image') {
    return {
      id: 'save-image' as const,
      testId: 'preview-save-image',
      label: props.t('saveImage'),
      icon: Download,
      disabled: !props.clip.imageUrl,
    }
  }
  return null
})

const CODE_LANGUAGE_LABELS: Readonly<Record<CodePreviewLanguage, string>> = {
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  powershell: 'PowerShell',
  python: 'Python',
  rust: 'Rust',
  sql: 'SQL',
  css: 'CSS',
  xml: 'XML',
  bash: 'Shell',
}

const previewTypeLabel = computed(() => {
  const base = kindLabel(props.clip.kind)
  if (props.clip.kind === 'code' && props.codeLanguage) {
    return `${base} · ${CODE_LANGUAGE_LABELS[props.codeLanguage]}`
  }
  return base
})

const previewStatsLabel = computed(() => {
  if (props.clip.kind === 'file') {
    const count = props.clip.files?.length ?? 0
    return count > 0 ? props.t(count === 1 ? 'previewFile' : 'previewFiles', { count }) : ''
  }
  if (props.clip.kind === 'image') return ''
  const { chars: charCount, lines: lineCount } = countTextStats(props.clip.content)
  if (charCount === 0) return ''
  const chars = props.t(charCount === 1 ? 'previewChar' : 'previewChars', { count: charCount })
  return lineCount > 1
    ? `${chars} · ${props.t(lineCount === 1 ? 'previewLine' : 'previewLines', { count: lineCount })}`
    : chars
})

const exactTimestamp = computed(() => formatExactTimestamp(props.clip.copiedAt, props.locale) || undefined)
function handleCopyButtonSpace(event: KeyboardEvent) {
  if (event.isComposing) event.preventDefault()
  event.stopPropagation()
}

function handlePreservePasteKeydown(event: KeyboardEvent) {
  if (props.pasteInFlight) return
  if (event.isComposing || event.keyCode === 229) return
  if (event.key !== 'Enter' || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) emit('paste', 'plain')
}

const pasteButton = ref<HTMLButtonElement | null>(null)

function kindLabel(kind: ClipKind): string {
  return {
    text: props.t('text'),
    code: props.t('code'),
    link: props.t('link'),
    image: props.t('image'),
    file: props.t('file'),
  }[kind]
}

function kindIcon(kind: ClipKind) {
  return { text: AlignLeft, code: Code2, link: Link2, image: ImageIcon, file: LayoutList }[kind]
}

function focusPrimary() {
  pasteButton.value?.focus()
}

defineExpose({ focusPrimary, primaryButton: () => pasteButton.value })
</script>

<template>
  <section data-testid="preview-panel" :data-preview-clip-id="clip.id" class="preview-panel" :aria-label="t('clipboardPreview')">
    <div class="preview-header">
      <button data-testid="close-preview" class="back-button" type="button" @click="emit('close')"><ArrowLeft :size="17" /> {{ t('backToHistory') }}</button>
      <span v-if="clip.kind === 'image'" class="preview-image-title" :title="exactTimestamp ? `${clip.sourceApp} · ${exactTimestamp}` : clip.sourceApp">{{ clip.title }}<template v-if="clip.dimensions"> · {{ clip.dimensions }}</template></span>
      <span v-else data-testid="preview-type" class="preview-type">{{ previewTypeLabel }}</span>
    </div>
    <div class="preview-body" :class="{ 'image-preview-body': clip.kind === 'image' }">
      <div v-if="clip.kind !== 'image'" class="preview-heading">
        <span class="kind-icon large" :style="{ '--source-color': clip.color }"><component :is="kindIcon(clip.kind)" :size="20" /></span>
        <div><h1>{{ clip.title }}</h1><p>{{ clip.sourceApp }} · <span :title="exactTimestamp">{{ formatRelativeTime(clip.copiedAt, relativeTimeNow, locale) }}</span><template v-if="previewStatsLabel"> · <span data-testid="preview-stats">{{ previewStatsLabel }}</span></template></p></div>
      </div>
      <div v-if="clip.kind !== 'image' && clip.formats?.length" class="format-badges" :aria-label="clip.formats.join(', ')">
        <span v-for="format in clip.formats" :key="format" class="format-badge">{{ format.toUpperCase() }}</span>
      </div>
      <p v-if="clip.kind !== 'image' && clip.omittedFormats?.length" class="format-omission-warning" role="status">{{ t('omittedFormatsWarning', { formats: clip.omittedFormats.map((format) => format.toUpperCase()).join(', ') }) }}</p>
      <div v-if="clip.kind === 'image'" class="image-preview-content">
        <img class="preview-image" :src="clip.imageUrl" :alt="clip.title" />
        <details v-if="clip.ocrStatus === 'completed' && clip.ocrText" data-testid="preview-ocr-text" class="preview-ocr-text">
          <summary><strong>{{ t('ocrRecognizedText') }}</strong></summary>
          <div class="recognized-text-content">
            <p>{{ clip.ocrText }}</p>
            <span class="recognized-text-actions">
              <button data-testid="copy-ocr-text" type="button" @click="emit('copyRecognizedText', clip.ocrText ?? '', clip.sourceApp)"><Copy :size="12" />{{ t('copyOcrText') }}</button>
              <button data-testid="paste-ocr-text" type="button" :disabled="pasteInFlight" @click="emit('pasteRecognizedText', clip.ocrText ?? '')">{{ t('pasteOcrText') }}</button>
            </span>
          </div>
        </details>
        <section v-if="qrScanState !== 'idle'" class="preview-qr" :aria-label="t('qrCode')" aria-live="polite">
          <p v-if="qrScanState === 'scanning'" class="qr-status"><QrCode :size="13" />{{ t('qrRecognizing') }}</p>
          <p v-else-if="qrResults.length === 0" class="qr-status"><QrCode :size="13" />{{ t('qrNotFound') }}</p>
          <div v-else data-testid="preview-qr-results" class="qr-results">
            <strong><QrCode :size="13" />{{ t('qrRecognized', { count: qrResults.length }) }}</strong>
            <article v-for="(result, index) in qrResults" :key="`${index}-${result}`" class="qr-result">
              <p>{{ result }}</p>
              <span class="recognized-text-actions">
                <button :data-testid="`copy-qr-result-${index}`" type="button" @click="emit('copyRecognizedText', result, t('qrCode'))"><Copy :size="12" />{{ t('qrCopy') }}</button>
                <button v-if="isSafeExternalUrl(result)" :data-testid="`open-qr-result-${index}`" type="button" @click="emit('openQrLink', result)"><ExternalLink :size="12" />{{ t('qrOpenLink') }}</button>
              </span>
            </article>
          </div>
        </section>
      </div>
      <CodePreview v-else-if="clip.kind === 'code'" class="preview-code" :code="clip.content" :language="codeLanguage" />
      <ul v-else-if="clip.kind === 'file'" data-testid="preview-file-list" class="preview-file-list">
        <li v-for="file in clip.files" :key="file.path" :data-file-exists="String(file.exists)" :class="{ 'is-missing': !file.exists }">
          <span class="preview-file-name">{{ file.name }}</span><span class="preview-file-status">{{ file.exists ? t('fileAvailable') : t('fileMissing') }}</span><span class="preview-file-path">{{ file.path }}</span>
        </li>
      </ul>
      <p v-else-if="clip.kind === 'link'" class="preview-link">{{ clip.content }}</p>
      <p v-else class="preview-copy">{{ clip.content }}</p>
    </div>
    <div class="preview-actions">
      <template v-if="defaultPasteMode(clip) === 'preserve'">
        <button ref="pasteButton" data-testid="preview-paste-preserve" class="primary-button" type="button" :disabled="pasteInFlight" @click="emit('paste', 'preserve')" @keydown="handlePreservePasteKeydown">{{ t('pastePreserve') }}</button>
        <button data-testid="preview-paste-plain" class="secondary-button" type="button" :disabled="pasteInFlight" @click="emit('paste', 'plain')">{{ t('pastePlain') }}</button>
      </template>
      <button v-else ref="pasteButton" data-testid="preview-paste" class="primary-button" type="button" :disabled="pasteInFlight || getClipActions(clip, 'preview')[0]?.disabled" @click="emit('paste')">{{ t('paste') }}</button>
      <button
        v-if="secondaryAction"
        :data-testid="secondaryAction.testId"
        class="secondary-button"
        type="button"
        :disabled="pasteInFlight || secondaryAction.disabled"
        @click="emit('systemAction', secondaryAction.id)"
        @keydown.space="handleCopyButtonSpace"
      >
        <component :is="secondaryAction.icon" :size="14" />{{ secondaryAction.label }}
      </button>
      <button data-testid="preview-copy" class="secondary-button" type="button" :disabled="pasteInFlight || isClipCopyDisabled(clip)" @click="emit('copy')" @keydown.space="handleCopyButtonSpace">{{ t('copyContent') }}</button>
    </div>
  </section>
</template>
