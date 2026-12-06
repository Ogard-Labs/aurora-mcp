/**
 * visualAuthoring — validation, sanitization, normalization, and atomic patch
 * helpers for Aurora's structured visual objects (`artifact`, `presentation`,
 * and `canvas`) aligned with ADR-46 and AuroraCloud's server-side validation
 * (`apps/api/src/lib/structuredContentValidation.ts`).
 */

import { randomBytes } from 'node:crypto'
import {
  ARTIFACT_RUNTIME_LIBS,
  ARTIFACT_THEME_MODES,
  ARTIFACT_TIERS,
  MAX_ARTIFACT_CSS_CHARS,
  MAX_ARTIFACT_FRAMES,
  MAX_ARTIFACT_HTML_CHARS,
  MAX_ARTIFACT_SAVED_STATE_BYTES,
  MAX_ARTIFACT_SCRIPT_CHARS,
  MAX_PRESENTATION_CUSTOM_CSS_CHARS,
  MAX_PRESENTATION_CUSTOM_HTML_CHARS,
  MAX_PRESENTATION_SLIDES,
  PRESENTATION_LAYOUTS,
  PRESENTATION_THEMES,
  type ArtifactRuntimeLib,
  type ArtifactThemeMode,
  type ArtifactTier,
  type PresentationLayout,
  type PresentationTheme,
} from './auroraContract.js'
import { ToolInputError } from './errors.js'

const ARTIFACT_TIER_SET = new Set<string>(ARTIFACT_TIERS)
const ARTIFACT_THEME_MODE_SET = new Set<string>(ARTIFACT_THEME_MODES)
const ARTIFACT_RUNTIME_LIB_SET = new Set<string>(ARTIFACT_RUNTIME_LIBS)
const PRESENTATION_LAYOUT_SET = new Set<string>(PRESENTATION_LAYOUTS)
const PRESENTATION_THEME_SET = new Set<string>(PRESENTATION_THEMES)
const CHART_KINDS = new Set(['bar', 'line', 'area', 'pie', 'scatter', 'kpi'])
const DIAGRAM_KINDS = new Set(['mermaid', 'svg'])
const CANVAS_CARD_TYPES = new Set(['text', 'object', 'image'])

const MAX_ARTIFACT_DATA_BINDINGS = 12
const MAX_ARTIFACT_ASSET_IDS = 64
const MAX_CANVAS_CARDS = 200
const MAX_CANVAS_EDGES = 300
const MAX_CANVAS_FRAMES = 50
const MIN_AUTOPLAY_SECONDS = 2
const MAX_AUTOPLAY_SECONDS = 300
const DEFAULT_AUTOPLAY_SECONDS = 8

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function shortId(prefix: string): string {
  return `${prefix}-${randomBytes(5).toString('hex')}`
}

function isAsciiTagNameChar(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 45
}

function isTagDelimiter(code: number): boolean {
  return code === 62 || code === 47 || code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

/** Find the closing `>` of an HTML tag starting at `<`, respecting quoted attributes. */
function findTagEnd(html: string, start: number): number {
  let quote = 0
  for (let i = start + 1; i < html.length; i += 1) {
    const ch = html.charCodeAt(i)
    if (quote !== 0) {
      if (ch === quote) quote = 0
      continue
    }
    if (ch === 34 || ch === 39) {
      quote = ch
      continue
    }
    if (ch === 62) return i
  }
  return -1
}

function readTagName(html: string, start: number): { name: string; end: number } | null {
  let i = start
  while (i < html.length && isAsciiTagNameChar(html.charCodeAt(i))) i += 1
  if (i === start) return null
  if (i < html.length && !isTagDelimiter(html.charCodeAt(i))) return null
  return { name: html.slice(start, i).toLowerCase(), end: i }
}

/** Match any HTML5 `</script...>` closing tag (including trailing whitespace/attributes before `>`). */
function findScriptBlockEnd(html: string, from: number): number {
  let i = from
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) return html.length
    if (html.charCodeAt(lt + 1) === 47) {
      const tag = readTagName(html, lt + 2)
      if (tag?.name === 'script') {
        const closeGt = html.indexOf('>', tag.end)
        return closeGt < 0 ? html.length : closeGt + 1
      }
    }
    i = lt + 1
  }
  return html.length
}

function hasRefreshHttpEquiv(tagBody: string): boolean {
  let i = 0
  const len = tagBody.length
  while (i < len) {
    while (i < len && isTagDelimiter(tagBody.charCodeAt(i))) i += 1
    const nameStart = i
    while (i < len && !isTagDelimiter(tagBody.charCodeAt(i)) && tagBody.charCodeAt(i) !== 61) i += 1
    const attrName = tagBody.slice(nameStart, i).toLowerCase()
    while (i < len && isTagDelimiter(tagBody.charCodeAt(i))) i += 1
    let attrValue = ''
    if (i < len && tagBody.charCodeAt(i) === 61) {
      i += 1
      while (i < len && isTagDelimiter(tagBody.charCodeAt(i))) i += 1
      if (i < len && (tagBody.charCodeAt(i) === 34 || tagBody.charCodeAt(i) === 39)) {
        const quote = tagBody.charCodeAt(i)
        i += 1
        const valStart = i
        while (i < len && tagBody.charCodeAt(i) !== quote) i += 1
        attrValue = tagBody.slice(valStart, i)
        if (i < len) i += 1
      } else {
        const valStart = i
        while (i < len && !isTagDelimiter(tagBody.charCodeAt(i))) i += 1
        attrValue = tagBody.slice(valStart, i)
      }
    }
    if (attrName === 'http-equiv' && attrValue.trim().toLowerCase() === 'refresh') {
      return true
    }
  }
  return false
}

