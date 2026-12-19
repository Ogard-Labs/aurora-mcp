/**
 * quickCapture.ts — Quick capture & batch task creation tools (#55):
 *   - `quick_add_task`: parses one-line task text with Aurora's vendored grammar,
 *     resolves list/assignee/status, and creates the task (or previews on `dry_run`).
 *   - `create_tasks`: bounded (1–25) batch task creation that prevalidates EVERY
 *     item before performing any write and reports per-item outcomes.
 *   - `append_to_daily_note`: finds or creates the `YYYY-MM-DD` daily note using
 *     Aurora's exact identity (`daily` or legacy `note`, `icon: '📅'`) and appends
 *     plain-text paragraphs or Markdown blocks without clobbering existing content.
 */

import {
  appendContentNodes,
  createDailyNote,
  createObject,
  findDailyNote,
  getAuthenticatedUserId,
  listMembers,
  readTaskLists,
  readWorkspaceTaskStatuses,
  setContent,
  updateTaskProps,
  type AuroraTaskList,
  type AuroraTaskProps,
  type AuroraWorkspaceMember,
  type TaskListsSnapshot,
} from './auroraClient.js'
import type { ToolErrorResult } from './contracts.js'
import { isValidCalendarDateKey, normalizeDailyNoteDateKey, plainTextToParagraphNodes } from './dailyNotes.js'
import { ToolInputError, toSafeToolError } from './errors.js'
import { markdownToTipTapDoc, readContentFormat } from './markdown.js'
import {
  parseTaskQuickAdd,
  type QuickAddLocale,
  type QuickAddTokenKind,
  type TaskPriority,
} from './taskQuickAdd.js'
import { canonicalTaskStatus, matchTaskStatus, type WorkspaceTaskStatuses } from './taskStatuses.js'
import { formatDateKey, normalizeTimeZone } from './timezone.js'

export const MAX_TASK_BATCH_SIZE = 25

export type QuickAddTokenSummary = {
  kind: QuickAddTokenKind
  text: string
  value: string
}

export type QuickAddParsedFields = {
  title: string
  due_date: string | null
  priority: TaskPriority | null
  status: string | null
  task_list: { id: string; name: string } | null
  assignees: Array<{ id: string; name: string | null }>
  labels: string[]
  tokens: QuickAddTokenSummary[]
}

export type TaskBatchItemResult = {
  index: number
  title: string | null
  status: 'created' | 'error' | 'skipped'
  id: string | null
  task_status: string | null
  task_list_name: string | null
  error: string | null
}

export type QuickCaptureToolResult =
  | {
      type: 'task_quick_added'
      id: string
      title: string
      status: string | null
      task_list_name: string | null
      parsed: QuickAddParsedFields
      note?: string
    }
  | {
      type: 'quick_add_preview'
      parsed: QuickAddParsedFields
      note?: string
    }
  | {
      type: 'tasks_created'
      written: boolean
      created_count: number
      error_count: number
      results: TaskBatchItemResult[]
    }
  | {
      type: 'daily_note_appended'
      id: string
      date: string
      object_type: string
      created: boolean
    }

type ClockOptions = {
  now?: () => Date
}

/** Translated built-in status labels used by Aurora's quick-add UI (English + Norwegian). */
const BUILTIN_STATUS_LABELS: Readonly<Record<string, readonly string[]>> = {
  Backlog: ['Backlog'],
  Todo: ['To do', 'Å gjøre'],
  'In Progress': ['In progress', 'Pågår'],
  Done: ['Ferdig'],
}

function invalidInput(message: string): ToolErrorResult {
  return { type: 'error', code: 'invalid_input', message, retryable: false }
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length ? trimmed : null
}

