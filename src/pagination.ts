/**
 * pagination.ts — Shared opaque cursor pagination and bounded content slicing (#53).
 *
 * Cursors are opaque base64url-encoded JSON payloads carrying the query
 * fingerprint, sort order, 1-based page, 0-based offset, and snapshot
 * `updated_at` ceiling captured on page 1. A cursor issued for one query or
 * workspace is refused if passed to another.
 */
import { createHash } from 'node:crypto'
import { ToolInputError } from './errors.js'

export const PAGE_CURSOR_VERSION = 1 as const
export const DEFAULT_GET_OBJECT_MAX_CHARS = 20_000
export const MAX_GET_OBJECT_MAX_CHARS = 200_000
export const MAX_GET_OBJECT_OFFSET = 10_000_000
export const GET_OBJECT_FIELDS = ['metadata', 'properties', 'content'] as const
export type GetObjectField = (typeof GET_OBJECT_FIELDS)[number]

const MAX_CURSOR_BYTES = 16_384
const MAX_SEEN_IDS = 500
const MAX_BOUNDARY_KEY_PARTS = 32
const MAX_BOUNDARY_KEY_STRING_LEN = 2_048

export type CursorBoundaryValue = string | number | boolean | null
export type CursorBoundaryKey = CursorBoundaryValue[]

export type PageCursorPayload = {
  v: 1
  /** Short hash of tool + workspace + query parameters (excluding cursor/limit). */
  q: string
  /** 1-based page number to read next. */
  p: number
  /** 0-based visible item offset to resume at. */
  o: number
  /** Sort key used by the query (e.g. '-updated_at', 'relevance'). */
  s: string
  /** Snapshot `updated_at` ceiling captured on page 1, or null when undated. */
  u: string | null
  /** Optional `updated_at` of the last emitted item for keyset resume. */
  lu?: string | null
  /** Optional item IDs already emitted at `lu` (or prior snapshot pages) to avoid boundary duplicates/skips. */
  seen?: string[]
  /** Optional keyset boundary tuple of the last emitted item for deterministic snapshot resume. */
  k?: CursorBoundaryKey
}

function isValidCursorBoundaryValue(value: unknown): value is CursorBoundaryValue {
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= MAX_BOUNDARY_KEY_STRING_LEN
  return false
}

function isValidCursorBoundaryKey(value: unknown): value is CursorBoundaryKey {
  return Array.isArray(value)
    && value.length >= 1
    && value.length <= MAX_BOUNDARY_KEY_PARTS
    && value.every(isValidCursorBoundaryValue)
}

export function queryFingerprint(
  tool: string,
  workspaceId: string,
  params: Record<string, unknown> = {},
): string {
  const entries = Object.keys(params)
    .filter((key) => key !== 'cursor' && key !== 'limit' && params[key] !== undefined)
    .sort()
    .map((key) => [key, params[key]])
  return createHash('sha256')
    .update(JSON.stringify([tool, workspaceId, entries]))
    .digest('hex')
    .slice(0, 16)
}

export function encodePageCursor(payload: Omit<PageCursorPayload, 'v'>): string {
  const full: PageCursorPayload = { v: PAGE_CURSOR_VERSION, ...payload }
  return Buffer.from(JSON.stringify(full), 'utf8').toString('base64url')
}

export function decodePageCursor(
  raw: unknown,
  expectedFingerprint: string,
  expectedSort: string,
): PageCursorPayload | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_CURSOR_BYTES) return null
  try {
    const parsed = JSON.parse(Buffer.from(trimmed, 'base64url').toString('utf8')) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (parsed['v'] !== PAGE_CURSOR_VERSION) return null
    if (parsed['q'] !== expectedFingerprint) return null
    if (parsed['s'] !== expectedSort) return null
    const p = parsed['p']
    const o = parsed['o']
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 1) return null
    if (typeof o !== 'number' || !Number.isInteger(o) || o < 0) return null
    const u = parsed['u']
    if (u !== null && (typeof u !== 'string' || !u)) return null
    const lu = parsed['lu']
    if (lu !== undefined && lu !== null && typeof lu !== 'string') return null
    const seen = parsed['seen']
    if (
      seen !== undefined
      && (!Array.isArray(seen) || seen.length > MAX_SEEN_IDS || !seen.every((id) => typeof id === 'string' && id.length > 0))
    ) {
      return null
    }
    const k = parsed['k']
    if (k !== undefined && !isValidCursorBoundaryKey(k)) {
      return null
    }
    return {
      v: PAGE_CURSOR_VERSION,
      q: expectedFingerprint,
      p,
      o,
      s: expectedSort,
      u,
      ...(lu !== undefined ? { lu } : {}),
      ...(seen !== undefined ? { seen } : {}),
      ...(k !== undefined ? { k } : {}),
    }
  } catch {
    return null
  }
}