function stripForbiddenHtmlOnce(
  html: string,
  options: { scripts: boolean; navTags: boolean; strayClosingScripts: boolean },
): string {
  let out = ''
  let cursor = 0
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break
    if (html.charCodeAt(lt + 1) === 47) {
      if (options.strayClosingScripts) {
        const closing = readTagName(html, lt + 2)
        if (closing?.name === 'script') {
          out += html.slice(cursor, lt)
          const gt = html.indexOf('>', closing.end)
          cursor = gt < 0 ? html.length : gt + 1
          i = cursor
          continue
        }
      }
      i = lt + 1
      continue
    }
    const tag = readTagName(html, lt + 1)
    if (!tag) {
      i = lt + 1
      continue
    }
    if (options.scripts && tag.name === 'script') {
      out += html.slice(cursor, lt)
      const openEnd = findTagEnd(html, lt)
      cursor = openEnd < 0 ? html.length : findScriptBlockEnd(html, openEnd + 1)
      i = cursor
      continue
    }
    if (options.navTags && tag.name === 'base') {
      out += html.slice(cursor, lt)
      const tagEnd = findTagEnd(html, lt)
      cursor = tagEnd < 0 ? html.length : tagEnd + 1
      i = cursor
      continue
    }
    if (options.navTags && tag.name === 'meta') {
      const tagEnd = findTagEnd(html, lt)
      const body = html.slice(tag.end, tagEnd < 0 ? html.length : tagEnd)
      if (hasRefreshHttpEquiv(body)) {
        out += html.slice(cursor, lt)
        cursor = tagEnd < 0 ? html.length : tagEnd + 1
        i = cursor
        continue
      }
    }
    i = lt + 1
  }
  return cursor === 0 ? html : out + html.slice(cursor)
}

/** Strip forbidden HTML elements to a fixpoint so nested tag-splicing cannot re-form them. */
function stripForbiddenHtml(html: string, options: { scripts: boolean; navTags: boolean }): string {
  let current = html
  while (true) {
    const next = stripForbiddenHtmlOnce(current, { ...options, strayClosingScripts: false })
    if (next === current) break
    current = next
  }
  if (!options.scripts) return current
  while (true) {
    const next = stripForbiddenHtmlOnce(current, { ...options, strayClosingScripts: true })
    if (next === current) return current
    current = next
  }
}

function isSafeImageSrc(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('/api/files/') || trimmed.startsWith('aurora-asset://')) return true
  const schemeMatch = /^([a-zA-Z][a-zA-Z\d+.-]*):/.exec(trimmed)
  if (!schemeMatch) return false
  const scheme = schemeMatch[1]!.toLowerCase()
  return scheme === 'http' || scheme === 'https'
}

// ── Artifacts ────────────────────────────────────────────────────────────────

export type ArtifactViewport = { width: number; height: number }

export type ArtifactFrame = {
  id: string
  title: string
  html: string
  viewport?: ArtifactViewport
}

export type ArtifactDataBinding = {
  query: Record<string, unknown>
  limit?: number
  snapshot?: Array<Record<string, unknown>>
}

export type NormalizedArtifactContent = {
  type: 'artifact'
  version: 1
  tier: ArtifactTier
  kind: string
  themeMode: ArtifactThemeMode
  css: string
  frames: ArtifactFrame[]
  script?: string
  runtimeLibs?: ArtifactRuntimeLib[]
  dataBindings?: Record<string, ArtifactDataBinding>
  savedState?: Record<string, unknown>
  assetIds?: string[]
}

function normalizeViewport(raw: unknown, label: string): ArtifactViewport | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) throw new ToolInputError(`${label}.viewport must be an object with width and height`)
  const width = raw['width']
  const height = raw['height']
  if (
    typeof width !== 'number' || !Number.isFinite(width) || width < 160 || width > 4096
    || typeof height !== 'number' || !Number.isFinite(height) || height < 120 || height > 4096
  ) {
    throw new ToolInputError(`${label}.viewport width and height must be numbers between 160x120 and 4096x4096`)
  }
  return { width: Math.round(width), height: Math.round(height) }
}

function normalizeArtifactFrame(raw: unknown, index: number, tier: ArtifactTier): ArtifactFrame {
  if (!isPlainObject(raw)) throw new ToolInputError(`frames[${index}] must be an object`)
  if (typeof raw['html'] !== 'string') throw new ToolInputError(`frames[${index}].html must be a string`)
  if (raw['html'].length > MAX_ARTIFACT_HTML_CHARS) {
    throw new ToolInputError(`frames[${index}].html exceeds ${MAX_ARTIFACT_HTML_CHARS} characters`)
  }
  const id = typeof raw['id'] === 'string' && raw['id'].trim() ? raw['id'].trim().slice(0, 64) : `frame-${index + 1}`
  const title = typeof raw['title'] === 'string' && raw['title'].trim() ? raw['title'].trim().slice(0, 120) : `Frame ${index + 1}`
  const html = stripForbiddenHtml(raw['html'], { scripts: tier === 'static-design', navTags: true })
  const viewport = normalizeViewport(raw['viewport'], `frames[${index}]`)
  return { id, title, html, ...(viewport ? { viewport } : {}) }
}

function normalizeArtifactDataBindings(raw: unknown): Record<string, ArtifactDataBinding> | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) throw new ToolInputError('data_bindings must be a plain object')
  const entries = Object.entries(raw)
  if (entries.length > MAX_ARTIFACT_DATA_BINDINGS) {
    throw new ToolInputError(`data_bindings supports at most ${MAX_ARTIFACT_DATA_BINDINGS} bindings`)
  }
  if (entries.length === 0) return undefined
  const out: Record<string, ArtifactDataBinding> = {}
  for (const [key, value] of entries) {
    const cleanKey = key.trim()
    if (!cleanKey || cleanKey.length > 64) throw new ToolInputError('data_bindings keys must be 1-64 characters')
    if (!isPlainObject(value) || !isPlainObject(value['query'])) {
      throw new ToolInputError(`data_bindings.${cleanKey} must be an object with a query object`)
    }
    const binding: ArtifactDataBinding = { query: { ...value['query'] } }
    if (value['limit'] !== undefined) {
      if (typeof value['limit'] !== 'number' || !Number.isFinite(value['limit']) || value['limit'] < 1 || value['limit'] > 200) {
        throw new ToolInputError(`data_bindings.${cleanKey}.limit must be an integer between 1 and 200`)
      }
      binding.limit = Math.round(value['limit'])
    }
    if (Array.isArray(value['snapshot'])) {
      binding.snapshot = value['snapshot'].filter(isPlainObject).slice(0, 200)
    }
    out[cleanKey] = binding
  }
  return out
}

