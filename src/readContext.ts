/**
 * readContext.ts — Backlinks, comments, and saved-view read helpers (#61).
 *
 * Aligns with auroradocs:
 * - `packages/core/src/lib/backlinks.ts` + `apps/api/src/lib/search.ts` (`extractLinkedObjectIds`)
 * - `packages/core/src/lib/comments.ts` + `apps/api/src/routes/collectionSerializers.ts`
 * - `packages/core/src/lib/savedViews.ts`, `savedViewQuery.ts`, `relativeDates.ts`
 *
 * Encrypted values (`__e2ee__`) are always flagged and never shown or matched.
 * Computed properties (`formula` / `rollup`) are never evaluated or leaked from
 * stored shadow rows.
 */
import { createHash } from 'node:crypto'
import {
  E2EE_MARKER,
  RELATIVE_DATE_TOKENS,
  SAVED_VIEW_FILTER_OPERATORS,
  TASK_PROPERTY_KEYS,
  type RelativeDateToken,
  type SavedViewFilterOperator,
} from './auroraContract.js'
import type {
  AuroraCommentRecord,
  AuroraObjectRecord,
  AuroraPropertyRecord,
  AuroraWorkspaceMember,
} from './auroraClient.js'
import type { ObjectTypeSchema } from './customDatabases.js'
import { formatCursorFooter, type CursorBoundaryKey } from './pagination.js'
import { isEncryptedMetadataValue } from './taskStatuses.js'

// ── Backlinks ────────────────────────────────────────────────────────────────

export type McpBacklinkItem = {
  source_id: string
  title: string | null
  snippet: string | null
  deep_link: string
  object_type?: string
  kind?: 'link' | 'relation'
  encrypted?: boolean
}

const OBJECT_HREF_RE = /\/object\/([^/?#]+)/i

function isEncryptedText(value: string | null | undefined): boolean {
  if (!value) return false
  return isEncryptedMetadataValue(value) || value.startsWith('v1:') || value.startsWith('v2:')
}

function nodeLinksToTarget(record: Record<string, unknown>, targetObjectId: string): boolean {
  const attrs = record['attrs'] && typeof record['attrs'] === 'object' && !Array.isArray(record['attrs'])
    ? (record['attrs'] as Record<string, unknown>)
    : null
  if (record['type'] === 'objectLink' && attrs?.['id'] === targetObjectId) return true
  if (record['type'] === 'pageEmbed' && attrs?.['objectId'] === targetObjectId) return true
  if (Array.isArray(record['marks'])) {
    for (const mark of record['marks']) {
      if (!mark || typeof mark !== 'object' || Array.isArray(mark)) continue
      const markRecord = mark as Record<string, unknown>
      if (markRecord['type'] !== 'link') continue
      const markAttrs = markRecord['attrs'] && typeof markRecord['attrs'] === 'object' && !Array.isArray(markRecord['attrs'])
        ? (markRecord['attrs'] as Record<string, unknown>)
        : null
      const href = typeof markAttrs?.['href'] === 'string' ? markAttrs['href'] : ''
      const match = OBJECT_HREF_RE.exec(href)
      if (match?.[1] === targetObjectId) return true
    }
  }
  return false
}

function collectBlockLinkInfo(node: unknown, targetObjectId: string): { hasLink: boolean; text: string } {
  let hasLink = false
  const parts: string[] = []
  const stack: unknown[] = [node]

  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i])
      continue
    }
    const record = current as Record<string, unknown>
    if (nodeLinksToTarget(record, targetObjectId)) hasLink = true
    if (typeof record['text'] === 'string') {
      parts.push(record['text'])
    } else if (record['type'] === 'objectLink' || record['type'] === 'pageEmbed') {
      const attrs = record['attrs'] && typeof record['attrs'] === 'object' && !Array.isArray(record['attrs'])
        ? (record['attrs'] as Record<string, unknown>)
        : null
      const label = typeof attrs?.['title'] === 'string' && attrs['title'].trim()
        ? attrs['title'].trim()
        : typeof attrs?.['label'] === 'string' && attrs['label'].trim()
          ? attrs['label'].trim()
          : null
      if (label) parts.push(label)
    }
    if (Array.isArray(record['content'])) {
      for (let i = record['content'].length - 1; i >= 0; i -= 1) stack.push(record['content'][i])
    }
  }

  return { hasLink, text: parts.join('').replace(/\s+/g, ' ').trim() }
}

/**
 * Extract one short snippet (<= maxChars) from the first block in `doc` that
 * links to or embeds `targetObjectId`. Matches `packages/core/src/lib/backlinks.ts`
 * plus `objectLink` / `pageEmbed` nodes from `apps/api/src/lib/search.ts`.
 */
export function extractBacklinkSnippet(
  doc: unknown,
  targetObjectId: string,
  maxChars = 120,
): { matched: boolean; snippet: string | null } {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { matched: false, snippet: null }
  }
  const root = doc as Record<string, unknown>
  const blocks = Array.isArray(root['content']) ? root['content'] : [root]
  for (const block of blocks) {
    const { hasLink, text } = collectBlockLinkInfo(block, targetObjectId)
    if (!hasLink) continue
    if (!text) return { matched: true, snippet: null }
    const snippet = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
    return { matched: true, snippet }
  }
  return { matched: false, snippet: null }
}