/** Compare two ISO timestamps; falls back to lexical order if unparseable. */
export function compareIsoTimestamps(
  left: string | null | undefined,
  right: string | null | undefined,
): number {
  if (!left && !right) return 0
  if (!left) return -1
  if (!right) return 1
  const a = Date.parse(left)
  const b = Date.parse(right)
  if (Number.isFinite(a) && Number.isFinite(b)) {
    return a === b ? 0 : a < b ? -1 : 1
  }
  return left.localeCompare(right)
}

export function maxIsoTimestamp(values: readonly (string | null | undefined)[]): string | null {
  let latest: string | null = null
  for (const value of values) {
    if (!value) continue
    if (latest === null || compareIsoTimestamps(value, latest) > 0) latest = value
  }
  return latest
}

export type PaginatedSlice<T> = {
  items: T[]
  nextCursor: string | null
  remaining: number
  total: number
  snapshotUpdatedAt: string | null
}

function buildBoundedSeenCursor(
  base: Omit<PageCursorPayload, 'v' | 'seen' | 'k'>,
  seenIds: readonly string[],
): string {
  if (seenIds.length === 0) return encodePageCursor(base)
  let trimmed = seenIds.length > MAX_SEEN_IDS
    ? seenIds.slice(seenIds.length - MAX_SEEN_IDS)
    : [...seenIds]
  while (trimmed.length > 0) {
    const encoded = encodePageCursor({ ...base, seen: trimmed })
    if (encoded.length <= MAX_CURSOR_BYTES) return encoded
    trimmed = trimmed.slice(Math.max(1, Math.floor(trimmed.length / 4)))
  }
  return encodePageCursor(base)
}

/**
 * Page through an in-memory ordered result list using a snapshot `updated_at`
 * ceiling and a stable keyset boundary (or emitted-ID anchor) so edits or
 * deletions to already-emitted records never skip unchanged items on later pages.
 */
export function paginateSnapshotItems<T>(
  items: readonly T[],
  options: {
    limit: number
    cursor: PageCursorPayload | null
    fingerprint: string
    sort: string
    getUpdatedAt: (item: T) => string | null | undefined
    /** Stable unique identifier per item for boundary resume without mutable offsets. */
    getId?: (item: T) => string
    /** Keyset boundary tuple matching the item's sort order (paired with `compareBoundary`). */
    getBoundaryKey?: (item: T) => CursorBoundaryKey
    /** Optional validator for a decoded `cursor.k` tuple before comparing it against items. */
    isValidBoundaryKey?: (boundary: CursorBoundaryKey) => boolean
    /** Compare an item against a saved boundary key (> 0 means strictly after). */
    compareBoundary?: (item: T, boundary: CursorBoundaryKey) => number
  },
): PaginatedSlice<T> {
  const snapshotUpdatedAt = options.cursor
    ? options.cursor.u
    : maxIsoTimestamp(items.map(options.getUpdatedAt))

  const eligible = options.cursor && snapshotUpdatedAt !== null
    ? items.filter((item) => {
        const updatedAt = options.getUpdatedAt(item)
        return !updatedAt || compareIsoTimestamps(updatedAt, snapshotUpdatedAt) <= 0
      })
    : [...items]

  let afterBoundary: T[]
  if (!options.cursor) {
    afterBoundary = eligible
  } else if (options.compareBoundary && options.cursor.k) {
    if (options.isValidBoundaryKey && !options.isValidBoundaryKey(options.cursor.k)) {
      throw new ToolInputError('cursor is invalid or does not match this query')
    }
    const boundary = options.cursor.k
    afterBoundary = eligible.filter((item) => options.compareBoundary!(item, boundary) > 0)
  } else if (options.getId && options.cursor.seen && options.cursor.seen.length > 0) {
    const seenList = options.cursor.seen
    const seenSet = new Set(seenList)
    const indexById = new Map<string, number>()
    eligible.forEach((item, index) => {
      const id = options.getId!(item)
      if (id && !indexById.has(id)) indexById.set(id, index)
    })
    let anchorIndex = -1
    for (let i = seenList.length - 1; i >= 0; i -= 1) {
      const idx = indexById.get(seenList[i]!)
      if (idx !== undefined) {
        anchorIndex = idx
        break
      }
    }
    if (anchorIndex >= 0) {
      afterBoundary = eligible.slice(anchorIndex + 1).filter((item) => !seenSet.has(options.getId!(item)))
    } else if (seenList.length >= options.cursor.o) {
      afterBoundary = eligible.filter((item) => !seenSet.has(options.getId!(item)))
    } else {
      afterBoundary = eligible.slice(options.cursor.o).filter((item) => !seenSet.has(options.getId!(item)))
    }
  } else {
    afterBoundary = eligible.slice(options.cursor.o)
  }

  const pageNumber = options.cursor?.p ?? 1
  const page = afterBoundary.slice(0, options.limit)
  const nextOffset = (options.cursor?.o ?? 0) + page.length
  const remaining = Math.max(0, afterBoundary.length - page.length)

  let nextCursor: string | null = null
  if (remaining > 0 && page.length > 0) {
    const basePayload = {
      q: options.fingerprint,
      p: pageNumber + 1,
      o: nextOffset,
      s: options.sort,
      u: snapshotUpdatedAt,
    }
    if (options.getBoundaryKey) {
      const key = options.getBoundaryKey(page[page.length - 1]!)
      if (isValidCursorBoundaryKey(key)) {
        const encoded = encodePageCursor({ ...basePayload, k: key })
        if (encoded.length <= MAX_CURSOR_BYTES) {
          nextCursor = encoded
        }
      }
    }
    if (nextCursor === null && options.getId) {
      const pageIds = page.map(options.getId).filter((id) => id.length > 0)
      const seenIds = [...new Set([...(options.cursor?.seen ?? []), ...pageIds])]
      nextCursor = buildBoundedSeenCursor(basePayload, seenIds)
    }
    if (nextCursor === null) {
      nextCursor = encodePageCursor(basePayload)
    }
  }

  return {
    items: page,
    nextCursor,
    remaining,
    total: eligible.length,
    snapshotUpdatedAt,
  }
}