function normalizeArtifactAssetIds(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === 'string')) {
    throw new ToolInputError('asset_ids must be an array of strings')
  }
  const unique = [...new Set(raw.map((item) => item.trim()).filter(Boolean))]
  if (unique.length > MAX_ARTIFACT_ASSET_IDS) {
    throw new ToolInputError(`asset_ids supports at most ${MAX_ARTIFACT_ASSET_IDS} entries`)
  }
  return unique.length > 0 ? unique : undefined
}

export function buildArtifactContent(input: Record<string, unknown>): NormalizedArtifactContent {
  const tierRaw = input['tier'] ?? 'static-design'
  if (typeof tierRaw !== 'string' || !ARTIFACT_TIER_SET.has(tierRaw)) {
    throw new ToolInputError(`tier must be one of: ${ARTIFACT_TIERS.join(', ')}`)
  }
  const tier = tierRaw as ArtifactTier

  const themeModeRaw = input['theme_mode'] ?? input['themeMode'] ?? 'aurora'
  if (typeof themeModeRaw !== 'string' || !ARTIFACT_THEME_MODE_SET.has(themeModeRaw)) {
    throw new ToolInputError(`theme_mode must be one of: ${ARTIFACT_THEME_MODES.join(', ')}`)
  }
  const themeMode = themeModeRaw as ArtifactThemeMode

  const kindRaw = input['kind']
  if (kindRaw !== undefined && typeof kindRaw !== 'string') {
    throw new ToolInputError('kind must be a string')
  }
  const kind = (typeof kindRaw === 'string' && kindRaw.trim()
    ? kindRaw.trim().slice(0, 64)
    : tier === 'running-design' ? 'tool' : 'infographic')

  const cssRaw = input['css'] ?? ''
  if (typeof cssRaw !== 'string') throw new ToolInputError('css must be a string')
  if (cssRaw.length > MAX_ARTIFACT_CSS_CHARS) {
    throw new ToolInputError(`css exceeds ${MAX_ARTIFACT_CSS_CHARS} characters`)
  }

  const scriptRaw = input['script']
  if (scriptRaw !== undefined && scriptRaw !== null && typeof scriptRaw !== 'string') {
    throw new ToolInputError('script must be a string')
  }
  if (typeof scriptRaw === 'string' && scriptRaw.length > MAX_ARTIFACT_SCRIPT_CHARS) {
    throw new ToolInputError(`script exceeds ${MAX_ARTIFACT_SCRIPT_CHARS} characters`)
  }
  if (tier === 'static-design' && typeof scriptRaw === 'string' && scriptRaw.trim().length > 0) {
    throw new ToolInputError('script is only supported when tier is "running-design"')
  }

  const runtimeLibsRaw = input['runtime_libs'] ?? input['runtimeLibs']
  let runtimeLibs: ArtifactRuntimeLib[] | undefined
  if (runtimeLibsRaw !== undefined && runtimeLibsRaw !== null) {
    if (!Array.isArray(runtimeLibsRaw) || runtimeLibsRaw.some((lib) => typeof lib !== 'string' || !ARTIFACT_RUNTIME_LIB_SET.has(lib))) {
      throw new ToolInputError(`runtime_libs must contain only supported libraries (${ARTIFACT_RUNTIME_LIBS.join(', ')})`)
    }
    const deduped = [...new Set(runtimeLibsRaw)] as ArtifactRuntimeLib[]
    if (deduped.length > 0) runtimeLibs = deduped
  }

  const savedStateRaw = input['saved_state'] ?? input['savedState']
  let savedState: Record<string, unknown> | undefined
  if (savedStateRaw !== undefined && savedStateRaw !== null) {
    if (!isPlainObject(savedStateRaw)) {
      throw new ToolInputError('saved_state must be a plain JSON object')
    }
    const bytes = Buffer.byteLength(JSON.stringify(savedStateRaw), 'utf8')
    if (bytes > MAX_ARTIFACT_SAVED_STATE_BYTES) {
      throw new ToolInputError(`saved_state exceeds ${MAX_ARTIFACT_SAVED_STATE_BYTES} bytes`)
    }
    savedState = { ...savedStateRaw }
  }

  const framesRaw = input['frames']
  if (!Array.isArray(framesRaw) || framesRaw.length === 0) {
    throw new ToolInputError('frames must be a non-empty array of frame objects')
  }
  if (framesRaw.length > MAX_ARTIFACT_FRAMES) {
    throw new ToolInputError(`frames supports at most ${MAX_ARTIFACT_FRAMES} frames`)
  }
  const seenIds = new Set<string>()
  const frames = framesRaw.map((frame, index) => {
    const normalized = normalizeArtifactFrame(frame, index, tier)
    let frameId = normalized.id
    let suffix = 2
    while (seenIds.has(frameId)) {
      frameId = `${normalized.id}-${suffix}`
      suffix += 1
    }
    seenIds.add(frameId)
    return { ...normalized, id: frameId }
  })

  const dataBindings = normalizeArtifactDataBindings(input['data_bindings'] ?? input['dataBindings'])
  const assetIds = normalizeArtifactAssetIds(input['asset_ids'] ?? input['assetIds'])

  const result: NormalizedArtifactContent = {
    type: 'artifact',
    version: 1,
    tier,
    kind,
    themeMode,
    css: cssRaw,
    frames,
  }
  if (tier === 'running-design' && typeof scriptRaw === 'string' && scriptRaw.trim().length > 0) {
    result.script = scriptRaw
  }
  if (runtimeLibs) result.runtimeLibs = runtimeLibs
  if (dataBindings) result.dataBindings = dataBindings
  if (savedState) result.savedState = savedState
  if (assetIds) result.assetIds = assetIds
  return result
}