export function formatBacklinksText(result: {
  target: { id: string; title: string | null; type: string }
  backlinks: readonly McpBacklinkItem[]
  total: number
  next_cursor: string | null
  remaining?: number
  note?: string
}): string {
  const header = `Backlinks to "${result.target.title ?? '(Untitled)'}" (${result.target.type}, ${result.target.id}):`
  if (!result.backlinks.length) {
    const empty = `${header}\nNo backlinks found.`
    return result.note ? `${empty}\nNote: ${result.note}` : empty
  }
  const lines = [header]
  for (const item of result.backlinks) {
    const label = item.title ?? '(Untitled)'
    const detail = item.encrypted
      ? ' [encrypted]'
      : item.snippet
        ? ` — "${item.snippet}"`
        : ''
    lines.push(`- ${label} (${item.source_id}) ${item.deep_link}${detail}`)
  }
  const footer = formatCursorFooter(result.next_cursor, result.remaining)
  if (footer) lines.push(footer)
  if (result.note) lines.push(`Note: ${result.note}`)
  return lines.join('\n')
}

// ── Comments ─────────────────────────────────────────────────────────────────

export type McpCommentAuthor = {
  id: string | null
  name: string | null
  email: string | null
  is_guest: boolean
}

export type McpCommentItem = {
  id: string
  parent_id: string | null
  block_id: string | null
  anchor_text: string | null
  anchor_encrypted?: boolean
  author: McpCommentAuthor
  body: string | null
  encrypted: boolean
  truncated?: boolean
  resolved: boolean
  resolved_at: string | null
  resolved_by: { id: string; name: string | null } | null
  created_at: string
  updated_at: string
}

function collectPlainTextIterative(node: unknown): string {
  const parts: string[] = []
  const stack: unknown[] = [node]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i])
      continue
    }
    const record = current as Record<string, unknown>
    if (typeof record['text'] === 'string') parts.push(record['text'])
    if (Array.isArray(record['content'])) {
      for (let i = record['content'].length - 1; i >= 0; i -= 1) stack.push(record['content'][i])
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** Find the block node carrying `attrs.blockId === blockId` and return its bounded plain text. */
export function extractBlockAnchorText(doc: unknown, blockId: string, maxChars = 200): string | null {
  if (!blockId || !doc || typeof doc !== 'object') return null
  const stack: unknown[] = [doc]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i])
      continue
    }
    const record = current as Record<string, unknown>
    const attrs = record['attrs'] && typeof record['attrs'] === 'object' && !Array.isArray(record['attrs'])
      ? (record['attrs'] as Record<string, unknown>)
      : null
    if (attrs?.['blockId'] === blockId) {
      const text = collectPlainTextIterative(record)
      if (!text) return null
      return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
    }
    if (Array.isArray(record['content'])) {
      for (let i = record['content'].length - 1; i >= 0; i -= 1) stack.push(record['content'][i])
    }
  }
  return null
}

export function buildMcpComments(
  records: readonly AuroraCommentRecord[],
  options: {
    members: readonly AuroraWorkspaceMember[]
    doc: Record<string, unknown> | null
    contentEncrypted: boolean
    includeResolved: boolean
    blockId?: string
    maxBodyChars: number
  },
): { comments: McpCommentItem[]; encryptedCount: number } {
  const active = records.filter((record) => !record.is_deleted)
  const byId = new Map(active.map((record) => [record.id, record]))
  const membersById = new Map(options.members.map((member) => [member.id, member]))
  const anchorCache = new Map<string, string | null>()

  const ordered = [...active].sort(
    (left, right) => left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
  )

  const comments: McpCommentItem[] = []
  let encryptedCount = 0

  for (const record of ordered) {
    const root = record.parent_id ? (byId.get(record.parent_id) ?? null) : null
    const effectiveResolvedAt = record.resolved_at ?? root?.resolved_at ?? null
    const effectiveResolvedBy = record.resolved_by ?? root?.resolved_by ?? null
    const resolved = effectiveResolvedAt !== null
    if (!options.includeResolved && resolved) continue

    const effectiveBlockId = record.block_id ?? root?.block_id ?? null
    if (options.blockId && effectiveBlockId !== options.blockId) continue

    const encrypted = isEncryptedText(record.body)
    if (encrypted) encryptedCount += 1

    let body: string | null = null
    let truncated = false
    if (!encrypted) {
      if (record.body.length > options.maxBodyChars) {
        body = `${record.body.slice(0, options.maxBodyChars)}…`
        truncated = true
      } else {
        body = record.body
      }
    }

    const member = record.user_id ? membersById.get(record.user_id) : undefined
    const author: McpCommentAuthor = record.guest_name
      ? { id: record.user_id || null, name: record.guest_name, email: null, is_guest: true }
      : {
          id: record.user_id || null,
          name: member?.name ?? null,
          email: member?.email ?? null,
          is_guest: false,
        }

    const resolver = effectiveResolvedBy ? membersById.get(effectiveResolvedBy) : undefined
    const resolvedBy = effectiveResolvedBy
      ? { id: effectiveResolvedBy, name: resolver?.name ?? null }
      : null

    let anchorText: string | null = null
    let anchorEncrypted = false
    if (effectiveBlockId) {
      if (options.contentEncrypted) {
        anchorEncrypted = true
      } else if (options.doc) {
        if (!anchorCache.has(effectiveBlockId)) {
          anchorCache.set(effectiveBlockId, extractBlockAnchorText(options.doc, effectiveBlockId))
        }
        anchorText = anchorCache.get(effectiveBlockId) ?? null
      }
    }

    comments.push({
      id: record.id,
      parent_id: record.parent_id,
      block_id: effectiveBlockId,
      anchor_text: anchorText,
      ...(anchorEncrypted ? { anchor_encrypted: true } : {}),
      author,
      body,
      encrypted,
      ...(truncated ? { truncated: true } : {}),
      resolved,
      resolved_at: effectiveResolvedAt,
      resolved_by: resolvedBy,
      created_at: record.created_at,
      updated_at: record.updated_at,
    })
  }

  return { comments, encryptedCount }
}