function readOptionalTimeZone(input: Record<string, unknown>): string | null | ToolErrorResult {
  if (!Object.hasOwn(input, 'time_zone') || input['time_zone'] === undefined) return null
  const raw = readString(input['time_zone'])
  if (!raw) return invalidInput('time_zone must be a valid IANA time zone (e.g. "Europe/Oslo")')
  const normalized = normalizeTimeZone(raw)
  if (!normalized) return invalidInput(`Unknown time_zone: ${raw}. Pass a valid IANA time zone (e.g. "Europe/Oslo").`)
  return normalized
}

function readOptionalLanguage(input: Record<string, unknown>): QuickAddLocale | ToolErrorResult {
  if (!Object.hasOwn(input, 'language') || input['language'] === undefined) return 'en'
  const raw = readString(input['language'])
  if (raw === 'en' || raw === 'nb') return raw
  return invalidInput('language must be "en" or "nb"')
}

function readDryRunFlag(input: Record<string, unknown>): boolean | ToolErrorResult {
  const value = input['dry_run']
  if (value === undefined || value === false) return false
  if (value === true) return true
  return invalidInput('dry_run must be true or false')
}

function isErrorResult(value: unknown): value is ToolErrorResult {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'error'
}

function normalizePriority(value: string): TaskPriority | null {
  const lowered = value.toLowerCase()
  if (lowered === 'low') return 'Low'
  if (lowered === 'medium') return 'Medium'
  if (lowered === 'high') return 'High'
  if (lowered === 'urgent') return 'Urgent'
  return null
}

function validateAndNormalizeDueDate(raw: string): string | null {
  const trimmed = raw.trim()
  if (isValidCalendarDateKey(trimmed)) return trimmed
  const dtMatch = /^(\d{4}-\d{2}-\d{2})([T ])(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(trimmed)
  if (!dtMatch) return null
  const datePart = dtMatch[1]!
  const hours = Number(dtMatch[3])
  const minutes = Number(dtMatch[4])
  const seconds = dtMatch[5] !== undefined ? Number(dtMatch[5]) : 0
  if (!isValidCalendarDateKey(datePart) || hours > 23 || minutes > 59 || seconds > 59) return null
  return dtMatch[2] === ' ' ? trimmed.replace(' ', 'T') : trimmed
}

function matchTaskList(query: string, lists: readonly AuroraTaskList[]): AuroraTaskList | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const byId = lists.find((list) => list.id.toLowerCase() === q)
  if (byId) return byId
  const exact = lists.filter((list) => list.name.trim().toLowerCase() === q)
  if (exact.length > 1) {
    throw new ToolInputError(`${exact.length} task lists are named "${query.trim()}". Pass the list's id from list_task_lists instead.`)
  }
  if (exact.length === 1) return exact[0]!
  const partial = lists.filter((list) => list.name.toLowerCase().includes(q))
  return partial.length === 1 ? partial[0]! : null
}

function matchMember(query: string, members: readonly AuroraWorkspaceMember[]): AuroraWorkspaceMember | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const byIdOrEmail = members.find((member) => member.id.toLowerCase() === q || member.email.trim().toLowerCase() === q)
  if (byIdOrEmail) return byIdOrEmail
  const exact = members.filter((member) => {
    const name = member.name?.trim().toLowerCase() ?? ''
    const local = member.email.trim().toLowerCase().split('@')[0] ?? ''
    return local === q || name === q
  })
  if (exact.length > 1) {
    throw new ToolInputError(`${exact.length} workspace members match "${query.trim()}". Pass the member's email or id from list_workspace_members instead.`)
  }
  if (exact.length === 1) return exact[0]!
  const partial = members.filter((member) => {
    const name = member.name?.trim().toLowerCase() ?? ''
    const email = member.email.trim().toLowerCase()
    return name.includes(q) || email.includes(q)
  })
  return partial.length === 1 ? partial[0]! : null
}