export function applyArtifactPatch(
  existingRaw: Record<string, unknown>,
  patch: Record<string, unknown>,
): { content: NormalizedArtifactContent; changedFields: string[] } {
  const base = buildArtifactContent(existingRaw)
  const changedFields: string[] = []

  const next: Record<string, unknown> = {
    tier: base.tier,
    kind: base.kind,
    themeMode: base.themeMode,
    css: base.css,
    frames: base.frames.map((frame) => ({ ...frame })),
    ...(base.script !== undefined ? { script: base.script } : {}),
    ...(base.runtimeLibs !== undefined ? { runtimeLibs: [...base.runtimeLibs] } : {}),
    ...(base.dataBindings !== undefined ? { dataBindings: { ...base.dataBindings } } : {}),
    ...(base.savedState !== undefined ? { savedState: { ...base.savedState } } : {}),
    ...(base.assetIds !== undefined ? { assetIds: [...base.assetIds] } : {}),
  }

  if (Object.hasOwn(patch, 'tier')) {
    next['tier'] = patch['tier']
    if (patch['tier'] === 'static-design' && !Object.hasOwn(patch, 'script')) {
      delete next['script']
    }
    changedFields.push('tier')
  }
  if (Object.hasOwn(patch, 'kind')) {
    next['kind'] = patch['kind']
    changedFields.push('kind')
  }
  if (Object.hasOwn(patch, 'theme_mode') || Object.hasOwn(patch, 'themeMode')) {
    next['themeMode'] = patch['theme_mode'] ?? patch['themeMode']
    changedFields.push('theme_mode')
  }
  if (Object.hasOwn(patch, 'css')) {
    next['css'] = patch['css']
    changedFields.push('css')
  }
  if (Object.hasOwn(patch, 'script')) {
    const rawScript = patch['script']
    if (rawScript === null || rawScript === '') delete next['script']
    else next['script'] = rawScript
    changedFields.push('script')
  }
  if (Object.hasOwn(patch, 'runtime_libs') || Object.hasOwn(patch, 'runtimeLibs')) {
    next['runtimeLibs'] = patch['runtime_libs'] ?? patch['runtimeLibs']
    changedFields.push('runtime_libs')
  }
  if (Object.hasOwn(patch, 'saved_state') || Object.hasOwn(patch, 'savedState')) {
    next['savedState'] = patch['saved_state'] ?? patch['savedState']
    changedFields.push('saved_state')
  }
  if (Object.hasOwn(patch, 'data_bindings') || Object.hasOwn(patch, 'dataBindings')) {
    next['dataBindings'] = patch['data_bindings'] ?? patch['dataBindings']
    changedFields.push('data_bindings')
  }
  if (Object.hasOwn(patch, 'asset_ids') || Object.hasOwn(patch, 'assetIds')) {
    next['assetIds'] = patch['asset_ids'] ?? patch['assetIds']
    changedFields.push('asset_ids')
  }

  let frames = [...base.frames]
  let framesTouched = false

  if (Object.hasOwn(patch, 'frames')) {
    if (!Array.isArray(patch['frames'])) throw new ToolInputError('frames must be an array')
    next['frames'] = patch['frames']
    framesTouched = true
  } else {
    if (Object.hasOwn(patch, 'remove_frame_ids')) {
      const removeRaw = patch['remove_frame_ids']
      if (!Array.isArray(removeRaw) || !removeRaw.every((id) => typeof id === 'string' && id.trim())) {
        throw new ToolInputError('remove_frame_ids must be an array of non-empty frame IDs')
      }
      const removeSet = new Set(removeRaw.map((id) => id.trim()))
      for (const id of removeSet) {
        if (!frames.some((frame) => frame.id === id)) {
          throw new ToolInputError(`Frame "${id}" not found`)
        }
      }
      frames = frames.filter((frame) => !removeSet.has(frame.id))
      framesTouched = true
    }

    if (Object.hasOwn(patch, 'upsert_frames')) {
      const upsertRaw = patch['upsert_frames']
      if (!Array.isArray(upsertRaw)) throw new ToolInputError('upsert_frames must be an array')
      const targetTier = (typeof next['tier'] === 'string' && ARTIFACT_TIER_SET.has(next['tier'])
        ? next['tier']
        : base.tier) as ArtifactTier
      for (let i = 0; i < upsertRaw.length; i += 1) {
        const entry = upsertRaw[i]
        if (!isPlainObject(entry)) throw new ToolInputError(`upsert_frames[${i}] must be an object`)
        const id = typeof entry['id'] === 'string' && entry['id'].trim() ? entry['id'].trim() : ''
        const existingIndex = id ? frames.findIndex((frame) => frame.id === id) : -1
        if (existingIndex >= 0) {
          const prev = frames[existingIndex]!
          const merged = normalizeArtifactFrame(
            {
              ...prev,
              ...entry,
              id: prev.id,
              title: entry['title'] ?? prev.title,
              html: entry['html'] ?? prev.html,
            },
            existingIndex,
            targetTier,
          )
          frames[existingIndex] = merged
        } else {
          frames.push(normalizeArtifactFrame(entry, frames.length, targetTier))
        }
      }
      framesTouched = true
    }

    if (framesTouched) {
      if (frames.length === 0) throw new ToolInputError('An artifact must keep at least one frame')
      next['frames'] = frames
    }
  }

  if (framesTouched) changedFields.push('frames')

  return {
    content: buildArtifactContent(next),
    changedFields,
  }
}

// ── Presentations ────────────────────────────────────────────────────────────

export type NormalizedPresentationSlide = {
  id: string
  layout: PresentationLayout
  title?: string
  subtitle?: string
  body?: string
  bullets?: string[]
  left?: { heading?: string; body?: string; bullets?: string[] }
  right?: { heading?: string; body?: string; bullets?: string[] }
  image?: { src: string; alt?: string; caption?: string }
  chart?: Record<string, unknown>
  table?: { headers: string[]; rows: string[][] }
  diagram?: { kind: 'mermaid' | 'svg'; source: string; caption?: string }
  kpis?: Array<{ label: string; value: string; delta?: string }>
  timeline?: Array<{ date: string; title: string; detail?: string }>
  customHtml?: { html: string; css?: string }
  notes?: string
}

export type NormalizedPresentationContent = {
  type: 'presentation'
  theme: PresentationTheme
  slides: NormalizedPresentationSlide[]
  autoplay: { enabled: boolean; secondsPerSlide: number; loop: boolean }
}