export function formatCommentsText(result: {
  object: { id: string; title: string | null; type: string }
  comments: readonly McpCommentItem[]
  total: number
  next_cursor: string | null
  remaining?: number
  note?: string
}): string {
  const header = `Comments on "${result.object.title ?? '(Untitled)'}" (${result.object.type}, ${result.object.id}):`
  if (!result.comments.length) {
    const empty = `${header}\nNo comments found.`
    return result.note ? `${empty}\nNote: ${result.note}` : empty
  }
  const lines = [header]
  for (const comment of result.comments) {
    const authorLabel = comment.author.name ?? comment.author.email ?? comment.author.id ?? 'Unknown'
    const guestTag = comment.author.is_guest ? ' (guest)' : ''
    const state = comment.resolved ? 'resolved' : 'open'
    const replyTag = comment.parent_id ? ` reply to ${comment.parent_id}` : ''
    const anchorPart = comment.anchor_encrypted
      ? ' [anchor encrypted]'
      : comment.anchor_text
        ? ` on "${comment.anchor_text}"`
        : comment.block_id
          ? ` on block ${comment.block_id}`
          : ''
    const bodyText = comment.encrypted ? '[encrypted]' : (comment.body ?? '')
    lines.push(`- [${state}] ${authorLabel}${guestTag} (${comment.created_at}, ${comment.id}${replyTag})${anchorPart}: ${bodyText}`)
  }
  const footer = formatCursorFooter(result.next_cursor, result.remaining)
  if (footer) lines.push(footer)
  if (result.note) lines.push(`Note: ${result.note}`)
  return lines.join('\n')
}

// ── Saved views ──────────────────────────────────────────────────────────────

export type SavedViewSourceKind = 'database' | 'collection'
export type SavedViewFilterLogic = 'and' | 'or'
export type SavedViewSort = { key: string; dir: 'asc' | 'desc' }

export type NormalizedSavedViewFilter = {
  key: string
  operator: SavedViewFilterOperator
  value: string
}

export type CollectionViewQuery = {
  typeFilters: string[]
  tagFilters: string[]
  titleSearch: string
  filters: NormalizedSavedViewFilter[]
}

export type ParsedSavedView = {
  id: string
  name: string | null
  sourceKind: SavedViewSourceKind
  ownerObjectId: string
  ownerTitle: string | null
  ownerUpdatedAt: string
  mode: string | null
  filters: NormalizedSavedViewFilter[]
  filterLogic: SavedViewFilterLogic
  sorts: SavedViewSort[]
  groupBy: string | null
  visibleProperties: string[]
  encrypted: boolean
  /** Database-specific row schema and legacy targetTypeId. */
  schema: ObjectTypeSchema[]
  targetTypeId: string | null
  /** Collection-specific manual IDs and query definition. */
  manualIds: string[]
  collectionQuery: CollectionViewQuery | null
}

export type SavedViewSummary = {
  id: string
  name: string | null
  source_kind: SavedViewSourceKind
  owner_object_id: string
  owner_title: string | null
  mode: string | null
  filter_count: number | null
  filter_logic: SavedViewFilterLogic | null
  sort_count: number | null
  group_by: string | null
  visible_properties: string[]
  encrypted: boolean
}

export type SavedViewRow = {
  id: string
  title: string | null
  type: string
  icon: string | null
  updated_at: string | null
  properties: Record<string, string>
  encrypted_fields?: string[]
}

const VALID_OPERATORS = new Set<string>(SAVED_VIEW_FILTER_OPERATORS)
const ORDERED_OPERATORS = new Set<SavedViewFilterOperator>([
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
])
const BUILTIN_MODES = new Set(['table', 'list', 'gallery', 'board', 'timeline', 'map', 'file-archive'])
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const COMPUTED_VALUE_TYPES = new Set(['formula', 'rollup'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) out.push(entry.trim())
  }
  return out
}

function normalizeMode(value: unknown, fallback: string, aliases: Record<string, string> = {}): string {
  if (typeof value !== 'string') return fallback
  const alias = aliases[value]
  if (alias) return alias
  if (BUILTIN_MODES.has(value)) return value
  if (value.startsWith('plugin:') && value.length > 'plugin:'.length) return value
  return fallback
}

function normalizeFilterOperator(value: unknown): SavedViewFilterOperator | null {
  if (typeof value !== 'string') return null
  if (value === 'eq') return 'equals'
  if (value === 'ne') return 'doesNotEqual'
  if (value === 'relation_equals') return 'relationEquals'
  if (value === 'relation_contains') return 'relationContains'
  if (value === 'gt') return 'greaterThan'
  if (value === 'gte') return 'greaterThanOrEqual'
  if (value === 'lt') return 'lessThan'
  if (value === 'lte') return 'lessThanOrEqual'
  return VALID_OPERATORS.has(value) ? (value as SavedViewFilterOperator) : null
}