function resolveStatus(raw: string, statuses: WorkspaceTaskStatuses): string {
  const match = matchTaskStatus(raw, statuses.statuses) ?? canonicalTaskStatus(raw, statuses.judged)
  if (match) return match
  if (statuses.source === 'encrypted' || statuses.source === 'unsupported') return raw
  throw new ToolInputError(`Unknown task status: ${raw}. Use one of: ${statuses.statuses.map((status) => status.id).join(', ')}`)
}

function buildQuickAddStatuses(statuses: WorkspaceTaskStatuses): Array<{ id: string; labels: string[] }> {
  const aliasesByTarget = new Map<string, string[]>()
  for (const definition of statuses.judged) {
    if (!definition.aliasOf) continue
    const list = aliasesByTarget.get(definition.aliasOf) ?? []
    list.push(definition.id)
    aliasesByTarget.set(definition.aliasOf, list)
  }
  return statuses.statuses.map((status) => ({
    id: status.id,
    labels: [
      ...(BUILTIN_STATUS_LABELS[status.id] ?? []),
      ...(aliasesByTarget.get(status.id) ?? []),
    ],
  }))
}

function readStringListStrict(value: unknown, fieldName: string): { ok: true; values: string[] } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true, values: [] }
  if (typeof value === 'string') {
    return { ok: true, values: value.split(',').map((entry) => entry.trim()).filter(Boolean) }
  }
  if (Array.isArray(value)) {
    if (!value.every((entry) => typeof entry === 'string')) {
      return { ok: false, message: `${fieldName} entries must be strings` }
    }
    return { ok: true, values: value.map((entry) => entry.trim()).filter(Boolean) }
  }
  return { ok: false, message: `${fieldName} must be a string or an array of strings` }
}

// ── quick_add_task ───────────────────────────────────────────────────────────

export async function executeQuickAddTask(
  input: Record<string, unknown>,
  workspaceId: string,
  options: ClockOptions = {},
): Promise<QuickCaptureToolResult | ToolErrorResult> {
  const text = readString(input['text'])
  if (!text) return invalidInput('text is required')
  const language = readOptionalLanguage(input)
  if (isErrorResult(language)) return language
  const timeZone = readOptionalTimeZone(input)
  if (isErrorResult(timeZone)) return timeZone
  const dryRun = readDryRunFlag(input)
  if (isErrorResult(dryRun)) return dryRun

  const [snapshot, statuses, members, currentUserId] = await Promise.all([
    readTaskLists(workspaceId),
    readWorkspaceTaskStatuses(workspaceId),
    listMembers(workspaceId),
    getAuthenticatedUserId(),
  ])

  const parsed = parseTaskQuickAdd(text, {
    now: options.now?.() ?? new Date(),
    timeZone,
    locale: language,
    lists: snapshot.lists.map((list) => ({ id: list.id, name: list.name })),
    members: members.map((member) => ({ userId: member.id, name: member.name, email: member.email })),
    currentUserId,
    statuses: buildQuickAddStatuses(statuses),
  })

  const matchedList = parsed.task_list_id
    ? snapshot.lists.find((list) => list.id === parsed.task_list_id) ?? null
    : null
  let resolvedStatus = parsed.status
  if (resolvedStatus === null && matchedList?.default_status) {
    resolvedStatus = matchTaskStatus(matchedList.default_status, statuses.statuses)
  }

  const notes: string[] = []
  if (currentUserId === null && /(?:^|\s)@(?:me|meg)(?![\p{L}\p{N}_-])/iu.test(text)) {
    notes.push('AuroraCloud does not identify "me" for MCP client credentials, so @me/@meg was kept in the title. Use a member name or email instead.')
  }
  if (snapshot.encryptedCount > 0 && !parsed.task_list_id && /(?:^|\s)\/\S/u.test(text)) {
    notes.push(`${snapshot.encryptedCount} task list(s) in this workspace have end-to-end encrypted names and cannot be matched by /list.`)
  }
  if ((statuses.source === 'encrypted' || statuses.source === 'unsupported') && !parsed.status && /(?:^|\s)\*\S/u.test(text)) {
    notes.push(`Workspace custom task statuses could not be read (${statuses.source}), so only Aurora built-in statuses were matched for *status.`)
  }
  const note = notes.length ? notes.join(' ') : undefined

  const parsedFields: QuickAddParsedFields = {
    title: parsed.title,
    due_date: parsed.due_date,
    priority: parsed.priority,
    status: resolvedStatus,
    task_list: matchedList ? { id: matchedList.id, name: matchedList.name } : null,
    assignees: parsed.assignees.map((userId) => {
      const member = members.find((entry) => entry.id === userId)
      return { id: userId, name: member?.name ?? member?.email ?? null }
    }),
    labels: parsed.labels,
    tokens: parsed.tokens.map((token) => ({ kind: token.kind, text: token.text, value: token.value })),
  }

  if (dryRun) {
    return {
      type: 'quick_add_preview',
      parsed: parsedFields,
      ...(note ? { note } : {}),
    }
  }

  const patch: Partial<AuroraTaskProps> = {}
  if (resolvedStatus !== null) patch.status = resolvedStatus
  if (parsed.priority !== null) patch.priority = parsed.priority
  if (parsed.due_date !== null) patch.due_date = parsed.due_date
  if (parsed.task_list_id !== null) patch.task_list_id = parsed.task_list_id
  if (parsed.assignees.length > 0) patch.assignees = parsed.assignees
  if (parsed.labels.length > 0) patch.labels = parsed.labels

  const obj = await createObject(workspaceId, 'task', parsed.title)
  if (Object.keys(patch).length > 0) {
    await updateTaskProps(obj.id, workspaceId, patch)
  }

  return {
    type: 'task_quick_added',
    id: obj.id,
    title: parsed.title,
    status: resolvedStatus,
    task_list_name: matchedList?.name ?? null,
    parsed: parsedFields,
    ...(note ? { note } : {}),
  }
}