function readOptionalText(value: unknown, field: string, maxLength = 4000): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ToolInputError(`${field} must be a string`)
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, maxLength)
}

function normalizeBullets(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new ToolInputError(`${field} must be an array of strings`)
  }
  const items = value.map((entry) => entry.trim()).filter(Boolean).slice(0, 12)
  return items.length > 0 ? items : undefined
}

function normalizeColumn(value: unknown, field: string): { heading?: string; body?: string; bullets?: string[] } | undefined {
  if (value === undefined || value === null) return undefined
  if (!isPlainObject(value)) throw new ToolInputError(`${field} must be an object`)
  const heading = readOptionalText(value['heading'], `${field}.heading`, 200)
  const body = readOptionalText(value['body'], `${field}.body`, 2000)
  const bullets = normalizeBullets(value['bullets'], `${field}.bullets`)
  if (!heading && !body && !bullets) return undefined
  return {
    ...(heading ? { heading } : {}),
    ...(body ? { body } : {}),
    ...(bullets ? { bullets } : {}),
  }
}

function normalizeSlide(raw: unknown, index: number): NormalizedPresentationSlide {
  if (!isPlainObject(raw)) throw new ToolInputError(`slides[${index}] must be an object`)
  const layoutRaw = raw['layout'] ?? 'title-body'
  if (typeof layoutRaw !== 'string' || !PRESENTATION_LAYOUT_SET.has(layoutRaw)) {
    throw new ToolInputError(`slides[${index}].layout must be one of: ${PRESENTATION_LAYOUTS.join(', ')}`)
  }
  const id = typeof raw['id'] === 'string' && raw['id'].trim() ? raw['id'].trim().slice(0, 64) : shortId('slide')
  const slide: NormalizedPresentationSlide = {
    id,
    layout: layoutRaw as PresentationLayout,
  }

  const title = readOptionalText(raw['title'], `slides[${index}].title`, 240)
  const subtitle = readOptionalText(raw['subtitle'], `slides[${index}].subtitle`, 400)
  const body = readOptionalText(raw['body'], `slides[${index}].body`, 6000)
  const bullets = normalizeBullets(raw['bullets'], `slides[${index}].bullets`)
  const left = normalizeColumn(raw['left'], `slides[${index}].left`)
  const right = normalizeColumn(raw['right'], `slides[${index}].right`)
  const notes = readOptionalText(raw['notes'], `slides[${index}].notes`, 4000)

  if (title) slide.title = title
  if (subtitle) slide.subtitle = subtitle
  if (body) slide.body = body
  if (bullets) slide.bullets = bullets
  if (left) slide.left = left
  if (right) slide.right = right
  if (notes) slide.notes = notes

  if (raw['image'] !== undefined && raw['image'] !== null) {
    if (!isPlainObject(raw['image']) || typeof raw['image']['src'] !== 'string' || !isSafeImageSrc(raw['image']['src'])) {
      throw new ToolInputError(`slides[${index}].image.src must be an http(s), /api/files/, or aurora-asset:// URL`)
    }
    const alt = readOptionalText(raw['image']['alt'], `slides[${index}].image.alt`, 300)
    const caption = readOptionalText(raw['image']['caption'], `slides[${index}].image.caption`, 300)
    slide.image = {
      src: raw['image']['src'].trim(),
      ...(alt ? { alt } : {}),
      ...(caption ? { caption } : {}),
    }
  }

  if (raw['chart'] !== undefined && raw['chart'] !== null) {
    if (!isPlainObject(raw['chart'])) throw new ToolInputError(`slides[${index}].chart must be an object`)
    const kind = typeof raw['chart']['kind'] === 'string' ? raw['chart']['kind'] : 'bar'
    if (!CHART_KINDS.has(kind)) {
      throw new ToolInputError(`slides[${index}].chart.kind must be one of: ${[...CHART_KINDS].join(', ')}`)
    }
    const data = Array.isArray(raw['chart']['data']) ? raw['chart']['data'] : []
    slide.chart = {
      ...raw['chart'],
      kind,
      data,
    }
  }

  if (raw['table'] !== undefined && raw['table'] !== null) {
    if (!isPlainObject(raw['table'])) throw new ToolInputError(`slides[${index}].table must be an object`)
    const headers = Array.isArray(raw['table']['headers'])
      ? raw['table']['headers'].map((cell) => String(cell).trim())
      : []
    const rows = Array.isArray(raw['table']['rows'])
      ? raw['table']['rows']
        .filter((row): row is unknown[] => Array.isArray(row))
        .map((row) => row.map((cell) => String(cell).trim()))
      : []
    slide.table = { headers, rows }
  }

  if (raw['diagram'] !== undefined && raw['diagram'] !== null) {
    if (!isPlainObject(raw['diagram'])) throw new ToolInputError(`slides[${index}].diagram must be an object`)
    const kind = raw['diagram']['kind']
    if (typeof kind !== 'string' || !DIAGRAM_KINDS.has(kind)) {
      throw new ToolInputError(`slides[${index}].diagram.kind must be mermaid or svg`)
    }
    if (typeof raw['diagram']['source'] !== 'string' || !raw['diagram']['source'].trim()) {
      throw new ToolInputError(`slides[${index}].diagram.source must be a non-empty string`)
    }
    const caption = readOptionalText(raw['diagram']['caption'], `slides[${index}].diagram.caption`, 300)
    slide.diagram = {
      kind: kind as 'mermaid' | 'svg',
      source: raw['diagram']['source'],
      ...(caption ? { caption } : {}),
    }
  }

  if (raw['kpis'] !== undefined && raw['kpis'] !== null) {
    if (!Array.isArray(raw['kpis'])) throw new ToolInputError(`slides[${index}].kpis must be an array`)
    const kpis = raw['kpis'].map((entry, kpiIndex) => {
      if (!isPlainObject(entry)) throw new ToolInputError(`slides[${index}].kpis[${kpiIndex}] must be an object`)
      const label = readOptionalText(entry['label'], `slides[${index}].kpis[${kpiIndex}].label`, 120)
      const value = readOptionalText(entry['value'], `slides[${index}].kpis[${kpiIndex}].value`, 120)
      if (!label || !value) throw new ToolInputError(`slides[${index}].kpis[${kpiIndex}] requires label and value`)
      const delta = readOptionalText(entry['delta'], `slides[${index}].kpis[${kpiIndex}].delta`, 80)
      return { label, value, ...(delta ? { delta } : {}) }
    })
    if (kpis.length > 0) slide.kpis = kpis
  }

  if (raw['timeline'] !== undefined && raw['timeline'] !== null) {
    if (!Array.isArray(raw['timeline'])) throw new ToolInputError(`slides[${index}].timeline must be an array`)
    const timeline = raw['timeline'].map((entry, itemIndex) => {
      if (!isPlainObject(entry)) throw new ToolInputError(`slides[${index}].timeline[${itemIndex}] must be an object`)
      const date = readOptionalText(entry['date'], `slides[${index}].timeline[${itemIndex}].date`, 80) ?? ''
      const itemTitle = readOptionalText(entry['title'], `slides[${index}].timeline[${itemIndex}].title`, 160)
      if (!itemTitle) throw new ToolInputError(`slides[${index}].timeline[${itemIndex}] requires title`)
      const detail = readOptionalText(entry['detail'], `slides[${index}].timeline[${itemIndex}].detail`, 400)
      return { date, title: itemTitle, ...(detail ? { detail } : {}) }
    })
    if (timeline.length > 0) slide.timeline = timeline
  }

  const customHtmlRaw = raw['customHtml'] ?? raw['custom_html']
  if (customHtmlRaw !== undefined && customHtmlRaw !== null) {
    if (!isPlainObject(customHtmlRaw) || typeof customHtmlRaw['html'] !== 'string') {
      throw new ToolInputError(`slides[${index}].customHtml must be an object with a string html field`)
    }
    if (customHtmlRaw['html'].length > MAX_PRESENTATION_CUSTOM_HTML_CHARS) {
      throw new ToolInputError(`slides[${index}].customHtml.html exceeds ${MAX_PRESENTATION_CUSTOM_HTML_CHARS} characters`)
    }
    let css: string | undefined
    if (customHtmlRaw['css'] !== undefined && customHtmlRaw['css'] !== null) {
      if (typeof customHtmlRaw['css'] !== 'string') {
        throw new ToolInputError(`slides[${index}].customHtml.css must be a string`)
      }
      if (customHtmlRaw['css'].length > MAX_PRESENTATION_CUSTOM_CSS_CHARS) {
        throw new ToolInputError(`slides[${index}].customHtml.css exceeds ${MAX_PRESENTATION_CUSTOM_CSS_CHARS} characters`)
      }
      if (customHtmlRaw['css'].trim()) css = customHtmlRaw['css']
    }
    slide.customHtml = {
      html: stripForbiddenHtml(customHtmlRaw['html'], { scripts: true, navTags: true }),
      ...(css !== undefined ? { css } : {}),
    }
  }

  return slide
}