export function normalizeSavedViewFilter(value: unknown): NormalizedSavedViewFilter | null {
  const record = asRecord(value)
  if (!record) return null
  const field = typeof record['field'] === 'string' ? record['field'] : ''
  const rawKey = typeof record['key'] === 'string' && record['key']
    ? record['key']
    : field === '__property'
      ? (typeof record['propertyKey'] === 'string' ? record['propertyKey'] : '')
      : field
  if (!rawKey) return null
  const key = rawKey === 'title' ? '__title' : rawKey === 'type' ? '__type' : rawKey
  const operator = normalizeFilterOperator(record['operator'] ?? record['condition'] ?? record['op'])
  if (!operator) return null
  const rawVal = record['value']
  const strVal = typeof rawVal === 'string'
    ? rawVal
    : (typeof rawVal === 'number' || typeof rawVal === 'boolean')
      ? String(rawVal)
      : ''
  return { key, operator, value: strVal }
}

function normalizeSorts(rawSorts: unknown, legacySortBy: unknown, legacySortDir: unknown): SavedViewSort[] {
  const sorts: SavedViewSort[] = []
  const items = Array.isArray(rawSorts)
    ? rawSorts
    : (typeof legacySortBy === 'string' && legacySortBy.trim() ? [{ key: legacySortBy, dir: legacySortDir }] : [])
  for (const item of items) {
    const record = asRecord(item)
    const key = record ? stringOrNull(record['key']) : null
    if (!key) continue
    sorts.push({ key, dir: record?.['dir'] === 'desc' ? 'desc' : 'asc' })
  }
  return sorts
}

function extractCustomSchema(raw: unknown): ObjectTypeSchema[] {
  if (!Array.isArray(raw)) return []
  const out: ObjectTypeSchema[] = []
  for (const entry of raw) {
    const record = asRecord(entry)
    const key = record ? stringOrNull(record['key']) : null
    const valueType = record ? stringOrNull(record['value_type']) : null
    if (!key || !valueType) continue
    out.push({
      key,
      label: stringOrNull(record?.['label']) ?? key,
      value_type: valueType as ObjectTypeSchema['value_type'],
      required: Boolean(record?.['required']),
    })
  }
  return out
}

function firstNonEmptyStrings(...candidates: unknown[]): string[] | null {
  for (const candidate of candidates) {
    const list = stringArray(candidate)
    if (list.length > 0) return list
  }
  return null
}

/**
 * Parse all saved views owned by one `database` or `collection` object,
 * matching `packages/core/src/lib/savedViews.ts`.
 */
export function parseSavedViewsFromObject(
  owner: AuroraObjectRecord,
  contentJson: unknown,
  encrypted: boolean,
): ParsedSavedView[] {
  const sourceKind: SavedViewSourceKind = owner.type === 'collection' ? 'collection' : 'database'
  const ownerTitle = owner.title && !isEncryptedText(owner.title) ? owner.title : null

  if (encrypted) {
    return [{
      id: `${sourceKind}:${owner.id}:encrypted`,
      name: ownerTitle,
      sourceKind,
      ownerObjectId: owner.id,
      ownerTitle,
      ownerUpdatedAt: owner.updated_at,
      mode: null,
      filters: [],
      filterLogic: 'and',
      sorts: [],
      groupBy: null,
      visibleProperties: [],
      encrypted: true,
      schema: [],
      targetTypeId: null,
      manualIds: [],
      collectionQuery: null,
    }]
  }

  const content = asRecord(contentJson) ?? {}

  if (sourceKind === 'collection') {
    const rawQuery = asRecord(content['query'])
    const queryFilters = rawQuery && Array.isArray(rawQuery['filters'])
      ? rawQuery['filters'].map(normalizeSavedViewFilter).filter((f): f is NormalizedSavedViewFilter => f !== null)
      : []
    const collectionQuery: CollectionViewQuery | null = rawQuery
      ? {
          typeFilters: stringArray(rawQuery['typeFilters']),
          tagFilters: stringArray(rawQuery['tagFilters']),
          titleSearch: typeof rawQuery['titleSearch'] === 'string' ? rawQuery['titleSearch'] : '',
          filters: queryFilters,
        }
      : null
    const manualIds = [...new Set(stringArray(content['manualIds']))]
    return [{
      id: `collection:${owner.id}:default`,
      name: ownerTitle ?? 'Collection',
      sourceKind: 'collection',
      ownerObjectId: owner.id,
      ownerTitle,
      ownerUpdatedAt: owner.updated_at,
      mode: normalizeMode(content['viewMode'], 'list'),
      filters: queryFilters,
      filterLogic: 'and',
      sorts: [],
      groupBy: stringOrNull(content['boardGroupBy']),
      visibleProperties: stringArray(content['displayProps']),
      encrypted: false,
      schema: [],
      targetTypeId: null,
      manualIds,
      collectionQuery,
    }]
  }

  const schema = extractCustomSchema(content['customSchema'])
  const schemaKeys = schema.map((entry) => entry.key)
  const targetTypeId = stringOrNull(content['targetTypeId'])
  const rawViews = Array.isArray(content['views'])
    ? content['views'].map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== null)
    : []

  const viewRecords = rawViews.length > 0 ? rawViews : [content]
  return viewRecords.map((view, index) => {
    const viewId = stringOrNull(view['id']) ?? `database:${owner.id}:${index === 0 ? 'default' : index + 1}`
    const viewName = stringOrNull(view['name']) ?? ownerTitle ?? 'Standard'
    const hiddenColumns = new Set(stringArray(view['hiddenColumns']))
    const filters = Array.isArray(view['filters'])
      ? view['filters'].map(normalizeSavedViewFilter).filter((f): f is NormalizedSavedViewFilter => f !== null)
      : []
    const visibleProperties = firstNonEmptyStrings(view['visibleProperties'], view['displayProps'], view['boardCardFields'])
      ?? schemaKeys.filter((key) => !hiddenColumns.has(key))

    return {
      id: viewId,
      name: viewName,
      sourceKind: 'database',
      ownerObjectId: owner.id,
      ownerTitle,
      ownerUpdatedAt: owner.updated_at,
      mode: normalizeMode(view['viewType'], 'table', { kanban: 'board' }),
      filters,
      filterLogic: view['filterLogic'] === 'or' ? 'or' : 'and',
      sorts: normalizeSorts(view['sorts'], view['sortBy'], view['sortDir']),
      groupBy: stringOrNull(view['groupBy']) ?? stringOrNull(view['boardGroupBy']),
      visibleProperties,
      encrypted: false,
      schema,
      targetTypeId,
      manualIds: [],
      collectionQuery: null,
    }
  })
}