// ── create_tasks (prevalidated bounded batch) ────────────────────────────────

type PreparedBatchItem =
  | {
      ok: true
      index: number
      title: string
      patch: Partial<AuroraTaskProps>
      taskListName: string | null
    }
  | {
      ok: false
      index: number
      title: string | null
      error: string
    }

function prevalidateBatchItem(
  rawItem: unknown,
  index: number,
  context: {
    statuses: WorkspaceTaskStatuses | null
    listsSnapshot: TaskListsSnapshot | null
    members: AuroraWorkspaceMember[] | null
  },
): PreparedBatchItem {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
    return { ok: false, index, title: null, error: 'Item must be an object' }
  }
  const item = rawItem as Record<string, unknown>
  const errors: string[] = []
  const title = readString(item['title'])
  if (!title) errors.push('Task title is required')

  const patch: Partial<AuroraTaskProps> = {}
  let taskListName: string | null = null

  if ('status' in item && item['status'] !== undefined && item['status'] !== null) {
    if (typeof item['status'] !== 'string') {
      errors.push('status must be a string')
    } else {
      const rawStatus = readString(item['status'])
      if (rawStatus !== null) {
        try {
          patch.status = resolveStatus(rawStatus, context.statuses!)
        } catch (error) {
          errors.push(error instanceof Error ? error.message : 'Invalid status')
        }
      }
    }
  }

  if ('priority' in item && item['priority'] !== undefined && item['priority'] !== null) {
    if (typeof item['priority'] !== 'string') {
      errors.push('priority must be a string')
    } else {
      const rawPriority = readString(item['priority'])
      if (rawPriority !== null) {
        const normalized = normalizePriority(rawPriority)
        if (!normalized) errors.push(`Unknown priority: ${rawPriority}`)
        else patch.priority = normalized
      }
    }
  }

  if ('due_date' in item && item['due_date'] !== undefined && item['due_date'] !== null) {
    if (typeof item['due_date'] !== 'string') {
      errors.push('due_date must be a string')
    } else {
      const rawDue = readString(item['due_date'])
      if (rawDue !== null) {
        const normalized = validateAndNormalizeDueDate(rawDue)
        if (!normalized) errors.push(`Invalid due_date: ${rawDue}. Use ISO 8601 (YYYY-MM-DD or YYYY-MM-DDTHH:mm).`)
        else patch.due_date = normalized
      }
    }
  }

  if ('description' in item && item['description'] !== undefined && item['description'] !== null) {
    if (typeof item['description'] !== 'string') {
      errors.push('description must be a string')
    } else {
      const desc = readString(item['description'])
      if (desc !== null) patch.description = desc
    }
  }

  if ('labels' in item || 'tags' in item) {
    const parsedLabels = readStringListStrict(item['labels'] ?? item['tags'], 'labels')
    if (!parsedLabels.ok) errors.push(parsedLabels.message)
    else if (parsedLabels.values.length > 0) patch.labels = [...new Set(parsedLabels.values)]
  }

  if ('task_list' in item && item['task_list'] !== undefined && item['task_list'] !== null) {
    if (typeof item['task_list'] !== 'string') {
      errors.push('task_list must be a string')
    } else {
      const query = readString(item['task_list'])
      if (query !== null) {
        const snapshot = context.listsSnapshot!
        try {
          const match = matchTaskList(query, snapshot.lists)
          if (!match) {
            errors.push(snapshot.encryptedCount > 0
              ? `Could not resolve task list: ${query}. ${snapshot.encryptedCount} task list(s) in this workspace are end-to-end encrypted and cannot be matched by the MCP server.`
              : `Could not resolve task list: ${query}`)
          } else {
            patch.task_list_id = match.id
            taskListName = match.name
            if (patch.status === undefined && match.default_status && context.statuses) {
              const known = matchTaskStatus(match.default_status, context.statuses.statuses)
              if (known) patch.status = known
            }
          }
        } catch (error) {
          errors.push(error instanceof Error ? error.message : 'Invalid task_list')
        }
      }
    }
  }

  if ('assignees' in item || 'assignee' in item) {
    const parsedA = readStringListStrict(item['assignees'], 'assignees')
    const parsedB = readStringListStrict(item['assignee'], 'assignee')
    if (!parsedA.ok) errors.push(parsedA.message)
    if (!parsedB.ok) errors.push(parsedB.message)
    if (parsedA.ok && parsedB.ok) {
      const queries = [...parsedA.values, ...parsedB.values]
      if (queries.length > 0) {
        const resolvedIds: string[] = []
        for (const query of queries) {
          try {
            const member = matchMember(query, context.members!)
            if (!member) errors.push(`Could not resolve assignee: ${query}`)
            else resolvedIds.push(member.id)
          } catch (error) {
            errors.push(error instanceof Error ? error.message : 'Invalid assignee')
          }
        }
        if (resolvedIds.length > 0) patch.assignees = [...new Set(resolvedIds)]
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, index, title, error: errors.join('; ') }
  }
  return { ok: true, index, title: title!, patch, taskListName }
}