function normalizeAutoplay(raw: unknown): { enabled: boolean; secondsPerSlide: number; loop: boolean } {
  const value = isPlainObject(raw) ? raw : {}
  const rawSeconds = value['secondsPerSlide'] ?? value['seconds_per_slide']
  const seconds = typeof rawSeconds === 'number' && Number.isFinite(rawSeconds)
    ? Math.min(Math.max(Math.round(rawSeconds), MIN_AUTOPLAY_SECONDS), MAX_AUTOPLAY_SECONDS)
    : DEFAULT_AUTOPLAY_SECONDS
  return {
    enabled: value['enabled'] === true,
    secondsPerSlide: seconds,
    loop: value['loop'] === true,
  }
}

export function buildPresentationContent(
  input: Record<string, unknown>,
  options: { allowEmptySlides?: boolean } = {},
): NormalizedPresentationContent {
  const themeRaw = input['theme'] ?? 'aurora'
  if (typeof themeRaw !== 'string' || !PRESENTATION_THEME_SET.has(themeRaw)) {
    throw new ToolInputError(`theme must be one of: ${PRESENTATION_THEMES.join(', ')}`)
  }
  const slidesRaw = input['slides']
  if (!Array.isArray(slidesRaw)) {
    throw new ToolInputError('slides must be an array of slide objects')
  }
  if (!options.allowEmptySlides && slidesRaw.length === 0) {
    throw new ToolInputError('slides must contain at least one slide')
  }
  if (slidesRaw.length > MAX_PRESENTATION_SLIDES) {
    throw new ToolInputError(`Presentation supports at most ${MAX_PRESENTATION_SLIDES} slides`)
  }
  const seen = new Set<string>()
  const slides = slidesRaw.map((raw, index) => {
    const slide = normalizeSlide(raw, index)
    if (seen.has(slide.id)) slide.id = shortId('slide')
    seen.add(slide.id)
    return slide
  })
  return {
    type: 'presentation',
    theme: themeRaw as PresentationTheme,
    slides,
    autoplay: normalizeAutoplay(input['autoplay']),
  }
}

function clampPosition(position: unknown, length: number): number {
  if (typeof position !== 'number' || !Number.isFinite(position)) return length
  return Math.min(Math.max(Math.round(position), 0), length)
}