export type GetObjectFieldsResult =
  | { ok: true; fields: Set<GetObjectField>; explicit: boolean }
  | { ok: false; message: string }

export function parseGetObjectFields(raw: unknown): GetObjectFieldsResult {
  if (raw === undefined) {
    return { ok: true, fields: new Set<GetObjectField>(GET_OBJECT_FIELDS), explicit: false }
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, message: 'fields must be a non-empty array containing any of: metadata, properties, content' }
  }
  const fields = new Set<GetObjectField>()
  for (const entry of raw) {
    if (typeof entry !== 'string' || !(GET_OBJECT_FIELDS as readonly string[]).includes(entry)) {
      return { ok: false, message: 'fields entries must be one of: metadata, properties, content' }
    }
    fields.add(entry as GetObjectField)
  }
  return { ok: true, fields, explicit: true }
}

const BLOCK_SEPARATOR_TYPES = new Set(['paragraph', 'heading', 'codeBlock', 'blockquote', 'listItem', 'taskItem', 'tableRow'])
const CELL_SEPARATOR_TYPES = new Set(['tableCell', 'tableHeader'])

function collectInlineText(node: unknown): string {
  const parts: string[] = []
  const stack: Array<{ value: unknown; separator?: string }> = [{ value: node }]
  while (stack.length > 0) {
    const entry = stack.pop()!
    if (entry.separator !== undefined) {
      if (parts.length > 0) parts.push(entry.separator)
      continue
    }
    const current = entry.value
    if (!current || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push({ value: current[i] })
      continue
    }
    const record = current as Record<string, unknown>
    if (record['type'] === 'hardBreak') {
      parts.push('\n')
      continue
    }
    if (typeof record['text'] === 'string') {
      parts.push(record['text'])
    }
    const children = record['content']
    if (Array.isArray(children)) {
      for (let i = children.length - 1; i >= 0; i -= 1) {
        const child = children[i]
        stack.push({ value: child })
        if (i > 0 && child && typeof child === 'object' && !Array.isArray(child)) {
          const childType = (child as Record<string, unknown>)['type']
          if (typeof childType === 'string') {
            if (CELL_SEPARATOR_TYPES.has(childType)) stack.push({ value: null, separator: ' | ' })
            else if (BLOCK_SEPARATOR_TYPES.has(childType)) stack.push({ value: null, separator: '\n' })
          }
        }
      }
    }
  }
  return parts.join('')
}