export async function executeCreateTasks(
  input: Record<string, unknown>,
  workspaceId: string,
): Promise<QuickCaptureToolResult | ToolErrorResult> {
  const rawItems = input['items']
  if (!Array.isArray(rawItems)) {
    return invalidInput(`items must be an array of 1 to ${MAX_TASK_BATCH_SIZE} task definitions`)
  }
  if (rawItems.length === 0) {
    return invalidInput('items must contain at least 1 task')
  }
  if (rawItems.length > MAX_TASK_BATCH_SIZE) {
    return invalidInput(`items may contain at most ${MAX_TASK_BATCH_SIZE} tasks per call`)
  }

  const itemObjects = rawItems.filter((entry): entry is Record<string, unknown> =>
    Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
  )
  const needsLists = itemObjects.some((item) => readString(item['task_list']) !== null)
  const needsStatuses = needsLists || itemObjects.some((item) => readString(item['status']) !== null)
  const needsMembers = itemObjects.some((item) => {
    const a = readStringListStrict(item['assignees'], 'assignees')
    const b = readStringListStrict(item['assignee'], 'assignee')
    return (a.ok && a.values.length > 0) || (b.ok && b.values.length > 0)
  })

  const [statuses, listsSnapshot, members] = await Promise.all([
    needsStatuses ? readWorkspaceTaskStatuses(workspaceId) : Promise.resolve(null),
    needsLists ? readTaskLists(workspaceId) : Promise.resolve(null),
    needsMembers ? listMembers(workspaceId) : Promise.resolve(null),
  ])

  const prepared = rawItems.map((entry, index) =>
    prevalidateBatchItem(entry, index, { statuses, listsSnapshot, members }),
  )

  const invalidCount = prepared.filter((entry) => !entry.ok).length
  if (invalidCount > 0) {
    return {
      type: 'tasks_created',
      written: false,
      created_count: 0,
      error_count: invalidCount,
      results: prepared.map((entry) => (
        entry.ok
          ? {
              index: entry.index,
              title: entry.title,
              status: 'skipped',
              id: null,
              task_status: entry.patch.status ?? null,
              task_list_name: entry.taskListName,
              error: null,
            }
          : {
              index: entry.index,
              title: entry.title,
              status: 'error',
              id: null,
              task_status: null,
              task_list_name: null,
              error: entry.error,
            }
      )),
    }
  }

  const results: TaskBatchItemResult[] = []
  let createdCount = 0
  let errorCount = 0
  let abortMessage: string | null = null

  for (const entry of prepared) {
    if (!entry.ok) continue
    if (abortMessage !== null) {
      results.push({
        index: entry.index,
        title: entry.title,
        status: 'skipped',
        id: null,
        task_status: null,
        task_list_name: null,
        error: abortMessage,
      })
      continue
    }

    let createdId: string | null = null
    try {
      const obj = await createObject(workspaceId, 'task', entry.title)
      createdId = obj.id
      if (Object.keys(entry.patch).length > 0) {
        await updateTaskProps(obj.id, workspaceId, entry.patch)
      }
      createdCount += 1
      results.push({
        index: entry.index,
        title: entry.title,
        status: 'created',
        id: obj.id,
        task_status: entry.patch.status ?? null,
        task_list_name: entry.taskListName,
        error: null,
      })
    } catch (error) {
      const safe = toSafeToolError(error)
      errorCount += 1
      results.push({
        index: entry.index,
        title: entry.title,
        status: 'error',
        id: createdId,
        task_status: null,
        task_list_name: null,
        error: createdId
          ? `Task ${createdId} was created, but setting task fields failed: ${safe.message}`
          : safe.message,
      })
      if (safe.code === 'authentication_failed' || safe.code === 'permission_denied' || safe.code === 'rate_limited') {
        abortMessage = `Skipped after earlier ${safe.code}: ${safe.message}`
      }
    }
  }

  return {
    type: 'tasks_created',
    written: true,
    created_count: createdCount,
    error_count: errorCount,
    results,
  }
}