export function applyPresentationOperations(
  existingRaw: Record<string, unknown>,
  operationsRaw: unknown,
): { content: NormalizedPresentationContent; applied: string[] } {
  if (!Array.isArray(operationsRaw) || operationsRaw.length === 0) {
    throw new ToolInputError('operations must be a non-empty array')
  }
  const next = buildPresentationContent(
    {
      theme: existingRaw['theme'] ?? 'aurora',
      slides: Array.isArray(existingRaw['slides']) ? existingRaw['slides'] : [],
      autoplay: existingRaw['autoplay'],
    },
    { allowEmptySlides: true },
  )
  const applied: string[] = []

  for (let i = 0; i < operationsRaw.length; i += 1) {
    const opObj = operationsRaw[i]
    if (!isPlainObject(opObj) || typeof opObj['op'] !== 'string') {
      throw new ToolInputError(`operations[${i}] must be an object with a string op`)
    }
    const op = opObj['op']
    switch (op) {
      case 'set_theme': {
        const theme = opObj['theme']
        if (typeof theme !== 'string' || !PRESENTATION_THEME_SET.has(theme)) {
          throw new ToolInputError(`operations[${i}].theme must be one of: ${PRESENTATION_THEMES.join(', ')}`)
        }
        next.theme = theme as PresentationTheme
        applied.push('set_theme')
        break
      }
      case 'set_autoplay': {
        next.autoplay = normalizeAutoplay({
          enabled: opObj['enabled'] ?? next.autoplay.enabled,
          secondsPerSlide: opObj['seconds_per_slide'] ?? opObj['secondsPerSlide'] ?? next.autoplay.secondsPerSlide,
          loop: opObj['loop'] ?? next.autoplay.loop,
        })
        applied.push('set_autoplay')
        break
      }
      case 'add_slide': {
        if (next.slides.length >= MAX_PRESENTATION_SLIDES) {
          throw new ToolInputError(`A presentation holds at most ${MAX_PRESENTATION_SLIDES} slides`)
        }
        const slide = normalizeSlide(opObj['slide'], next.slides.length)
        if (next.slides.some((existing) => existing.id === slide.id)) {
          slide.id = shortId('slide')
        }
        next.slides.splice(clampPosition(opObj['position'], next.slides.length), 0, slide)
        applied.push('add_slide')
        break
      }
      case 'update_slide': {
        const slideId = typeof opObj['slide_id'] === 'string' ? opObj['slide_id'].trim() : ''
        const index = next.slides.findIndex((slide) => slide.id === slideId)
        if (index < 0) throw new ToolInputError(`Slide "${slideId}" not found`)
        if (!isPlainObject(opObj['slide'])) throw new ToolInputError(`operations[${i}].slide must be an object`)
        next.slides[index] = normalizeSlide(
          { ...next.slides[index], ...opObj['slide'], id: next.slides[index]!.id },
          index,
        )
        applied.push('update_slide')
        break
      }
      case 'remove_slide': {
        const slideId = typeof opObj['slide_id'] === 'string' ? opObj['slide_id'].trim() : ''
        const index = next.slides.findIndex((slide) => slide.id === slideId)
        if (index < 0) throw new ToolInputError(`Slide "${slideId}" not found`)
        next.slides.splice(index, 1)
        applied.push('remove_slide')
        break
      }
      case 'move_slide': {
        const slideId = typeof opObj['slide_id'] === 'string' ? opObj['slide_id'].trim() : ''
        const index = next.slides.findIndex((slide) => slide.id === slideId)
        if (index < 0) throw new ToolInputError(`Slide "${slideId}" not found`)
        if (typeof opObj['position'] !== 'number' || !Number.isFinite(opObj['position'])) {
          throw new ToolInputError(`operations[${i}].position must be a finite number`)
        }
        const [moved] = next.slides.splice(index, 1)
        next.slides.splice(clampPosition(opObj['position'], next.slides.length), 0, moved!)
        applied.push('move_slide')
        break
      }
      default:
        throw new ToolInputError(`Unknown presentation operation: ${op}`)
    }
  }

  return { content: next, applied }
}

// ── Canvas ───────────────────────────────────────────────────────────────────

export type NormalizedCanvasCard = {
  id: string
  type: 'text' | 'object' | 'image'
  x: number
  y: number
  w: number
  h: number
  text?: string
  color?: string
  objectId?: string
  objectTitle?: string
  src?: string
}

export type NormalizedCanvasEdge = {
  id: string
  fromCard: string
  toCard: string
  fromSide?: string
  toSide?: string
  label?: string
  color?: string
  style?: string
  arrowMode?: string
  strokeWidth?: number
}

export type NormalizedCanvasFrame = {
  id: string
  title: string
  x: number
  y: number
  w: number
  h: number
  color?: string
}

export type NormalizedCanvasContent = {
  cards: NormalizedCanvasCard[]
  edges: NormalizedCanvasEdge[]
  frames: NormalizedCanvasFrame[]
}