function formatTopLevelBlock(node: unknown): string {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return ''
  const record = node as Record<string, unknown>
  const type = typeof record['type'] === 'string' ? record['type'] : ''
  if (type === 'heading') {
    const rawLevel = (record['attrs'] as Record<string, unknown> | undefined)?.['level']
    const level = typeof rawLevel === 'number' && Number.isInteger(rawLevel)
      ? Math.max(1, Math.min(6, rawLevel))
      : 1
    const text = collectInlineText(record).trim()
    return text ? `${'#'.repeat(level)} ${text}` : ''
  }
  if (type === 'bulletList' || type === 'orderedList' || type === 'taskList') {
    const items = Array.isArray(record['content']) ? record['content'] : []
    const lines: string[] = []
    items.forEach((item, index) => {
      const text = collectInlineText(item).trim()
      if (!text) return
      if (type === 'orderedList') lines.push(`${index + 1}. ${text}`)
      else lines.push(`- ${text}`)
    })
    return lines.join('\n')
  }
  if (type === 'blockquote') {
    const inner = collectInlineText(record).trim()
    return inner ? inner.split('\n').map((line) => `> ${line}`).join('\n') : ''
  }
  return collectInlineText(record)
}

function normalizeHeadingName(value: string): string {
  return value.replace(/^#{1,6}\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Extract the section under a matching heading (up to the next heading of the
 * same or higher level). Checks TipTap `heading` nodes first, then Markdown
 * `# Heading` lines in plain text. Returns null when no heading matches.
 */
export function extractSectionFromDoc(
  doc: Record<string, unknown> | null,
  fullText: string,
  sectionQuery: string,
  renderSection?: (document: Record<string, unknown>) => string,
): string | null {
  const wanted = normalizeHeadingName(sectionQuery)
  if (!wanted) return null

  if (doc && Array.isArray(doc['content'])) {
    const blocks = doc['content'] as unknown[]
    const headings: Array<{ index: number; level: number; norm: string }> = []
    blocks.forEach((block, index) => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) return
      const record = block as Record<string, unknown>
      if (record['type'] !== 'heading') return
      const rawLevel = (record['attrs'] as Record<string, unknown> | undefined)?.['level']
      const level = typeof rawLevel === 'number' && Number.isInteger(rawLevel)
        ? Math.max(1, Math.min(6, rawLevel))
        : 1
      headings.push({ index, level, norm: normalizeHeadingName(collectInlineText(record)) })
    })
    const matched = headings.find((heading) => heading.norm === wanted)
      ?? headings.find((heading) => heading.norm.includes(wanted))
    if (matched) {
      let endIndex = blocks.length
      for (const next of headings) {
        if (next.index > matched.index && next.level <= matched.level) {
          endIndex = next.index
          break
        }
      }
      const section = blocks.slice(matched.index, endIndex)
      if (renderSection) return renderSection({ ...doc, content: section })
      return section
        .map(formatTopLevelBlock)
        .filter((part) => part.length > 0)
        .join('\n')
    }
  }

  const lines = fullText.split('\n')
  const mdHeadings: Array<{ index: number; level: number; norm: string }> = []
  lines.forEach((line, index) => {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (match) {
      mdHeadings.push({ index, level: match[1].length, norm: normalizeHeadingName(match[2]) })
    }
  })
  const matchedLine = mdHeadings.find((heading) => heading.norm === wanted)
    ?? mdHeadings.find((heading) => heading.norm.includes(wanted))
  if (!matchedLine) return null
  let endLine = lines.length
  for (const next of mdHeadings) {
    if (next.index > matchedLine.index && next.level <= matchedLine.level) {
      endLine = next.index
      break
    }
  }
  return lines.slice(matchedLine.index, endLine).join('\n').trim()
}

export function sliceBoundedText(
  text: string,
  options: { maxChars: number; offset: number },
): { content: string; totalChars: number; truncated: boolean; nextOffset: number | null } {
  const totalChars = text.length
  const start = Math.min(Math.max(0, options.offset), totalChars)
  const content = text.slice(start, start + options.maxChars)
  const end = start + content.length
  const truncated = end < totalChars
  return {
    content,
    totalChars,
    truncated,
    nextOffset: truncated ? end : null,
  }
}

export function formatCursorFooter(
  nextCursor: string | null | undefined,
  remaining?: number,
): string | null {
  if (!nextCursor) return null
  if (typeof remaining === 'number' && remaining > 0) {
    return `… ${remaining} more (use cursor ${nextCursor})`
  }
  return `… more available (use cursor ${nextCursor})`
}

export function formatTruncationFooter(
  shownChars: number,
  totalChars: number,
  nextOffset: number,
): string {
  return `… truncated (${shownChars} of ${totalChars} chars, use offset ${nextOffset})`
}