// ── append_to_daily_note ─────────────────────────────────────────────────────

export async function executeAppendToDailyNote(
  input: Record<string, unknown>,
  workspaceId: string,
  options: ClockOptions = {},
): Promise<QuickCaptureToolResult | ToolErrorResult> {
  const text = readString(input['text'] ?? input['content'])
  if (!text) return invalidInput('text is required')
  const format = readContentFormat(input)
  const timeZone = readOptionalTimeZone(input)
  if (isErrorResult(timeZone)) return timeZone

  let dateKey: string
  if (Object.hasOwn(input, 'date') && input['date'] !== undefined) {
    if (typeof input['date'] !== 'string') return invalidInput('date must be a valid date formatted YYYY-MM-DD')
    dateKey = normalizeDailyNoteDateKey(input['date'])
  } else {
    dateKey = formatDateKey(options.now?.() ?? new Date(), timeZone)
  }

  const nodes = format === 'markdown'
    ? markdownToTipTapDoc(text).document.content
    : plainTextToParagraphNodes(text)

  const existing = await findDailyNote(workspaceId, dateKey)
  if (existing) {
    await appendContentNodes(existing.id, workspaceId, nodes, { trimTrailingEmptyParagraph: true })
    return {
      type: 'daily_note_appended',
      id: existing.id,
      date: dateKey,
      object_type: existing.type,
      created: false,
    }
  }

  const created = await createDailyNote(workspaceId, dateKey)
  try {
    await setContent(created.id, workspaceId, { type: 'doc', content: nodes }, { expectedContent: null })
  } catch (error) {
    // A lost response or a concurrent edit makes rollback unsafe.
    const problem = toSafeToolError(error)
    return {
      ...problem,
      retryable: false,
      message: `Daily note ${created.id} was created. Check its contents before appending again. ${problem.message}`,
    }
  }

  return {
    type: 'daily_note_appended',
    id: created.id,
    date: dateKey,
    object_type: created.type,
    created: true,
  }
}