export function toSavedViewSummary(view: ParsedSavedView): SavedViewSummary {
  return {
    id: view.id,
    name: view.name,
    source_kind: view.sourceKind,
    owner_object_id: view.ownerObjectId,
    owner_title: view.ownerTitle,
    mode: view.mode,
    filter_count: view.encrypted ? null : view.filters.length,
    filter_logic: view.encrypted ? null : view.filterLogic,
    sort_count: view.encrypted ? null : view.sorts.length,
    group_by: view.groupBy,
    visible_properties: [...view.visibleProperties],
    encrypted: view.encrypted,
  }
}

// ── Relative date & filter evaluation (matches packages/core/src/lib/relativeDates.ts & savedViewQuery.ts) ──

function startOfDay(reference: Date): Date {
  return new Date(reference.getFullYear(), reference.getMonth(), reference.getDate())
}

function addDays(reference: Date, days: number): Date {
  const next = new Date(reference)
  next.setDate(next.getDate() + days)
  return next
}

function addMonths(reference: Date, months: number): Date {
  return new Date(reference.getFullYear(), reference.getMonth() + months, 1)
}

function startOfWeek(reference: Date): Date {
  const day = startOfDay(reference)
  const offset = (day.getDay() + 6) % 7
  return addDays(day, -offset)
}

export function parseRelativeDateToken(value: string | null | undefined): RelativeDateToken | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed.startsWith('@')) return null
  const name = trimmed.slice(1).toLowerCase()
  return RELATIVE_DATE_TOKENS.find((token) => token.toLowerCase() === name) ?? null
}

export function resolveRelativeDateRange(token: RelativeDateToken, now: Date): { start: Date; end: Date } {
  const today = startOfDay(now)
  switch (token) {
    case 'today': return { start: today, end: addDays(today, 1) }
    case 'yesterday': return { start: addDays(today, -1), end: today }
    case 'tomorrow': return { start: addDays(today, 1), end: addDays(today, 2) }
    case 'thisWeek': {
      const start = startOfWeek(today)
      return { start, end: addDays(start, 7) }
    }
    case 'lastWeek': {
      const start = addDays(startOfWeek(today), -7)
      return { start, end: addDays(start, 7) }
    }
    case 'nextWeek': {
      const start = addDays(startOfWeek(today), 7)
      return { start, end: addDays(start, 7) }
    }
    case 'thisMonth': return { start: addMonths(today, 0), end: addMonths(today, 1) }
    case 'lastMonth': return { start: addMonths(today, -1), end: addMonths(today, 0) }
    case 'nextMonth': return { start: addMonths(today, 1), end: addMonths(today, 2) }
    case 'thisYear':
      return {
        start: new Date(today.getFullYear(), 0, 1),
        end: new Date(today.getFullYear() + 1, 0, 1),
      }
    case 'past7Days': return { start: addDays(today, -6), end: addDays(today, 1) }
    case 'next7Days': return { start: today, end: addDays(today, 7) }
    case 'past30Days': return { start: addDays(today, -29), end: addDays(today, 1) }
    case 'next30Days': return { start: today, end: addDays(today, 30) }
  }
}

function parseDateForRange(value: string): number {
  const match = DATE_ONLY_RE.exec(value.trim())
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
  return Date.parse(value)
}

function parseStrictNumber(value: string): number {
  const trimmed = value.trim()
  if (!trimmed) return Number.NaN
  return Number(trimmed)
}

function matchesOrdered(operator: SavedViewFilterOperator, actual: string, expected: string): boolean {
  const aNum = parseStrictNumber(actual)
  const eNum = parseStrictNumber(expected)
  let left = aNum
  let right = eNum
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    left = parseDateForRange(actual)
    right = parseDateForRange(expected)
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  switch (operator) {
    case 'greaterThan': return left > right
    case 'greaterThanOrEqual': return left >= right
    case 'lessThan': return left < right
    case 'lessThanOrEqual': return left <= right
    default: return false
  }
}

function matchesRelativeDate(
  operator: SavedViewFilterOperator,
  actual: string,
  token: RelativeDateToken,
  now: Date,
): boolean {
  const actualTime = parseDateForRange(actual)
  if (!Number.isFinite(actualTime)) return operator === 'doesNotEqual' || operator === 'doesNotContain'
  const { start, end } = resolveRelativeDateRange(token, now)
  const inRange = actualTime >= start.getTime() && actualTime < end.getTime()
  switch (operator) {
    case 'doesNotEqual':
    case 'doesNotContain':
      return !inRange
    case 'greaterThan':
      return actualTime >= end.getTime()
    case 'greaterThanOrEqual':
      return actualTime >= start.getTime()
    case 'lessThan':
      return actualTime < start.getTime()
    case 'lessThanOrEqual':
      return actualTime < end.getTime()
    case 'isEmpty':
      return !actual
    case 'isNotEmpty':
      return Boolean(actual)
    default:
      return inRange
  }
}

