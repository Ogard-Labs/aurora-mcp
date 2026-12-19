// Mirrors Ogard-Labs/auroradocs packages/core/src/lib/dailyNotes.ts (main @ b0559e2).
// Keep daily-note identity aligned so notes created via MCP are found by the app and vice versa.

import { DAILY_NOTE_COMPAT_OBJECT_TYPES, DAILY_NOTE_ICON, DAILY_NOTE_OBJECT_TYPE } from './auroraContract.js'
import { ToolInputError } from './errors.js'

export { DAILY_NOTE_COMPAT_OBJECT_TYPES, DAILY_NOTE_ICON, DAILY_NOTE_OBJECT_TYPE }

/** Exact date-key title pattern Aurora uses to recognize a daily note. */
export const DAILY_NOTE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export type DailyNoteRecordLike = {
  id: string
  workspace_id: string
  type: string
  title: string | null
  is_deleted: boolean
  is_template: boolean
  created_at: string
}

export function isDailyNoteTitle(title: string | null | undefined): boolean {
  return typeof title === 'string' && DAILY_NOTE_DATE_RE.test(title)
}

export function isValidCalendarDateKey(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
}

/**
 * Validate and return a `YYYY-MM-DD` daily-note date key. Rejects malformed or
 * impossible calendar dates (such as `2026-02-31`) before any network call.
 */
export function normalizeDailyNoteDateKey(value: string): string {
  const trimmed = value.trim()
  if (!isValidCalendarDateKey(trimmed)) {
    throw new ToolInputError('date must be a valid date formatted YYYY-MM-DD')
  }
  return trimmed
}

/**
 * Pick the existing daily note for `dateKey` using Aurora's exact identity rule:
 * non-deleted, non-template object in `workspaceId` with `title === dateKey` and
 * `type` of `daily` or `note`, preferring `daily` over legacy `note` records.
 */
export function selectDailyNoteCandidate<T extends DailyNoteRecordLike>(
  records: readonly T[],
  workspaceId: string,
  dateKey: string,
): T | null {
  const allowedTypes: readonly string[] = DAILY_NOTE_COMPAT_OBJECT_TYPES
  const matches = records.filter((record) =>
    record.workspace_id === workspaceId
    && record.title === dateKey
    && !record.is_deleted
    && !record.is_template
    && allowedTypes.includes(record.type),
  )
  if (!matches.length) return null
  matches.sort((left, right) => {
    const leftRank = left.type === DAILY_NOTE_OBJECT_TYPE ? 0 : 1
    const rightRank = right.type === DAILY_NOTE_OBJECT_TYPE ? 0 : 1
    if (leftRank !== rightRank) return leftRank - rightRank
    const createdDiff = (left.created_at ?? '').localeCompare(right.created_at ?? '')
    if (createdDiff !== 0) return createdDiff
    return left.id.localeCompare(right.id)
  })
  return matches[0] ?? null
}

/** True for an empty or whitespace-only TipTap paragraph node. */
export function isEmptyParagraphNode(node: unknown): boolean {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false
  const record = node as Record<string, unknown>
  if (record['type'] !== 'paragraph') return false
  const content = record['content']
  if (!Array.isArray(content) || content.length === 0) return true
  if (content.length !== 1) return false
  const first = content[0]
  if (!first || typeof first !== 'object' || Array.isArray(first)) return false
  const child = first as Record<string, unknown>
  return child['type'] === 'text' && !String(child['text'] ?? '').trim()
}

export function plainTextToParagraphNodes(text: string): Record<string, unknown>[] {
  return text.replace(/\r\n/g, '\n').split('\n').map((line) => ({
    type: 'paragraph',
    content: line ? [{ type: 'text', text: line }] : [],
  }))
}

/**
 * Append TipTap block nodes to an existing document while preserving all
 * existing rich or unsupported blocks untouched. Refuses non-`doc` content
 * (such as artifacts, presentations, or canvases).
 */
export function appendBlocksToDocument(
  current: Record<string, unknown> | null | undefined,
  blocks: readonly Record<string, unknown>[],
  options: { trimTrailingEmptyParagraph?: boolean } = {},
): Record<string, unknown> {
  if (current && (current['type'] !== 'doc' || (current['content'] !== undefined && !Array.isArray(current['content'])))) {
    throw new ToolInputError('Cannot append document blocks to non-document content')
  }
  const existingContent = Array.isArray(current?.['content'])
    ? [...(current['content'] as Record<string, unknown>[])]
    : []

  if (options.trimTrailingEmptyParagraph) {
    while (existingContent.length > 0 && isEmptyParagraphNode(existingContent[existingContent.length - 1])) {
      existingContent.pop()
    }
  }

  const combined = [...existingContent, ...blocks]
  return {
    ...(current ?? { type: 'doc' }),
    type: 'doc',
    content: combined.length > 0 ? combined : [{ type: 'paragraph', content: [] }],
  }
}