// ── Formatting ───────────────────────────────────────────────────────────────

function formatParsedSummary(parsed: QuickAddParsedFields): string[] {
  const details: string[] = []
  if (parsed.status) details.push(`status ${parsed.status}`)
  if (parsed.due_date) details.push(`due ${parsed.due_date}`)
  if (parsed.priority) details.push(`priority ${parsed.priority}`)
  if (parsed.task_list) details.push(`list ${parsed.task_list.name}`)
  if (parsed.assignees.length) details.push(`assigned ${parsed.assignees.map((entry) => entry.name ?? entry.id).join(', ')}`)
  if (parsed.labels.length) details.push(`labels ${parsed.labels.join(', ')}`)
  return details
}

export function formatQuickCaptureResult(result: QuickCaptureToolResult): string {
  switch (result.type) {
    case 'task_quick_added': {
      const details = formatParsedSummary(result.parsed)
      const lines = [
        `Task created: "${result.title}" (${result.id})${details.length ? ` — ${details.join(' · ')}` : ''}`,
      ]
      if (result.note) lines.push(`Note: ${result.note}`)
      return lines.join('\n')
    }
    case 'quick_add_preview': {
      const details = formatParsedSummary(result.parsed)
      const lines = [
        `Dry run (nothing written): "${result.parsed.title}"${details.length ? ` — ${details.join(' · ')}` : ''}`,
      ]
      if (result.note) lines.push(`Note: ${result.note}`)
      return lines.join('\n')
    }
    case 'tasks_created': {
      const header = result.written
        ? `Created ${result.created_count} of ${result.results.length} task(s) (${result.error_count} error(s)).`
        : `Batch validation failed: 0 task(s) created, ${result.error_count} error(s). Nothing was written.`
      const lines = [header]
      for (const item of result.results) {
        const label = item.title ? `"${item.title}"` : '(no title)'
        if (item.status === 'created') {
          lines.push(`- [${item.index}] ${label} (${item.id})${item.task_status ? ` [${item.task_status}]` : ''}${item.task_list_name ? ` in ${item.task_list_name}` : ''}`)
        } else if (item.status === 'error') {
          lines.push(`- [${item.index}] ${label}: error — ${item.error ?? 'failed'}${item.id ? ` (object ${item.id} exists)` : ''}`)
        } else {
          lines.push(`- [${item.index}] ${label}: skipped${item.error ? ` — ${item.error}` : ''}`)
        }
      }
      return lines.join('\n')
    }
    case 'daily_note_appended':
      return result.created
        ? `Created daily note ${result.date} (${result.id}) and appended content.`
        : `Appended content to daily note ${result.date} (${result.id}).`
  }
}