function matchesScalarValue(
  operator: SavedViewFilterOperator,
  actual: string,
  expected: string,
  now: Date,
): boolean {
  const token = parseRelativeDateToken(expected)
  if (token) return matchesRelativeDate(operator, actual, token, now)
  if (ORDERED_OPERATORS.has(operator)) return matchesOrdered(operator, actual, expected)
  const value = actual.toLowerCase()
  const query = expected.toLowerCase()
  switch (operator) {
    case 'isEmpty': return !actual
    case 'isNotEmpty': return Boolean(actual)
    case 'equals': return !query ? true : value === query
    case 'doesNotEqual': return !query ? true : value !== query
    case 'contains': return !query ? true : value.includes(query)
    case 'doesNotContain': return !query ? true : !value.includes(query)
    case 'startsWith': return !query ? true : value.startsWith(query)
    case 'endsWith': return !query ? true : value.endsWith(query)
    default: return false
  }
}

function readPropertyScalar(
  prop: AuroraPropertyRecord | undefined,
): { value: string; encrypted: boolean } {
  if (!prop) return { value: '', encrypted: false }
  const raw = prop.value_type === 'relation' || prop.value_type === 'person'
    ? (prop.value_ref ?? prop.value_text)
    : prop.value_text !== null
      ? prop.value_text
      : prop.value_num !== null
        ? String(prop.value_num)
        : prop.value_bool !== null
          ? (prop.value_bool ? 'true' : 'false')
          : prop.value_date !== null
            ? prop.value_date
            : prop.value_ref
  if (raw === null || raw === undefined) return { value: '', encrypted: false }
  const text = String(raw)
  if (text.startsWith(E2EE_MARKER) || isEncryptedText(text)) {
    return { value: '', encrypted: true }
  }
  return { value: text, encrypted: false }
}

function computedColumnKeys(schema: readonly ObjectTypeSchema[]): Set<string> {
  const keys = new Set<string>()
  for (const entry of schema) {
    if (COMPUTED_VALUE_TYPES.has(entry.value_type)) keys.add(entry.key)
  }
  return keys
}

function readObjectTags(properties: readonly AuroraPropertyRecord[]): { tags: string[]; encrypted: boolean } {
  const tags = new Set<string>()
  let encrypted = false
  for (const prop of properties) {
    if (prop.key !== TASK_PROPERTY_KEYS.tags && prop.key !== TASK_PROPERTY_KEYS.labels) continue
    const scalar = readPropertyScalar(prop)
    if (scalar.encrypted) {
      encrypted = true
      continue
    }
    if (!scalar.value) continue
    if (scalar.value.startsWith('[')) {
      try {
        const parsed = JSON.parse(scalar.value) as unknown
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string') {
              if (isEncryptedText(item)) encrypted = true
              else if (item.trim()) tags.add(item.trim().toLowerCase())
            }
          }
          continue
        }
      } catch {
        // fall back to comma split
      }
    }
    for (const part of scalar.value.split(',')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      if (isEncryptedText(trimmed)) encrypted = true
      else tags.add(trimmed.toLowerCase())
    }
  }
  return { tags: [...tags], encrypted }
}

export function evaluateSavedViewCandidate(
  view: ParsedSavedView,
  candidate: AuroraObjectRecord,
  properties: readonly AuroraPropertyRecord[],
  now: Date,
): { matches: boolean; unevaluatedFilters: string[] } {
  const computedKeys = computedColumnKeys(view.schema)
  const propByKey = new Map<string, AuroraPropertyRecord>()
  for (const prop of properties) {
    if (!COMPUTED_VALUE_TYPES.has(prop.value_type) && !computedKeys.has(prop.key)) {
      propByKey.set(prop.key, prop)
    }
  }

  const unevaluatedFilters: string[] = []
  const titleEncrypted = isEncryptedText(candidate.title)
  const readableTitle = titleEncrypted ? '' : (candidate.title ?? '')

  if (view.sourceKind === 'collection' && view.collectionQuery) {
    const query = view.collectionQuery
    if (query.typeFilters.length > 0 && !query.typeFilters.includes(candidate.type)) {
      return { matches: false, unevaluatedFilters }
    }
    if (query.titleSearch) {
      if (titleEncrypted || !readableTitle.toLowerCase().includes(query.titleSearch.toLowerCase())) {
        return { matches: false, unevaluatedFilters }
      }
    }
    if (query.tagFilters.length > 0) {
      const tagState = readObjectTags(properties)
      const wanted = query.tagFilters.map((tag) => tag.toLowerCase())
      const hasAny = wanted.some((tag) => tagState.tags.includes(tag))
      if (!hasAny) return { matches: false, unevaluatedFilters }
    }
  }

  if (view.filters.length === 0) return { matches: true, unevaluatedFilters }

  const results = view.filters.map((filter) => {
    if (filter.operator === 'relationEquals' || filter.operator === 'relationContains') {
      unevaluatedFilters.push(filter.key)
      return false
    }
    if (computedKeys.has(filter.key)) {
      unevaluatedFilters.push(filter.key)
      return false
    }
    if (filter.key === '__title') {
      if (titleEncrypted) return false
      return matchesScalarValue(filter.operator, readableTitle, filter.value, now)
    }
    if (filter.key === '__type') {
      return matchesScalarValue(filter.operator, candidate.type, filter.value, now)
    }
    if (filter.key === '__created' || filter.key === 'created_at') {
      return matchesScalarValue(filter.operator, candidate.created_at, filter.value, now)
    }
    if (filter.key === '__updated' || filter.key === 'updated_at') {
      return matchesScalarValue(filter.operator, candidate.updated_at, filter.value, now)
    }
    const scalar = readPropertyScalar(propByKey.get(filter.key))
    // Encrypted property values are unknown and never match any filter.
    if (scalar.encrypted) return false
    return matchesScalarValue(filter.operator, scalar.value, filter.value, now)
  })

  const matches = view.filterLogic === 'or' ? results.some(Boolean) : results.every(Boolean)
  return { matches, unevaluatedFilters }
}