export function buildCanvasContent(input: Record<string, unknown>): NormalizedCanvasContent {
  const cardsRaw = input['cards'] ?? []
  if (!Array.isArray(cardsRaw)) throw new ToolInputError('cards must be an array')
  if (cardsRaw.length > MAX_CANVAS_CARDS) {
    throw new ToolInputError(`Canvas supports at most ${MAX_CANVAS_CARDS} cards`)
  }
  const edgesRaw = input['edges'] ?? []
  if (!Array.isArray(edgesRaw)) throw new ToolInputError('edges must be an array')
  if (edgesRaw.length > MAX_CANVAS_EDGES) {
    throw new ToolInputError(`Canvas supports at most ${MAX_CANVAS_EDGES} edges`)
  }
  const framesRaw = input['frames'] ?? []
  if (!Array.isArray(framesRaw)) throw new ToolInputError('frames must be an array')
  if (framesRaw.length > MAX_CANVAS_FRAMES) {
    throw new ToolInputError(`Canvas supports at most ${MAX_CANVAS_FRAMES} frames`)
  }

  const seenCardIds = new Set<string>()
  const cards: NormalizedCanvasCard[] = cardsRaw.map((entry, index) => {
    if (!isPlainObject(entry)) throw new ToolInputError(`cards[${index}] must be an object`)
    const typeRaw = entry['type'] ?? 'text'
    if (typeof typeRaw !== 'string' || !CANVAS_CARD_TYPES.has(typeRaw)) {
      throw new ToolInputError(`cards[${index}].type must be one of: text, object, image`)
    }
    let id = typeof entry['id'] === 'string' && entry['id'].trim() ? entry['id'].trim().slice(0, 64) : `card-${index + 1}`
    let suffix = 2
    while (seenCardIds.has(id)) {
      id = `${id}-${suffix}`
      suffix += 1
    }
    seenCardIds.add(id)

    const col = index % 3
    const row = Math.floor(index / 3)
    const x = typeof entry['x'] === 'number' && Number.isFinite(entry['x']) ? Math.round(entry['x']) : col * 360
    const y = typeof entry['y'] === 'number' && Number.isFinite(entry['y']) ? Math.round(entry['y']) : row * 240
    const wRaw = entry['w'] ?? entry['width']
    const hRaw = entry['h'] ?? entry['height']
    const w = typeof wRaw === 'number' && Number.isFinite(wRaw) ? Math.max(80, Math.round(wRaw)) : 300
    const h = typeof hRaw === 'number' && Number.isFinite(hRaw) ? Math.max(60, Math.round(hRaw)) : 180

    const card: NormalizedCanvasCard = { id, type: typeRaw as 'text' | 'object' | 'image', x, y, w, h }
    if (typeof entry['text'] === 'string') card.text = entry['text']
    if (typeof entry['color'] === 'string' && entry['color'].trim()) card.color = entry['color'].trim()
    const objectId = entry['objectId'] ?? entry['object_id']
    const objectTitle = entry['objectTitle'] ?? entry['object_title']
    if (typeof objectId === 'string' && objectId.trim()) card.objectId = objectId.trim()
    if (typeof objectTitle === 'string' && objectTitle.trim()) card.objectTitle = objectTitle.trim()
    if (typeRaw === 'image') {
      if (typeof entry['src'] !== 'string' || !isSafeImageSrc(entry['src'])) {
        throw new ToolInputError(`cards[${index}].src must be an http(s), /api/files/, or aurora-asset:// URL`)
      }
      card.src = entry['src'].trim()
    }
    return card
  })

  const cardById = new Map(cards.map((card) => [card.id, card]))

  const edges: NormalizedCanvasEdge[] = edgesRaw.map((entry, index) => {
    if (!isPlainObject(entry)) throw new ToolInputError(`edges[${index}] must be an object`)
    const fromCard = typeof (entry['fromCard'] ?? entry['from_card']) === 'string'
      ? String(entry['fromCard'] ?? entry['from_card']).trim()
      : ''
    const toCard = typeof (entry['toCard'] ?? entry['to_card']) === 'string'
      ? String(entry['toCard'] ?? entry['to_card']).trim()
      : ''
    if (!fromCard || !toCard) throw new ToolInputError(`edges[${index}] requires fromCard and toCard`)
    if (!cardById.has(fromCard)) throw new ToolInputError(`edges[${index}].fromCard "${fromCard}" does not match any card`)
    if (!cardById.has(toCard)) throw new ToolInputError(`edges[${index}].toCard "${toCard}" does not match any card`)

    const edge: NormalizedCanvasEdge = {
      id: typeof entry['id'] === 'string' && entry['id'].trim() ? entry['id'].trim().slice(0, 64) : `edge-${index + 1}`,
      fromCard,
      toCard,
    }
    const fromSide = entry['fromSide'] ?? entry['from_side']
    const toSide = entry['toSide'] ?? entry['to_side']
    if (typeof fromSide === 'string' && fromSide.trim()) edge.fromSide = fromSide.trim()
    if (typeof toSide === 'string' && toSide.trim()) edge.toSide = toSide.trim()
    if (typeof entry['label'] === 'string' && entry['label'].trim()) edge.label = entry['label'].trim()
    if (typeof entry['color'] === 'string' && entry['color'].trim()) edge.color = entry['color'].trim()
    if (typeof entry['style'] === 'string' && entry['style'].trim()) edge.style = entry['style'].trim()
    const arrowMode = entry['arrowMode'] ?? entry['arrow_mode']
    if (typeof arrowMode === 'string' && arrowMode.trim()) edge.arrowMode = arrowMode.trim()
    const strokeWidth = entry['strokeWidth'] ?? entry['stroke_width']
    if (typeof strokeWidth === 'number' && Number.isFinite(strokeWidth) && strokeWidth > 0) {
      edge.strokeWidth = Math.min(12, Math.max(1, strokeWidth))
    }
    return edge
  })

  const frames: NormalizedCanvasFrame[] = framesRaw.map((entry, index) => {
    if (!isPlainObject(entry)) throw new ToolInputError(`frames[${index}] must be an object`)
    const title = typeof entry['title'] === 'string' && entry['title'].trim() ? entry['title'].trim().slice(0, 120) : `Group ${index + 1}`
    const cardIdsRaw = entry['cardIds'] ?? entry['card_ids']
    const memberCards = Array.isArray(cardIdsRaw)
      ? cardIdsRaw.map((id) => cardById.get(String(id).trim())).filter((card): card is NormalizedCanvasCard => Boolean(card))
      : []

    let x = typeof entry['x'] === 'number' && Number.isFinite(entry['x']) ? Math.round(entry['x']) : undefined
    let y = typeof entry['y'] === 'number' && Number.isFinite(entry['y']) ? Math.round(entry['y']) : undefined
    let w = typeof (entry['w'] ?? entry['width']) === 'number' && Number.isFinite(Number(entry['w'] ?? entry['width']))
      ? Math.max(120, Math.round(Number(entry['w'] ?? entry['width'])))
      : undefined
    let h = typeof (entry['h'] ?? entry['height']) === 'number' && Number.isFinite(Number(entry['h'] ?? entry['height']))
      ? Math.max(100, Math.round(Number(entry['h'] ?? entry['height'])))
      : undefined

    if (memberCards.length > 0 && (x === undefined || y === undefined || w === undefined || h === undefined)) {
      const pad = 28
      const headerPad = 48
      const minX = Math.min(...memberCards.map((c) => c.x))
      const minY = Math.min(...memberCards.map((c) => c.y))
      const maxX = Math.max(...memberCards.map((c) => c.x + c.w))
      const maxY = Math.max(...memberCards.map((c) => c.y + c.h))
      x ??= minX - pad
      y ??= minY - headerPad
      w ??= Math.max(160, (maxX - minX) + pad * 2)
      h ??= Math.max(120, (maxY - minY) + headerPad + pad)
    }

    const frame: NormalizedCanvasFrame = {
      id: typeof entry['id'] === 'string' && entry['id'].trim() ? entry['id'].trim().slice(0, 64) : `frame-${index + 1}`,
      title,
      x: x ?? index * 420,
      y: y ?? 0,
      w: w ?? 400,
      h: h ?? 300,
    }
    if (typeof entry['color'] === 'string' && entry['color'].trim()) frame.color = entry['color'].trim()
    return frame
  })

  return { cards, edges, frames }
}