function sortKeyValue(
  key: string,
  candidate: AuroraObjectRecord,
  properties: readonly AuroraPropertyRecord[],
  computedKeys: ReadonlySet<string>,
): string {
  if (key === '__title' || key === 'title') {
    return isEncryptedText(candidate.title) ? '' : (candidate.title ?? '')
  }
  if (key === '__type' || key === 'type') return candidate.type
  if (key === '__created' || key === 'created_at') return candidate.created_at
  if (key === '__updated' || key === 'updated_at') return candidate.updated_at
  if (computedKeys.has(key)) return ''
  const prop = properties.find((entry) => entry.key === key && !COMPUTED_VALUE_TYPES.has(entry.value_type))
  return readPropertyScalar(prop).value
}

function compareSortValues(left: string, right: string): number {
  if (left === right) return 0
  if (!left) return 1
  if (!right) return -1
  const lNum = parseStrictNumber(left)
  const rNum = parseStrictNumber(right)
  if (Number.isFinite(lNum) && Number.isFinite(rNum)) {
    return lNum === rNum ? 0 : lNum < rNum ? -1 : 1
  }
  const lDate = parseDateForRange(left)
  const rDate = parseDateForRange(right)
  if (Number.isFinite(lDate) && Number.isFinite(rDate)) {
    return lDate === rDate ? 0 : lDate < rDate ? -1 : 1
  }
  return left.localeCompare(right, undefined, { sensitivity: 'base' })
}

export function sortSavedViewCandidates(
  candidates: readonly AuroraObjectRecord[],
  propsByObject: ReadonlyMap<string, readonly AuroraPropertyRecord[]>,
  view: ParsedSavedView,
): AuroraObjectRecord[] {
  const computedKeys = computedColumnKeys(view.schema)
  if (view.sorts.length === 0) {
    if (view.sourceKind === 'collection' && !view.collectionQuery && view.manualIds.length > 0) {
      const order = new Map(view.manualIds.map((id, index) => [id, index]))
      return [...candidates].sort(
        (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
          || a.id.localeCompare(b.id),
      )
    }
    return [...candidates].sort(
      (a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id),
    )
  }

  return [...candidates].sort((a, b) => {
    const aProps = propsByObject.get(a.id) ?? []
    const bProps = propsByObject.get(b.id) ?? []
    for (const rule of view.sorts) {
      const av = sortKeyValue(rule.key, a, aProps, computedKeys)
      const bv = sortKeyValue(rule.key, b, bProps, computedKeys)
      if (!av && !bv) continue
      if (!av) return 1
      if (!bv) return -1
      const cmp = compareSortValues(av, bv)
      if (cmp !== 0) return rule.dir === 'desc' ? -cmp : cmp
    }
    return a.id.localeCompare(b.id)
  })
}

export function createSavedViewPaginationBoundary(
  view: ParsedSavedView,
  propsByObject: ReadonlyMap<string, readonly AuroraPropertyRecord[]>,
): {
  getId: (item: AuroraObjectRecord) => string
  getBoundaryKey: (item: AuroraObjectRecord) => CursorBoundaryKey
  isValidBoundaryKey: (boundary: CursorBoundaryKey) => boolean
  compareBoundary: (item: AuroraObjectRecord, boundary: CursorBoundaryKey) => number
} {
  const computedKeys = computedColumnKeys(view.schema)
  if (view.sorts.length === 0) {
    if (view.sourceKind === 'collection' && !view.collectionQuery && view.manualIds.length > 0) {
      const order = new Map(view.manualIds.map((id, index) => [id, index]))
      return {
        getId: (item) => item.id,
        getBoundaryKey: (item) => ['manual', order.get(item.id) ?? null, item.id],
        isValidBoundaryKey: (boundary) => (
          boundary.length === 3
          && boundary[0] === 'manual'
          && (boundary[1] === null || typeof boundary[1] === 'number')
          && typeof boundary[2] === 'string'
        ),
        compareBoundary: (item, boundary) => {
          const itemIndex = order.get(item.id) ?? Number.MAX_SAFE_INTEGER
          const boundaryIndex = (boundary[1] as number | null) ?? Number.MAX_SAFE_INTEGER
          return (itemIndex - boundaryIndex) || item.id.localeCompare(boundary[2] as string)
        },
      }
    }
    return {
      getId: (item) => item.id,
      getBoundaryKey: (item) => ['updated', item.updated_at, item.id],
      isValidBoundaryKey: (boundary) => (
        boundary.length === 3
        && boundary[0] === 'updated'
        && typeof boundary[1] === 'string'
        && typeof boundary[2] === 'string'
      ),
      compareBoundary: (item, boundary) => (
        (boundary[1] as string).localeCompare(item.updated_at)
        || item.id.localeCompare(boundary[2] as string)
      ),
    }
  }

  const sortTag = `sorts:${createHash('sha256').update(JSON.stringify(view.sorts)).digest('hex').slice(0, 12)}`
  const expectedLength = view.sorts.length + 2
  return {
    getId: (item) => item.id,
    getBoundaryKey: (item) => {
      const props = propsByObject.get(item.id) ?? []
      return [
        sortTag,
        ...view.sorts.map((rule) => sortKeyValue(rule.key, item, props, computedKeys)),
        item.id,
      ]
    },
    isValidBoundaryKey: (boundary) => (
      boundary.length === expectedLength
      && boundary[0] === sortTag
      && boundary.every((entry) => typeof entry === 'string')
    ),
    compareBoundary: (item, boundary) => {
      const props = propsByObject.get(item.id) ?? []
      for (let i = 0; i < view.sorts.length; i += 1) {
        const rule = view.sorts[i]!
        const av = sortKeyValue(rule.key, item, props, computedKeys)
        const bv = boundary[i + 1] as string
        if (!av && !bv) continue
        if (!av) return 1
        if (!bv) return -1
        const cmp = compareSortValues(av, bv)
        if (cmp !== 0) return rule.dir === 'desc' ? -cmp : cmp
      }
      return item.id.localeCompare(boundary[expectedLength - 1] as string)
    },
  }
}

export function buildSavedViewRow(
  candidate: AuroraObjectRecord,
  properties: readonly AuroraPropertyRecord[],
  options: {
    visibleProperties: readonly string[]
    schema: readonly ObjectTypeSchema[]
    maxValueChars: number
  },
): SavedViewRow {
  const computedKeys = computedColumnKeys(options.schema)
  const encryptedFields: string[] = []
  const titleEncrypted = isEncryptedText(candidate.title)
  if (titleEncrypted) encryptedFields.push('title')
  const iconEncrypted = isEncryptedText(candidate.icon)
  if (iconEncrypted) encryptedFields.push('icon')

  const allowedKeys = options.visibleProperties.length > 0 ? new Set(options.visibleProperties) : null
  const outProps: Record<string, string> = {}

  for (const prop of properties) {
    if (COMPUTED_VALUE_TYPES.has(prop.value_type) || computedKeys.has(prop.key)) continue
    if (allowedKeys && !allowedKeys.has(prop.key)) continue
    const scalar = readPropertyScalar(prop)
    if (scalar.encrypted) {
      if (!encryptedFields.includes(prop.key)) encryptedFields.push(prop.key)
      continue
    }
    if (!scalar.value) continue
    outProps[prop.key] = scalar.value.length > options.maxValueChars
      ? `${scalar.value.slice(0, options.maxValueChars)}…`
      : scalar.value
  }

  return {
    id: candidate.id,
    title: titleEncrypted ? null : candidate.title,
    type: candidate.type,
    icon: iconEncrypted ? null : candidate.icon,
    updated_at: candidate.updated_at || null,
    properties: outProps,
    ...(encryptedFields.length > 0 ? { encrypted_fields: encryptedFields } : {}),
  }
}

export function formatSavedViewsText(result: {
  views: readonly SavedViewSummary[]
  total: number
  next_cursor: string | null
  remaining?: number
  note?: string
}): string {
  if (!result.views.length) {
    return result.note ? `No saved views found.\nNote: ${result.note}` : 'No saved views found.'
  }
  const lines = result.views.map((view) => {
    const owner = view.owner_title ? `${view.owner_title} (${view.owner_object_id})` : view.owner_object_id
    if (view.encrypted) {
      return `- [${view.source_kind}] ${view.name ?? '(Encrypted view)'} (${view.id}) on ${owner} [encrypted]`
    }
    const mode = view.mode ?? 'default'
    const filters = view.filter_count ?? 0
    const sorts = view.sort_count ?? 0
    return `- [${view.source_kind}/${mode}] ${view.name ?? '(Untitled)'} (${view.id}) on ${owner} · ${filters} filter(s), ${sorts} sort(s)`
  })
  const footer = formatCursorFooter(result.next_cursor, result.remaining)
  if (footer) lines.push(footer)
  if (result.note) lines.push(`Note: ${result.note}`)
  return lines.join('\n')
}

export function formatSavedViewRowsText(result: {
  view: SavedViewSummary
  availability: 'available' | 'encrypted_locked'
  rows: readonly SavedViewRow[]
  total: number
  next_cursor: string | null
  remaining?: number
  note?: string
}): string {
  const header = `Saved view "${result.view.name ?? '(Untitled)'}" (${result.view.id}, ${result.view.source_kind}):`
  if (result.availability === 'encrypted_locked') {
    return `${header}\n*(saved view configuration is end-to-end encrypted and locked)*${result.note ? `\nNote: ${result.note}` : ''}`
  }
  if (!result.rows.length) {
    const empty = `${header}\nNo matching rows.`
    return result.note ? `${empty}\nNote: ${result.note}` : empty
  }
  const lines = [header]
  for (const row of result.rows) {
    const propEntries = Object.entries(row.properties).map(([key, value]) => `${key}=${value}`)
    const propText = propEntries.length ? ` · ${propEntries.join(', ')}` : ''
    const encText = row.encrypted_fields?.length ? ` · encrypted: ${row.encrypted_fields.join(', ')}` : ''
    lines.push(`- [${row.type}] ${row.title ?? '(Untitled)'} (${row.id})${propText}${encText}`)
  }
  const footer = formatCursorFooter(result.next_cursor, result.remaining)
  if (footer) lines.push(footer)
  if (result.note) lines.push(`Note: ${result.note}`)
  return lines.join('\n')
}
