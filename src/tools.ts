/**
 * tools.ts — Tool execution logic for the MCP server.
 *
 * SECURITY: Every tool call receives the workspaceId and passes it through
 * to AuroraCloud client helpers which verify ownership before any read or write.
 * No cross-workspace or cross-user data leakage is possible.
 */
import {
  listVisibleObjects,
  listVisibleObjectsPage,
  listObjectsByIds,
  getObject,
  getFullContent,
  listContentRecords,
  listCommentsForObject,
  setContent,
  appendContentText,
  appendContentNodes,
  listProperties,
  listMembers,
  readTaskLists,
  readWorkspaceTaskStatuses,
  createObject,
  updateObjectTitle,
  readContentRow,
  readPropertyRow,
  getContentJson,
  deleteObject,
  restoreObject,
  upsertProperty,
  getTaskProps,
  taskPatchRefusal,
  updateTaskProps,
  getObjectE2eeStatus,
  getWorkspaceKnowledgeHealthServer,
  reindexWorkspaceKnowledgeServer,
  getWorkspaceKnowledgeObjectServer,
  listObjectBacklinksServer,
  listWorkspaceRecentKnowledgeServer,
  listWorkspaceRelatedKnowledgeServer,
  listPlanningTasks,
  PLANNING_TASKS_MAX,
  propsToTaskProps,
  getAuthenticatedUserId,
  createPlanningTimeBlock,
  readCanvasContent,
  searchWorkspaceKnowledgePageServer,
  searchWorkspaceObjectsServer,
  listAuroraObjectTypes,
  createAuroraObjectType,
  updateAuroraObjectType,
  listAuroraTemplates,
  createAuroraTemplate,
  createAuroraObjectFromTemplate,
  getAuroraImportCapabilities,
} from './auroraClient.js'
import type {
  AuroraContentLookupEntry,
  AuroraObjectRecord,
  AuroraPropertyRecord,
  AuroraWorkspaceMember,
  AuroraTaskList,
  AuroraTaskProps,
  FullContentReadResult,
  WorkspaceKnowledgeAvailability,
  WorkspaceKnowledgeSource,
} from './auroraClient.js'
import {
  DEFAULT_GET_OBJECT_MAX_CHARS,
  MAX_GET_OBJECT_MAX_CHARS,
  MAX_GET_OBJECT_OFFSET,
  decodePageCursor,
  encodePageCursor,
  extractSectionFromDoc,
  formatCursorFooter,
  formatTruncationFooter,
  maxIsoTimestamp,
  paginateSnapshotItems,
  parseGetObjectFields,
  queryFingerprint,
  sliceBoundedText,
  type GetObjectField,
  type PageCursorPayload,
} from './pagination.js'
import {
  buildKnowledgeHealthAdvice,
  buildStaleKnowledgeNote,
  formatKnowledgeHealthText,
  formatKnowledgeReindexText,
  summarizeKnowledgeHealth,
  type KnowledgeHealthAdvice,
  type WorkspaceKnowledgeHealth,
} from './wikiHealth.js'
import {
  buildMcpComments,
  buildSavedViewRow,
  createSavedViewPaginationBoundary,
  evaluateSavedViewCandidate,
  extractBacklinkSnippet,
  formatBacklinksText,
  formatCommentsText,
  formatSavedViewRowsText,
  formatSavedViewsText,
  parseSavedViewsFromObject,
  sortSavedViewCandidates,
  toSavedViewSummary,
  type McpBacklinkItem,
  type McpCommentItem,
  type ParsedSavedView,
  type SavedViewRow,
  type SavedViewSummary,
} from './readContext.js'
import { buildWeekPlan, normalizeCanvasContent } from './planningTools.js'
import {
  isCompletedTaskStatus,
  isEncryptedMetadataValue,
  isStatusGroup,
  matchTaskStatus,
  canonicalTaskStatus,
  type TaskStatusGroup,
  type TaskStatusSource,
  type WorkspaceTaskStatuses,
} from './taskStatuses.js'
import { advanceRecurrenceChain, nextRecurrenceDue, recurrenceSuccessorId, liveRecurrenceSuccessor } from './taskRecurrence.js'
import {
  compareTaskToBoundary,
  getTaskBoundaryKey,
  isValidTaskBoundaryKey,
  matchesTaskFilters,
  readRecurrenceMarker,
  sortTaskRows,
  toTaskRow,
  type TaskFilters,
  type TaskRow,
  type TaskSort,
} from './taskQueries.js'
import type { McpCanvasReadResult, McpWeekPlan } from './planningTools.js'
import { getMcpToolCoverageAudit, getMcpWorkflowRecipes } from './toolCatalog.js'
import type { McpToolCoverageAudit, McpWorkflowRecipe } from './toolCatalog.js'
import { getToolAccessError, type ToolSelection } from './toolSelection.js'
import { readBoundedInteger, readWorkspaceSelector } from './input.js'
import {
  ARTIFACT_RUNTIME_LIBS,
  ARTIFACT_THEME_MODES,
  ARTIFACT_THEME_TOKENS,
  ARTIFACT_TIERS,
  AURORA_ASSET_URI_SCHEME,
  MAX_ARTIFACT_FRAMES,
  PRESENTATION_LAYOUTS,
  PRESENTATION_THEMES,
  TASK_PROPERTY_KEYS,
} from './auroraContract.js'
import {
  applyArtifactPatch,
  applyPresentationOperations,
  buildArtifactContent,
  buildCanvasContent,
  buildPresentationContent,
} from './visualAuthoring.js'
import { AuroraApiError, ToolConflictError, ToolInputError, toSafeToolError } from './errors.js'
import { emitDiagnosticLog } from './diagnostics.js'
import { markdownToTipTapDoc, readContentFormat, tipTapDocToMarkdown, type ContentFormat } from './markdown.js'
import {
  executeAppendToDailyNote,
  executeCreateTasks,
  executeQuickAddTask,
  formatQuickCaptureResult,
  type QuickCaptureToolResult,
} from './quickCapture.js'
import { isHiddenSystemObjectType, uncreatableObjectTypeReason } from './objectTypes.js'
import { getProjectContext, listProjectChanges } from './projectContext.js'
import {
  CUSTOM_DATABASE_RECIPES,
  assertApplicableCustomDatabasePlan,
  buildCustomDatabasePlan,
  normalizeSchemaKey,
  summarizeCustomDatabasePlan,
  validateAdditiveObjectTypePatch,
  validateCustomDatabaseSchema,
} from './customDatabases.js'
import type {
  CustomDatabasePlan,
  CustomDatabaseRecipe,
  CustomDatabaseTemplateDefault,
  CustomDatabaseTemplateDefinition,
  ObjectTypeDef,
  ObjectTypeSchema,
  PropertyValueType,
} from './customDatabases.js'
import { resolveObsidianConfig } from './obsidian/config.js'
import { openAuthorizedVault } from './obsidian/vaultAccess.js'
import { analyzeObsidianVault } from './obsidian/analyzer.js'
import {
  assertCurrentObsidianImportPlan,
  buildObsidianImportPlan,
  getObsidianImportPlanPage,
  getStoredObsidianImportPlan,
  readObsidianImportPlan,
  storeObsidianImportPlan,
  summarizeObsidianImportPlan,
  writeObsidianImportPlan,
} from './obsidian/importPlan.js'
import type { ObsidianGroupAdjustment, ObsidianImportPlanPreview } from './obsidian/importPlan.js'
import {
  decideObsidianImportConsent,
  ObsidianElicitationRequired,
  type ObsidianConsentPreview,
  type ObsidianConsentRequest,
} from './obsidian/consent.js'
import { runObsidianImportBatch, type ObsidianImportBatchResult, type ObsidianImportProgress } from './obsidian/importer.js'
import {
  readCustomDatabasePlan,
  writeCustomDatabasePlan,
} from './customDatabasePlans.js'
import { readImportJournal, summarizeImportJournal, type ObsidianImportStatus } from './obsidian/journal.js'
import type { StoredObsidianImportPlan } from './obsidian/importPlan.js'
import type {
  AuroraConnectionContext,
  Availability,
  GrantedWorkspace,
  ProjectChangesResult,
  ProjectContextResult,
  ToolErrorResult,
} from './contracts.js'

// ── Result types ─────────────────────────────────────────────────────────────

export type ToolResult =
  | { type: 'workspaces'; workspaces: GrantedWorkspace[] }
  | {
      type: 'objects'
      objects: { id: string; title: string | null; type: string; icon: string | null }[]
      next_cursor: string | null
      remaining?: number
      note?: string
    }
  | {
      type: 'object'
      object: { id: string; title: string | null; type: string; icon: string | null }
      /** The object's revision (#51): pass it back as `expected_updated_at`. */
      updated_at: string
      availability?: Availability
      content?: string | null
      total_chars?: number
      truncated?: boolean
      offset?: number
      next_offset?: number | null
      section?: string
      fields?: GetObjectField[]
      properties?: Record<string, string>
      computed_properties?: Record<string, McpComputedPropertyUnavailable>
      computed_properties_status?: 'complete' | 'unavailable'
    }
  | { type: 'created'; id: string; title: string }
  | { type: 'task_created'; id: string; title: string; status: string | null; task_list_name: string | null }
  | {
      type: 'task_updated'
      id: string
      title: string
      changed_fields: string[]
      /** The next occurrence of a recurring task this completion created or found. */
      next_occurrence?: { id: string; due_date: string; created: boolean }
      note?: string
    }
  | { type: 'object_updated'; id: string; changed_fields: string[] }
  | { type: 'updated'; id: string; title: string }
  | { type: 'deleted'; id: string }
  | { type: 'restored'; id: string; changed: boolean }
  | { type: 'content_set'; id: string }
  | {
      /** What `dry_run: true` would have written, with nothing written (#51). */
      type: 'dry_run'
      id: string
      title?: { old: string | null; new: string }
      content?: ContentReplacementSummary
    }
  | { type: 'content_appended'; id: string }
  | { type: 'property_set'; objectId: string; key: string; value: string }
  | {
      type: 'knowledge_sources'
      sources: WorkspaceKnowledgeSource[]
      next_cursor?: string | null
      remaining?: number
      note?: string
    }
  | {
      type: 'knowledge_health'
      health: WorkspaceKnowledgeHealth
      advice: KnowledgeHealthAdvice[]
      summary: string
    }
  | {
      type: 'knowledge_reindex'
      reindexed_count: number
      failed_count: number
      health: WorkspaceKnowledgeHealth
      advice: KnowledgeHealthAdvice[]
      summary: string
    }
  | {
      type: 'backlinks'
      target: { id: string; title: string | null; type: string }
      availability: WorkspaceKnowledgeAvailability
      backlinks: McpBacklinkItem[]
      next_cursor: string | null
      total: number
      remaining?: number
      note?: string
    }
  | {
      type: 'comments'
      object: { id: string; title: string | null; type: string }
      comments: McpCommentItem[]
      next_cursor: string | null
      total: number
      remaining?: number
      note?: string
    }
  | {
      type: 'saved_views'
      views: SavedViewSummary[]
      next_cursor: string | null
      total: number
      remaining?: number
      note?: string
    }
  | {
      type: 'saved_view_rows'
      view: SavedViewSummary
      availability: 'available' | 'encrypted_locked'
      rows: SavedViewRow[]
      next_cursor: string | null
      total: number
      remaining?: number
      unevaluated_filters?: string[]
      note?: string
    }
  | { type: 'mcp_tool_coverage'; audit: McpToolCoverageAudit }
  | { type: 'mcp_workflow_recipes'; recipes: McpWorkflowRecipe[] }
  | { type: 'object_types'; object_types: ObjectTypeDef[] }
  | { type: 'custom_database_recipes'; recipes: CustomDatabaseRecipe[] }
  | { type: 'custom_database_plan'; plan: CustomDatabasePlan; summary: string }
  | { type: 'custom_database_applied'; outcome: 'created' | 'updated' | 'reused'; object_type: ObjectTypeDef; template_id: string | null; plan_id: string; plan_hash: string }
  | { type: 'object_type_updated'; object_type: ObjectTypeDef }
  | { type: 'templates'; templates: { id: string; title: string | null; type: string; icon: string | null }[] }
  | { type: 'template_created'; template: { id: string; title: string | null; type: string; icon: string | null } }
  | { type: 'template_instantiated'; template_id: string; object_id: string }
  | { type: 'obsidian_import_plan'; plan: ObsidianImportPlanPreview }
  | { type: 'obsidian_import_plan_page'; page: ReturnType<typeof getObsidianImportPlanPage> }
  | { type: 'obsidian_import_confirmation_required'; plan_id: string; plan_hash: string; preview: ObsidianConsentPreview }
  | { type: 'obsidian_import_batch'; result: ObsidianImportBatchResult }
  | { type: 'obsidian_import_status'; status: ObsidianImportStatus }
  | { type: 'week_plan'; plan: McpWeekPlan }
  | {
      /** #50: one page of tasks matching the filters. */
      type: 'tasks'
      tasks: TaskRow[]
      next_cursor: string | null
      /** Matching tasks across all pages. */
      total: number
      remaining?: number
      note?: string
    }
  | {
      type: 'task'
      task: TaskRow & {
        description: string | null
        recurrence: string | null
        next_occurrence: { id: string; due_date: string | null } | null
      }
    }
  | { type: 'canvas'; canvas: McpCanvasReadResult }
  | {
      type: 'canvas_created'
      id: string
      title: string
      card_ids: string[]
      edge_ids: string[]
      frame_ids: string[]
    }
  | {
      type: 'artifact_capabilities'
      workspaceId: string
      supported: boolean
      e2eeBlocked: boolean
      tiers: string[]
      themeModes: string[]
      runtimeLibs: string[]
      maxFrames: number
      themeTokens: string[]
      presentationLayouts: string[]
      presentationThemes: string[]
      assetUriScheme: string
      scopes: string[]
    }
  | {
      type: 'artifact_created'
      id: string
      title: string
      tier: string
      kind: string
      themeMode: string
      frame_ids: string[]
    }
  | {
      type: 'artifact_updated'
      id: string
      title: string
      tier: string
      frame_ids: string[]
      changed_fields: string[]
    }
  | {
      type: 'presentation_created'
      id: string
      title: string
      theme: string
      slide_ids: string[]
    }
  | {
      type: 'presentation_updated'
      id: string
      title: string
      theme: string
      slide_ids: string[]
      applied: string[]
    }
  | { type: 'scheduled_task_block'; id: string; title: string | null; due_date: string; mode: string }
  | { type: 'members'; members: { id: string; name: string | null; email: string; role: string }[] }
  | { type: 'task_lists'; task_lists: { id: string; name: string }[]; encrypted_lists?: number; note?: string }
  | {
      type: 'task_statuses'
      statuses: string[]
      status_definitions: { id: string; group: TaskStatusGroup }[]
      source: TaskStatusSource
      note?: string
    }
  | ({ type: 'project_context' } & ProjectContextResult)
  | ({ type: 'project_changes' } & ProjectChangesResult)
  | QuickCaptureToolResult
  | { type: 'no_op'; message: string }
  | ToolErrorResult

export type McpComputedPropertyUnavailable = {
  label: string
  status: 'unavailable'
  code: 'local_evaluation_required'
}

export function buildMcpObjectPropertyResult(input: {
  rawProperties: readonly AuroraPropertyRecord[]
  schema: readonly unknown[]
  computedPropertiesStatus: 'complete' | 'unavailable'
}): {
  properties: Record<string, string>
  computed_properties: Record<string, McpComputedPropertyUnavailable>
  computed_properties_status: 'complete' | 'unavailable'
} {
  const computedLabels = new Map<string, string>()
  for (const field of input.schema) {
    if (!field || typeof field !== 'object' || Array.isArray(field)) continue
    const record = field as Record<string, unknown>
    const key = typeof record['key'] === 'string' ? record['key'] : ''
    const valueType = typeof record['value_type'] === 'string' ? record['value_type'] : ''
    if (
      !key ||
      (valueType !== 'formula' && valueType !== 'rollup' && !Object.hasOwn(record, 'computed'))
    ) continue
    computedLabels.set(
      key,
      typeof record['label'] === 'string' && record['label'] ? record['label'] : key,
    )
  }

  const properties: Record<string, string> = {}
  for (const property of input.rawProperties) {
    if (
      computedLabels.has(property.key)
      || property.value_type === 'formula'
      || property.value_type === 'rollup'
    ) {
      if (!computedLabels.has(property.key)) computedLabels.set(property.key, property.key)
      continue
    }
    properties[property.key] =
      property.value_text
      ?? property.value_date
      ?? (property.value_num != null ? String(property.value_num) : null)
      ?? (property.value_bool != null ? String(property.value_bool) : null)
      ?? property.value_ref
      ?? ''
  }

  return {
    properties,
    computed_properties: Object.fromEntries(
      [...computedLabels].map(([key, label]) => [key, {
        label,
        status: 'unavailable' as const,
        code: 'local_evaluation_required' as const,
      }]),
    ),
    computed_properties_status: input.computedPropertiesStatus,
  }
}

export type McpToolCallResult = {
  content: [{ type: 'text'; text: string }]
  structuredContent: ToolResult
  isError: boolean
}

export type ToolExecutionOptions = {
  toolSelection?: ToolSelection
  requestObsidianImportConsent?: ObsidianConsentRequest
  runObsidianImport?: (stored: StoredObsidianImportPlan, batchSize: number) => Promise<ObsidianImportBatchResult>
  now?: () => Date
  refreshClientGrants?: () => Promise<GrantedWorkspace[]>
  reportProgress?: (progress: ObsidianImportProgress) => void | Promise<void>
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length ? trimmed : null
}

function readStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean)
  if (typeof value === 'string') return value.split(',').map((v) => v.trim()).filter(Boolean)
  return []
}

function normalizeValueType(value: string): string | null {
  const v = value.toLowerCase()
  if (v === 'text' || v === 'date' || v === 'number' || v === 'boolean') return v
  return null
}

function parseBooleanValue(value: string): boolean | null {
  const v = value.trim().toLowerCase()
  if (v === 'true' || v === '1' || v === 'yes') return true
  if (v === 'false' || v === '0' || v === 'no') return false
  return null
}

function invalidInput(message: string): ToolErrorResult {
  return { type: 'error', code: 'invalid_input', message, retryable: false }
}

function notFound(message: string): ToolErrorResult {
  return { type: 'error', code: 'not_found', message, retryable: false }
}

// ── Revisions and guarded writes (#51) ───────────────────────────────────────

/**
 * An object's revision: the latest `updated_at` of the object row and its
 * property rows. A title or body change moves the object row on AuroraCloud;
 * a property change moves only its own row, so both count.
 */
function objectRevision(objectUpdatedAt: string, properties: readonly AuroraPropertyRecord[]): string {
  let latest = objectUpdatedAt
  let latestTime = Date.parse(objectUpdatedAt)
  for (const property of properties) {
    const time = property.updated_at ? Date.parse(property.updated_at) : Number.NaN
    if (!Number.isNaN(time) && (Number.isNaN(latestTime) || time > latestTime)) {
      latest = property.updated_at!
      latestTime = time
    }
  }
  return latest
}

function sameInstant(left: string, right: string): boolean {
  const a = Date.parse(left)
  const b = Date.parse(right)
  return Number.isNaN(a) || Number.isNaN(b) ? left === right : a === b
}

/** `expected_updated_at`, when given: undefined when absent, an error result when malformed. */
function readExpectedUpdatedAt(input: Record<string, unknown>): string | undefined | ToolErrorResult {
  if (!('expected_updated_at' in input) || input['expected_updated_at'] === undefined || input['expected_updated_at'] === null) return undefined
  const value = readString(input['expected_updated_at'])
  if (!value || Number.isNaN(Date.parse(value))) return invalidInput('expected_updated_at must be the updated_at value get_object returned')
  return value
}

function isErrorResult(value: unknown): value is ToolErrorResult {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'error'
}

/**
 * Reads the object and its properties now and refuses when their revision is
 * not `expected`. Call it after reading the rows the write will replace, so a
 * change made after this check is caught by those rows' own `_expected_record`.
 * Returns the object row's own `updated_at`, for a guarded title write.
 */
async function assertObjectRevision(id: string, workspaceId: string, expected: string): Promise<{ objectUpdatedAt: string; properties: AuroraPropertyRecord[] }> {
  const current = await getObject(id, workspaceId)
  if (!current) throw new ToolConflictError(`Object ${id} is no longer in this workspace.`)
  const properties = await listProperties([id], workspaceId)
  const revision = objectRevision(current.updated_at, properties)
  if (!sameInstant(revision, expected)) {
    throw new ToolConflictError(
      `Object ${id} changed on AuroraCloud after it was read (updated_at is now ${revision}). Read it again with get_object, then retry.`,
      revision,
    )
  }
  return { objectUpdatedAt: current.updated_at, properties }
}

/** The object's revision now, for a conflict that AuroraCloud raised mid-edit; null when it cannot be read. */
async function currentRevision(id: string, workspaceId: string): Promise<string | null> {
  try {
    const current = await getObject(id, workspaceId)
    return current ? objectRevision(current.updated_at, await listProperties([id], workspaceId)) : null
  } catch {
    return null
  }
}

/**
 * Runs an edit's writes in order (#51). AuroraCloud has no batch that would
 * apply them together, so when one is refused as a conflict the error names
 * the fields already saved (`saved_fields`) and carries the object's revision
 * now, like the check before the first write.
 */
type EditProgress = {
  /** A field all of whose writes landed. */
  saved: (field: string) => void
  /** A field some, but not all, of whose writes landed. */
  partlySaved: (field: string) => void
}

async function runEditSteps(id: string, workspaceId: string, steps: Array<{ fields: string[]; write: (progress: EditProgress) => Promise<void> }>): Promise<string[]> {
  const saved: string[] = []
  const partly: string[] = []
  const progress: EditProgress = {
    saved: (field) => {
      if (!saved.includes(field)) saved.push(field)
      const index = partly.indexOf(field)
      if (index >= 0) partly.splice(index, 1)
    },
    partlySaved: (field) => { if (!saved.includes(field) && !partly.includes(field)) partly.push(field) },
  }
  for (const step of steps) {
    try {
      await step.write(progress)
    } catch (error) {
      if (!(error instanceof ToolConflictError)) throw error
      const revision = await currentRevision(id, workspaceId) ?? error.currentUpdatedAt
      const notes = [
        ...(saved.length ? [`These changes were already saved before the conflict: ${saved.join(', ')}.`] : []),
        ...(partly.length ? [`These were only partly saved; read the object again before retrying: ${partly.join(', ')}.`] : []),
      ]
      throw new ToolConflictError([error.message, ...notes].join(' '), revision, saved, partly)
    }
    for (const field of step.fields) progress.saved(field)
  }
  return saved
}

/**
 * #51: reads an object's row, properties and (optionally) body so that the
 * revision handed out matches what was read. The body and properties are read
 * after the object row, so the row and the properties are read again
 * afterwards: had either moved meanwhile (a rename or body save moves the row;
 * a property save, possibly on another page of a long property list, moves
 * only that property), the read starts over. The revision then never vouches
 * for a value the caller was not shown.
 */
async function readConsistently(
  id: string,
  workspaceId: string,
  options: { content: boolean; properties?: boolean; format?: ContentFormat },
): Promise<
  | { obj: AuroraObjectRecord; properties: AuroraPropertyRecord[]; content: FullContentReadResult | null; revision: string }
  | 'not_found'
  | 'unstable'
> {
  const includeProperties = options.properties ?? true
  const snapshot = (rows: readonly AuroraPropertyRecord[]) => rows.map((row) => `${row.id}@${row.updated_at}`).sort().join('|')
  let obj = await getObject(id, workspaceId)
  if (!obj) return 'not_found'
  if (!options.content && !includeProperties) {
    return { obj, properties: [], content: null, revision: obj.updated_at }
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const content = options.content ? await getFullContent(id, workspaceId, { format: options.format }) : null
    const properties = includeProperties ? await listProperties([id], workspaceId) : []
    const again = await getObject(id, workspaceId)
    if (!again) return 'not_found'
    if (again.updated_at === obj.updated_at) {
      if (!includeProperties) {
        return { obj, properties: [], content, revision: obj.updated_at }
      }
      const propertiesAgain = await listProperties([id], workspaceId)
      if (snapshot(propertiesAgain) === snapshot(properties)) {
        return { obj, properties, content, revision: objectRevision(obj.updated_at, properties) }
      }
    }
    obj = again
  }
  return 'unstable'
}

function readOptionalCursor(
  input: Record<string, unknown>,
  fingerprint: string,
  sort: string,
): { ok: true; cursor: PageCursorPayload | null } | { ok: false; error: ToolErrorResult } {
  if (!Object.hasOwn(input, 'cursor') || input['cursor'] === undefined) {
    return { ok: true, cursor: null }
  }
  const decoded = decodePageCursor(input['cursor'], fingerprint, sort)
  if (!decoded) return { ok: false, error: invalidInput('cursor is invalid or does not match this query') }
  return { ok: true, cursor: decoded }
}

/**
 * Best-effort single-request knowledge health probe for `wiki_search` and
 * `wiki_recent` (#54). Returns a short advisory note only when the index is
 * stale or unavailable; never fails the caller if `/health` is unreachable.
 */
async function probeDegradedKnowledgeNote(workspaceId: string): Promise<string | undefined> {
  try {
    const health = await getWorkspaceKnowledgeHealthServer(workspaceId)
    return buildStaleKnowledgeNote(health) ?? undefined
  } catch {
    return undefined
  }
}

async function loadWorkspaceSavedViews(
  workspaceId: string,
  options: { sourceKind?: 'database' | 'collection'; ownerObjectId?: string } = {},
): Promise<{ views: ParsedSavedView[]; ownerNotFound?: string; invalidOwner?: string }> {
  let owners: AuroraObjectRecord[]
  if (options.ownerObjectId) {
    const owner = await getObject(options.ownerObjectId, workspaceId)
    if (!owner || owner.is_deleted) return { views: [], ownerNotFound: options.ownerObjectId }
    if (owner.type !== 'database' && owner.type !== 'collection') {
      return { views: [], invalidOwner: `${options.ownerObjectId} is not a database or collection` }
    }
    if (options.sourceKind && owner.type !== options.sourceKind) {
      return { views: [], invalidOwner: `${options.ownerObjectId} is a ${owner.type}, not a ${options.sourceKind}` }
    }
    owners = [owner]
  } else {
    const [databases, collections] = await Promise.all([
      !options.sourceKind || options.sourceKind === 'database'
        ? listVisibleObjects(workspaceId, 'database', 200, { excludeTemplates: true })
        : Promise.resolve([]),
      !options.sourceKind || options.sourceKind === 'collection'
        ? listVisibleObjects(workspaceId, 'collection', 200, { excludeTemplates: true })
        : Promise.resolve([]),
    ])
    owners = [...databases, ...collections].filter((owner) => !owner.is_template)
  }

  if (owners.length === 0) return { views: [] }
  const contentMap = await listContentRecords(owners.map((owner) => owner.id), workspaceId)
  const views: ParsedSavedView[] = []
  for (const owner of owners) {
    const entry = contentMap.get(owner.id)
    views.push(...parseSavedViewsFromObject(owner, entry?.doc ?? null, entry?.encrypted ?? false))
  }
  views.sort((left, right) => left.ownerObjectId.localeCompare(right.ownerObjectId) || left.id.localeCompare(right.id))
  return { views }
}

function unstableRead(id: string): ToolErrorResult {
  return { type: 'error', code: 'conflict', message: `Object ${id} kept changing on AuroraCloud while it was read. Try again.`, retryable: true }
}

/** `dry_run`, when given: absent or false writes; true previews; anything else (null too, as the schema is boolean) is refused before any read or write. */
function readDryRun(input: Record<string, unknown>): boolean | ToolErrorResult {
  const value = input['dry_run']
  if (value === undefined || value === false) return false
  if (value === true) return true
  return invalidInput('dry_run must be true or false')
}

/** Formatting and embedded nodes a plain-text replacement would drop, by type, for a dry run. */
function replacedFormatting(doc: Record<string, unknown> | null): string[] {
  const found = new Set<string>()
  const visit = (node: Record<string, unknown>, depth: number) => {
    const type = typeof node['type'] === 'string' ? node['type'] : null
    if (type && !(type === 'doc' && depth === 0) && !(type === 'paragraph' && depth === 1) && !(type === 'text' && depth === 2)) found.add(type)
    if (Array.isArray(node['marks'])) {
      for (const mark of node['marks'] as Record<string, unknown>[]) if (typeof mark?.['type'] === 'string') found.add(`mark:${mark['type']}`)
    }
    if (Array.isArray(node['content'])) for (const child of node['content'] as Record<string, unknown>[]) if (child && typeof child === 'object') visit(child, depth + 1)
  }
  if (doc) visit(doc, 0)
  return [...found].sort()
}

/** Top-level block texts of a stored document, for a dry-run summary. */
function documentLines(doc: Record<string, unknown> | null): string[] {
  const blocks = Array.isArray(doc?.['content']) ? doc['content'] as Record<string, unknown>[] : []
  const textOf = (node: Record<string, unknown>): string => {
    if (typeof node['text'] === 'string') return node['text']
    const children = Array.isArray(node['content']) ? node['content'] as Record<string, unknown>[] : []
    return children.map(textOf).join('')
  }
  return blocks.map(textOf)
}

const DRY_RUN_CHANGED_LINES = 5

type ContentReplacementSummary = {
  old_blocks: number
  new_blocks: number
  old_chars: number
  new_chars: number
  first_changed_lines: Array<{ line: number; old: string | null; new: string | null }>
  /** Node and mark types in the current document that the plain-text replacement drops, even where its text is unchanged. */
  replaced_formatting: string[]
}

/** What replacing `current` with `text` would change, without writing it (#51). */
function contentReplacementSummary(
  current: Record<string, unknown> | null,
  text: string,
  format: ContentFormat = 'text',
  replacementDoc?: Record<string, unknown>,
): ContentReplacementSummary {
  const oldLines = documentLines(current)
  const newLines = format === 'markdown' && replacementDoc
    ? documentLines(replacementDoc)
    : text.split('\n')
  const changed: Array<{ line: number; old: string | null; new: string | null }> = []
  for (let index = 0; index < Math.max(oldLines.length, newLines.length) && changed.length < DRY_RUN_CHANGED_LINES; index++) {
    const before = oldLines[index] ?? null
    const after = newLines[index] ?? null
    if (before !== after) changed.push({ line: index + 1, old: before, new: after })
  }
  const currentFormatting = replacedFormatting(current)
  const droppedFormatting = format === 'markdown' && replacementDoc
    ? (() => {
        const kept = new Set(replacedFormatting(replacementDoc))
        return currentFormatting.filter((entry) => !kept.has(entry))
      })()
    : currentFormatting
  return {
    old_blocks: oldLines.length,
    new_blocks: newLines.length,
    old_chars: oldLines.join('\n').length,
    new_chars: text.length,
    first_changed_lines: changed,
    replaced_formatting: droppedFormatting,
  }
}

async function loadStoredObsidianImportPlan(
  workspaceId: string,
  planId: string,
): Promise<StoredObsidianImportPlan | null> {
  const memory = getStoredObsidianImportPlan(workspaceId, planId)
  if (memory) return memory
  let config
  try { config = resolveObsidianConfig() } catch (error) {
    throw new ToolInputError(error instanceof Error ? error.message : 'Obsidian vault authorization is unavailable')
  }
  const plan = await readObsidianImportPlan(config.stateDir, planId)
  if (!plan || plan.workspaceId !== workspaceId) return null
  const vault = await openAuthorizedVault(config)
  const analysis = await analyzeObsidianVault(vault)
  try {
    assertCurrentObsidianImportPlan(plan, analysis, workspaceId, new Date(plan.createdAt))
  } catch {
    throw new ToolInputError('Obsidian import plan is stale; analyze the vault again')
  }
  storeObsidianImportPlan(plan, analysis)
  return { plan, analysis }
}

function cloneRecipe(recipe: CustomDatabaseRecipe): CustomDatabaseRecipe {
  return {
    ...recipe,
    schema: recipe.schema.map((field) => ({ ...field, ...(field.options ? { options: [...field.options] } : {}) })),
    ...(recipe.template ? {
      template: {
        ...recipe.template,
        ...(recipe.template.defaults ? { defaults: recipe.template.defaults.map((value) => ({ ...value })) } : {}),
      },
    } : {}),
  }
}

function optionalPresentation(input: Record<string, unknown>, key: 'icon' | 'color'): string | null | undefined {
  if (!Object.hasOwn(input, key)) return undefined
  const value = input[key]
  if (value === null) return null
  if (typeof value !== 'string') throw new ToolInputError(`${key} must be text or null`)
  const trimmed = value.trim()
  return trimmed || null
}

function parseObjectTypeSchema(value: unknown, existing: ObjectTypeSchema[] = []): ObjectTypeSchema[] {
  if (!Array.isArray(value)) throw new ToolInputError('schema must be an array')
  const existingByKey = new Map(existing.map((field) => [normalizeSchemaKey(field.key), field]))
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ToolInputError(`schema field ${index + 1} must be an object`)
    const raw = entry as Record<string, unknown>
    const key = normalizeSchemaKey(String(raw['key'] ?? ''))
    const current = existingByKey.get(key)
    const valueType = (typeof raw['value_type'] === 'string' ? raw['value_type'] : current?.value_type) as PropertyValueType | undefined
    if (!valueType) throw new ToolInputError(`schema field "${key}" requires value_type`)
    const label = typeof raw['label'] === 'string' ? raw['label'] : current?.label
    if (!label) throw new ToolInputError(`schema field "${key}" requires label`)
    const required = typeof raw['required'] === 'boolean' ? raw['required'] : current?.required ?? false
    const next: ObjectTypeSchema = { key, label, value_type: valueType, required }
    const copyString = (property: 'storageType' | 'targetType' | 'formula') => {
      const rawValue = raw[property]
      const fallback = current?.[property]
      if (rawValue !== undefined) {
        if (typeof rawValue !== 'string') throw new ToolInputError(`${property} for "${key}" must be text`)
        next[property] = rawValue
      } else if (fallback !== undefined) next[property] = fallback
    }
    copyString('storageType'); copyString('targetType'); copyString('formula')
    if (raw['sensitive'] !== undefined) {
      if (typeof raw['sensitive'] !== 'boolean') throw new ToolInputError(`sensitive for "${key}" must be boolean`)
      next.sensitive = raw['sensitive']
    } else if (current?.sensitive !== undefined) next.sensitive = current.sensitive
    if (raw['options'] !== undefined) {
      if (!Array.isArray(raw['options'])) throw new ToolInputError(`options for "${key}" must be an array`)
      next.options = raw['options'].map((option) => String(option))
    } else if (current?.options) next.options = [...current.options]
    return next
  })
}

function parseTemplateDefaults(value: unknown): CustomDatabaseTemplateDefault[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new ToolInputError('template defaults must be an array')
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ToolInputError(`template default ${index + 1} must be an object`)
    const raw = entry as Record<string, unknown>
    const key = readString(raw['key'])
    const valueType = readString(raw['value_type'] ?? raw['valueType']) as PropertyValueType | null
    const defaultValue = raw['value']
    if (!key || !valueType) throw new ToolInputError(`template default ${index + 1} requires key and value_type`)
    if (!['text', 'number', 'progress', 'date', 'boolean', 'relation', 'select', 'multi_select', 'url', 'email', 'phone', 'file', 'person', 'location'].includes(valueType)) {
      throw new ToolInputError(`template default "${key}" has an unsupported value_type`)
    }
    if (defaultValue !== null && typeof defaultValue !== 'string' && typeof defaultValue !== 'number' && typeof defaultValue !== 'boolean') {
      throw new ToolInputError(`template default "${key}" has an unsupported value`)
    }
    return { key, valueType, value: defaultValue }
  })
}

function parseTemplateDefinition(value: unknown): CustomDatabaseTemplateDefinition | null {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ToolInputError('template must be an object or null')
  const raw = value as Record<string, unknown>
  const title = readString(raw['title'])
  if (!title) throw new ToolInputError('template title is required')
  if (raw['body'] !== undefined && typeof raw['body'] !== 'string') throw new ToolInputError('template body must be text')
  const icon = raw['icon'] === null ? null : raw['icon'] === undefined ? undefined : readString(raw['icon'])
  return { title, ...(icon !== undefined ? { icon } : {}), ...(raw['body'] !== undefined ? { body: raw['body'] as string } : {}), ...(raw['defaults'] !== undefined ? { defaults: parseTemplateDefaults(raw['defaults']) } : {}) }
}

function parseObsidianAdjustments(value: unknown): ObsidianGroupAdjustment[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 100) throw new ToolInputError('adjustments must be an array with at most 100 items')
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ToolInputError(`adjustment ${index + 1} must be an object`)
    const raw = entry as Record<string, unknown>
    const groupId = readString(raw['group_id'])
    const action = readString(raw['action'])
    if (!groupId || !action) throw new ToolInputError(`adjustment ${index + 1} requires group_id and action`)
    if (action === 'accept' || action === 'reject') return { groupId, action }
    if (action === 'rename') {
      const name = readString(raw['name'])
      if (!name) throw new ToolInputError('rename adjustment requires name')
      return { groupId, action, name }
    }
    if (action === 'merge') {
      const mergeWithGroupId = readString(raw['merge_with_group_id'])
      if (!mergeWithGroupId) throw new ToolInputError('merge adjustment requires merge_with_group_id')
      return { groupId, action, mergeWithGroupId }
    }
    if (action === 'split') {
      const splitBy = readString(raw['split_by'])
      if (splitBy !== 'folder' && splitBy !== 'explicit_type' && splitBy !== 'property_signature') {
        throw new ToolInputError('split adjustment requires split_by: folder, explicit_type, or property_signature')
      }
      return { groupId, action, splitBy }
    }
    throw new ToolInputError(`Unknown adjustment action: ${action}`)
  })
}

function readPolicy<T extends string>(input: Record<string, unknown>, key: string, allowed: readonly T[], fallback: T): T {
  if (!Object.hasOwn(input, key)) return fallback
  const value = readString(input[key])
  if (!value || !allowed.includes(value as T)) throw new ToolInputError(`${key} must be one of: ${allowed.join(', ')}`)
  return value as T
}

function todayDateKey(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function isDateKey(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const [, yearRaw, monthRaw, dayRaw] = match
  const year = Number(yearRaw)
  const month = Number(monthRaw)
  const day = Number(dayRaw)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year
    && date.getMonth() === month - 1
    && date.getDate() === day
}

function isTimeKey(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

function weekPlanningDueDateForDay(dateKey: string, existingDueDate?: string | null): string {
  const time = existingDueDate?.match(/^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/)?.[1]
  return time ? `${dateKey}T${time}` : dateKey
}

function buildWeekPlanningTimeBlockTaskInput(input: {
  title: string
  dateKey: string
  startTime: string
  durationMinutes: number
}): { title: string; due_date: string; labels: string[]; description: string } {
  const title = input.title.trim() || 'Time block'
  const durationMinutes = Number.isFinite(input.durationMinutes) && input.durationMinutes > 0
    ? Math.round(input.durationMinutes)
    : 30
  return {
    title,
    due_date: `${input.dateKey}T${input.startTime}`,
    labels: ['time-block', `duration:${durationMinutes}m`],
    description: `Duration: ${durationMinutes} minutes`,
  }
}

function markerRule(raw: string | null): string | null {
  const marker = readRecurrenceMarker(raw)
  return marker.state === 'live' ? marker.rule : null
}


function matchTaskList(query: string, lists: AuroraTaskList[]): AuroraTaskList | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const byId = lists.find((l) => l.id.toLowerCase() === q)
  if (byId) return byId
  const exact = lists.filter((l) => l.name.trim().toLowerCase() === q)
  if (exact.length > 1) {
    throw new ToolInputError(`${exact.length} task lists are named "${query.trim()}". Pass the list's id from list_task_lists instead.`)
  }
  if (exact.length === 1) return exact[0]
  const partial = lists.filter((l) => l.name.toLowerCase().includes(q))
  return partial.length === 1 ? partial[0] : null
}

function matchMember(query: string, members: AuroraWorkspaceMember[]): AuroraWorkspaceMember | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const byIdOrEmail = members.find((m) => m.id.toLowerCase() === q || m.email.trim().toLowerCase() === q)
  if (byIdOrEmail) return byIdOrEmail
  const exact = members.filter((m) => {
    const name = m.name?.trim().toLowerCase() ?? ''
    const local = m.email.trim().toLowerCase().split('@')[0] ?? ''
    return local === q || name === q
  })
  if (exact.length > 1) {
    throw new ToolInputError(`${exact.length} workspace members match "${query.trim()}". Pass the member's email or id from list_workspace_members instead.`)
  }
  if (exact.length === 1) return exact[0]
  const partial = members.filter((m) => {
    const name = m.name?.trim().toLowerCase() ?? ''
    const email = m.email.trim().toLowerCase()
    return name.includes(q) || email.includes(q)
  })
  return partial.length === 1 ? partial[0] : null
}

function normalizePriority(value: string): string | null {
  const v = value.toLowerCase()
  if (v === 'low') return 'Low'
  if (v === 'medium') return 'Medium'
  if (v === 'high') return 'High'
  if (v === 'urgent') return 'Urgent'
  return null
}

// ── Tool execution ───────────────────────────────────────────────────────────

function normalizeConnectionContext(context: AuroraConnectionContext | string): AuroraConnectionContext {
  return typeof context === 'string'
    ? { kind: 'legacy_workspace', defaultWorkspaceId: context, workspaces: [] }
    : context
}

export function resolveWorkspace(
  context: AuroraConnectionContext,
  input: Record<string, unknown>,
): string {
  const hasSelector = Object.hasOwn(input, 'workspace_id') || Object.hasOwn(input, 'workspace_alias')

  if (context.kind === 'legacy_workspace') {
    if (!hasSelector) return context.defaultWorkspaceId
    const parsed = readWorkspaceSelector(input)
    if (!parsed.ok) throw new ToolInputError(parsed.message)
    const selector = 'workspaceId' in parsed.value ? parsed.value.workspaceId : parsed.value.workspaceAlias
    if (selector !== context.defaultWorkspaceId) {
      throw new ToolInputError('Legacy credentials are restricted to the configured workspace')
    }
    return context.defaultWorkspaceId
  }

  if (!hasSelector) {
    throw new ToolInputError('workspace_id or workspace_alias is required')
  }
  const parsed = readWorkspaceSelector(input)
  if (!parsed.ok) throw new ToolInputError(parsed.message)
  const matches = context.workspaces.filter((workspace) => (
    'workspaceId' in parsed.value
      ? workspace.workspaceId === parsed.value.workspaceId
      : workspace.alias === parsed.value.workspaceAlias
  ))
  if (matches.length !== 1) {
    throw new ToolInputError('Workspace selector does not match an available grant')
  }
  return matches[0].workspaceId
}

async function refreshClientGrants(
  context: AuroraConnectionContext,
  options: ToolExecutionOptions,
): Promise<void> {
  if (context.kind !== 'client' || !options.refreshClientGrants) return
  const workspaces = await options.refreshClientGrants()
  context.workspaces.splice(0, context.workspaces.length, ...workspaces)
}

export async function executeToolCall(
  name: string,
  input: Record<string, unknown>,
  connection: AuroraConnectionContext | string,
  options: ToolExecutionOptions = {},
): Promise<ToolResult> {
  try {
    const accessError = options.toolSelection ? getToolAccessError(name, options.toolSelection) : null
    if (accessError) return accessError
    const context = normalizeConnectionContext(connection)
    if (name === 'list_workspaces') {
      await refreshClientGrants(context, options)
      return { type: 'workspaces', workspaces: context.workspaces }
    }
    if (name === 'get_mcp_tool_coverage' || name === 'get_mcp_workflow_recipes' || name === 'get_custom_database_recipes') {
      return await executeToolCallUnsafe(name, input, context.kind === 'legacy_workspace' ? context.defaultWorkspaceId : '', options)
    }
    try {
      return await executeToolCallUnsafe(name, input, resolveWorkspace(context, input), options)
    } catch (error) {
      if (error instanceof ObsidianElicitationRequired) throw error
      if (
        !(error instanceof ToolInputError)
        || error.message !== 'Workspace selector does not match an available grant'
        || context.kind !== 'client'
        || !options.refreshClientGrants
      ) {
        throw error
      }
      await refreshClientGrants(context, options)
      return await executeToolCallUnsafe(name, input, resolveWorkspace(context, input), options)
    }
  } catch (error) {
    if (error instanceof ObsidianElicitationRequired) throw error
    return toSafeToolError(error)
  }
}

async function executeToolCallUnsafe(
  name: string,
  input: Record<string, unknown>,
  workspaceId: string,
  options: ToolExecutionOptions,
): Promise<ToolResult> {
  switch (name) {
      // ── Read tools ─────────────────────────────────────────────────────

      case 'search':
      case 'search_objects': {
        const query = String(input['query'] ?? '').trim()
        const typeFilter = input['type'] ? String(input['type']) : undefined
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 10, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)
        if (isHiddenSystemObjectType(typeFilter)) return invalidInput(`${typeFilter} objects are internal to Aurora and cannot be searched`)
        const fingerprint = queryFingerprint(name, workspaceId, { query, type: typeFilter ?? null })
        const cursorCheck = readOptionalCursor(input, fingerprint, 'relevance')
        if (!cursorCheck.ok) return cursorCheck.error

        const offset = cursorCheck.cursor?.o ?? 0
        const pageNumber = cursorCheck.cursor?.p ?? 1
        const updatedBefore = cursorCheck.cursor?.u ?? null

        try {
          const searchPage = await searchWorkspaceObjectsServer(workspaceId, query, {
            limit: limit.value,
            offset,
            type: typeFilter,
            updatedBefore,
          })
          const snapshotUpdatedAt = cursorCheck.cursor
            ? cursorCheck.cursor.u
            : maxIsoTimestamp([
                (options.now ? options.now() : new Date()).toISOString(),
                ...searchPage.items.map((item) => item.updatedAt),
              ])
          const nextOffset = offset + searchPage.rawCount
          const remaining = Math.max(0, searchPage.total - nextOffset)
          const hasMore = searchPage.hasMore && searchPage.rawCount > 0
          const nextCursor = hasMore
            ? encodePageCursor({
                q: fingerprint,
                p: pageNumber + 1,
                o: nextOffset,
                s: 'relevance',
                u: snapshotUpdatedAt,
              })
            : null
          return {
            type: 'objects',
            objects: searchPage.items.map((item) => ({
              id: item.id,
              title: item.title,
              type: item.objectType,
              icon: item.icon,
            })),
            next_cursor: nextCursor,
            ...(remaining > 0 ? { remaining } : {}),
          }
        } catch (error) {
          if (!(error instanceof AuroraApiError && error.status === 404)) throw error
        }

        // Clean 404 fallback for older AuroraCloud servers without /api/mcp/workspaces/:workspaceId/objects/search.
        const fallback = await searchWorkspaceKnowledgePageServer(workspaceId, query, {
          limit: limit.value,
          offset,
          type: typeFilter,
          updatedBefore,
        })
        const deduped = [...new Map(
          fallback.items
            .filter((source) => !isHiddenSystemObjectType(source.objectType))
            .filter((source) => !typeFilter || source.objectType === typeFilter)
            .map((source) => [source.objectId, {
              id: source.objectId,
              title: source.title,
              type: source.objectType,
              icon: source.icon,
              updatedAt: source.updatedAt,
            }]),
        ).values()]
        if (fallback.serverPaginated) {
          const snapshotUpdatedAt = cursorCheck.cursor
            ? cursorCheck.cursor.u
            : maxIsoTimestamp([
                (options.now ? options.now() : new Date()).toISOString(),
                ...deduped.map((item) => item.updatedAt),
              ])
          const nextOffset = offset + fallback.rawCount
          const remaining = fallback.total !== null ? Math.max(0, fallback.total - nextOffset) : undefined
          const hasMore = fallback.hasMore && fallback.rawCount > 0
          const nextCursor = hasMore
            ? encodePageCursor({
                q: fingerprint,
                p: pageNumber + 1,
                o: nextOffset,
                s: 'relevance',
                u: snapshotUpdatedAt,
              })
            : null
          return {
            type: 'objects',
            objects: deduped.map(({ id, title, type, icon }) => ({ id, title, type, icon })),
            next_cursor: nextCursor,
            ...(remaining !== undefined && remaining > 0 ? { remaining } : {}),
          }
        }
        const page = paginateSnapshotItems(deduped, {
          limit: limit.value,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort: 'relevance',
          getUpdatedAt: (item) => item.updatedAt,
          getId: (item) => item.id,
        })
        return {
          type: 'objects',
          objects: page.items.map(({ id, title, type, icon }) => ({ id, title, type, icon })),
          next_cursor: page.nextCursor,
          ...(page.remaining > 0 ? { remaining: page.remaining } : {}),
        }
      }

      case 'list_objects':
      case 'list_recent': {
        const typeFilter = input['type'] ? String(input['type']) : undefined
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 20, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)
        if (isHiddenSystemObjectType(typeFilter)) return invalidInput(`${typeFilter} objects are internal to Aurora and cannot be listed`)
        const fingerprint = queryFingerprint(name, workspaceId, { type: typeFilter ?? null })
        const cursorCheck = readOptionalCursor(input, fingerprint, '-updated_at')
        if (!cursorCheck.ok) return cursorCheck.error
        const page = await listVisibleObjectsPage(workspaceId, typeFilter, limit.value, {
          excludeTemplates: true,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort: '-updated_at',
        })
        const results = page.items
          .filter((o) => !o.is_template)
          .map((o) => ({ id: o.id, title: o.title, type: o.type, icon: o.icon }))
        return {
          type: 'objects',
          objects: results,
          next_cursor: page.nextCursor,
          ...(page.remaining !== undefined && page.remaining > 0 ? { remaining: page.remaining } : {}),
        }
      }

      case 'wiki_search': {
        const query = readString(input['query'])
        if (!query) return invalidInput('Query is required')
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 20, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)
        const fingerprint = queryFingerprint('wiki_search', workspaceId, { query })
        const cursorCheck = readOptionalCursor(input, fingerprint, 'relevance')
        if (!cursorCheck.ok) return cursorCheck.error
        const offset = cursorCheck.cursor?.o ?? 0
        const pageNumber = cursorCheck.cursor?.p ?? 1
        const updatedBefore = cursorCheck.cursor?.u ?? null
        const response = await searchWorkspaceKnowledgePageServer(workspaceId, query, {
          limit: limit.value,
          offset,
          updatedBefore,
        })

        let sources: WorkspaceKnowledgeSource[]
        let nextCursor: string | null
        let remaining: number | undefined
        if (response.serverPaginated) {
          const snapshotUpdatedAt = cursorCheck.cursor
            ? cursorCheck.cursor.u
            : maxIsoTimestamp([
                (options.now ? options.now() : new Date()).toISOString(),
                ...response.items.map((source) => source.updatedAt),
              ])
          const nextOffset = offset + response.rawCount
          remaining = response.total !== null ? Math.max(0, response.total - nextOffset) : undefined
          const hasMore = response.hasMore && response.rawCount > 0
          nextCursor = hasMore
            ? encodePageCursor({
                q: fingerprint,
                p: pageNumber + 1,
                o: nextOffset,
                s: 'relevance',
                u: snapshotUpdatedAt,
              })
            : null
          sources = response.items
        } else {
          const page = paginateSnapshotItems(response.items, {
            limit: limit.value,
            cursor: cursorCheck.cursor,
            fingerprint,
            sort: 'relevance',
            getUpdatedAt: (source) => source.updatedAt,
            getId: (source) => source.sourceId,
          })
          sources = page.items
          nextCursor = page.nextCursor
          remaining = page.remaining > 0 ? page.remaining : undefined
        }

        const note = !cursorCheck.cursor && sources.length <= 2
          ? await probeDegradedKnowledgeNote(workspaceId)
          : undefined
        return {
          type: 'knowledge_sources',
          sources,
          next_cursor: nextCursor,
          ...(remaining !== undefined && remaining > 0 ? { remaining } : {}),
          ...(note ? { note } : {}),
        }
      }

      case 'wiki_get_page': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object ID is required')
        const includeFullText = Boolean(input['includeFullText'])
        const source = await getWorkspaceKnowledgeObjectServer(workspaceId, id, includeFullText)
        if (!source) return notFound(`Object ${id} not found in this workspace`)
        return { type: 'knowledge_sources', sources: [source] }
      }

      case 'wiki_related': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object ID is required')
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 6, min: 1, max: 10 })
        if (!limit.ok) return invalidInput(limit.message)
        const sources = await listWorkspaceRelatedKnowledgeServer(workspaceId, id, limit.value)
        return { type: 'knowledge_sources', sources }
      }

      case 'wiki_recent': {
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 6, min: 1, max: 10 })
        if (!limit.ok) return invalidInput(limit.message)
        const sources = await listWorkspaceRecentKnowledgeServer(workspaceId, limit.value)
        const note = sources.length <= 2
          ? await probeDegradedKnowledgeNote(workspaceId)
          : undefined
        return {
          type: 'knowledge_sources',
          sources,
          ...(note ? { note } : {}),
        }
      }

      case 'wiki_health': {
        const health = await getWorkspaceKnowledgeHealthServer(workspaceId)
        return {
          type: 'knowledge_health',
          health,
          advice: buildKnowledgeHealthAdvice(health),
          summary: summarizeKnowledgeHealth(health),
        }
      }

      case 'wiki_reindex': {
        const reindexed = await reindexWorkspaceKnowledgeServer(workspaceId)
        return {
          type: 'knowledge_reindex',
          reindexed_count: reindexed.repair.reindexedObjectCount,
          failed_count: reindexed.repair.failedObjectCount,
          health: reindexed.health,
          advice: buildKnowledgeHealthAdvice(reindexed.health),
          summary: summarizeKnowledgeHealth(reindexed.health),
        }
      }

      case 'list_backlinks': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object ID is required')
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 20, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)
        const maxSnippetChars = readBoundedInteger(input, 'max_snippet_chars', { defaultValue: 120, min: 20, max: 500 })
        if (!maxSnippetChars.ok) return invalidInput(maxSnippetChars.message)
        const fingerprint = queryFingerprint('list_backlinks', workspaceId, {
          id,
          max_snippet_chars: maxSnippetChars.value,
        })
        const cursorCheck = readOptionalCursor(input, fingerprint, 'backlinks')
        if (!cursorCheck.ok) return cursorCheck.error

        const offset = cursorCheck.cursor?.o ?? 0
        const pageNumber = cursorCheck.cursor?.p ?? 1
        const updatedBefore = cursorCheck.cursor?.u ?? null

        try {
          const response = await listObjectBacklinksServer(workspaceId, id, {
            limit: limit.value,
            offset,
            updatedBefore,
            maxSnippetChars: maxSnippetChars.value,
          })
          const availability: WorkspaceKnowledgeAvailability =
            response.availability === 'encrypted' || response.availability === 'encrypted_locked'
              ? 'encrypted_locked'
              : 'available'
          // Pin the snapshot ceiling to linking objects' own updatedAt, NEVER target.updatedAt.
          const snapshotUpdatedAt = cursorCheck.cursor
            ? cursorCheck.cursor.u
            : maxIsoTimestamp(response.items.map((item) => item.updatedAt))
          const nextOffset = offset + response.rawCount
          const remaining = Math.max(0, response.total - nextOffset)
          const hasMore = response.hasMore && response.rawCount > 0
          const nextCursor = hasMore
            ? encodePageCursor({
                q: fingerprint,
                p: pageNumber + 1,
                o: nextOffset,
                s: 'backlinks',
                u: snapshotUpdatedAt,
              })
            : null

          let encryptedSources = 0
          const backlinks: McpBacklinkItem[] = response.items.map((item) => {
            if (item.encrypted) {
              encryptedSources += 1
              return {
                source_id: item.sourceId,
                title: item.title,
                snippet: null,
                deep_link: item.deepLink,
                object_type: item.objectType,
                kind: item.kind,
                encrypted: true,
              }
            }
            const snippet = item.snippet !== null && item.snippet.length > maxSnippetChars.value
              ? `${item.snippet.slice(0, maxSnippetChars.value)}…`
              : item.snippet
            return {
              source_id: item.sourceId,
              title: item.title,
              snippet,
              deep_link: item.deepLink,
              object_type: item.objectType,
              kind: item.kind,
            }
          })

          const notes: string[] = []
          if (availability === 'encrypted_locked') {
            notes.push('This workspace or object is end-to-end encrypted; server-side backlink detection cannot inspect encrypted page bodies.')
          }
          if (encryptedSources > 0) {
            notes.push(`${encryptedSources} linking object(s) have end-to-end encrypted content; their snippets are omitted.`)
          }

          return {
            type: 'backlinks',
            target: {
              id: response.target.id,
              title: response.target.title,
              type: response.target.objectType,
            },
            availability,
            backlinks,
            next_cursor: nextCursor,
            total: response.total,
            ...(remaining > 0 ? { remaining } : {}),
            ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
          }
        } catch (error) {
          if (!(error instanceof AuroraApiError && error.status === 404)) throw error
        }

        // Clean 404 fallback for older AuroraCloud servers without /api/mcp/workspaces/:workspaceId/objects/:objectId/backlinks.
        let source: WorkspaceKnowledgeSource | null
        try {
          source = await getWorkspaceKnowledgeObjectServer(workspaceId, id, false)
        } catch (error) {
          if (error instanceof AuroraApiError && error.status === 404) {
            return notFound(`Object ${id} not found in this workspace`)
          }
          throw error
        }
        if (!source) return notFound(`Object ${id} not found in this workspace`)

        const uniqueBacklinks = [...new Map(
          source.relationships
            .filter((rel) => rel.type === 'backlink' && rel.objectId !== id)
            .map((rel) => [rel.objectId, rel]),
        ).values()].sort((a, b) => a.objectId.localeCompare(b.objectId))

        // Fetch per-source updated_at (NEVER target source.updatedAt) so editing the target
        // object between page 1 and page 2 cannot wipe subsequent pages.
        let sourceObjectsById = new Map<string, AuroraObjectRecord>()
        if (uniqueBacklinks.length > 0) {
          try {
            const loadedSources = await listObjectsByIds(uniqueBacklinks.map((rel) => rel.objectId), workspaceId)
            sourceObjectsById = new Map(loadedSources.map((obj) => [obj.id, obj]))
          } catch (error) {
            if (!(error instanceof AuroraApiError && error.status === 404)) throw error
          }
        }

        const page = paginateSnapshotItems(uniqueBacklinks, {
          limit: limit.value,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort: 'backlinks',
          getUpdatedAt: (rel) => sourceObjectsById.get(rel.objectId)?.updated_at ?? null,
          getId: (rel) => rel.objectId,
          getBoundaryKey: (rel) => [rel.objectId],
          isValidBoundaryKey: (boundary) => boundary.length === 1 && typeof boundary[0] === 'string',
          compareBoundary: (rel, boundary) => rel.objectId.localeCompare(boundary[0] as string),
        })

        let contentMap = new Map<string, AuroraContentLookupEntry>()
        if (page.items.length > 0) {
          try {
            contentMap = await listContentRecords(page.items.map((item) => item.objectId), workspaceId)
          } catch (error) {
            if (!(error instanceof AuroraApiError && error.status === 403)) throw error
          }
        }

        let encryptedSources = 0
        const backlinks: McpBacklinkItem[] = page.items.map((rel) => {
          const sourceObj = sourceObjectsById.get(rel.objectId)
          const entry = contentMap.get(rel.objectId)
          if (entry?.encrypted) {
            encryptedSources += 1
            return {
              source_id: rel.objectId,
              title: rel.title && !isEncryptedMetadataValue(rel.title) ? rel.title : null,
              snippet: null,
              deep_link: `/object/${rel.objectId}`,
              ...(sourceObj ? { object_type: sourceObj.type } : {}),
              encrypted: true,
            }
          }
          const extracted = entry?.doc ? extractBacklinkSnippet(entry.doc, id, maxSnippetChars.value) : null
          return {
            source_id: rel.objectId,
            title: rel.title && !isEncryptedMetadataValue(rel.title) ? rel.title : null,
            snippet: extracted?.snippet ?? null,
            deep_link: `/object/${rel.objectId}`,
            ...(sourceObj ? { object_type: sourceObj.type } : {}),
          }
        })

        const notes: string[] = []
        if (source.availability === 'encrypted_locked') {
          notes.push('This workspace or object is end-to-end encrypted; server-side backlink detection cannot inspect encrypted page bodies.')
        }
        if (encryptedSources > 0) {
          notes.push(`${encryptedSources} linking object(s) have end-to-end encrypted content; their snippets are omitted.`)
        }

        return {
          type: 'backlinks',
          target: {
            id: source.objectId,
            title: source.title && !isEncryptedMetadataValue(source.title) ? source.title : null,
            type: source.objectType,
          },
          availability: source.availability,
          backlinks,
          next_cursor: page.nextCursor,
          total: page.total,
          ...(page.remaining > 0 ? { remaining: page.remaining } : {}),
          ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
        }
      }

      case 'list_comments': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object ID is required')
        const rawIncludeResolved = input['include_resolved']
        if (rawIncludeResolved !== undefined && typeof rawIncludeResolved !== 'boolean') {
          return invalidInput('include_resolved must be a boolean')
        }
        const includeResolved = rawIncludeResolved ?? true
        let blockId: string | undefined
        if (Object.hasOwn(input, 'block_id') && input['block_id'] !== undefined) {
          const parsedBlock = readString(input['block_id'])
          if (!parsedBlock) return invalidInput('block_id must be a non-empty string')
          blockId = parsedBlock
        }
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 20, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)
        const maxBodyChars = readBoundedInteger(input, 'max_body_chars', { defaultValue: 2000, min: 50, max: 10000 })
        if (!maxBodyChars.ok) return invalidInput(maxBodyChars.message)

        const fingerprint = queryFingerprint('list_comments', workspaceId, {
          id,
          include_resolved: includeResolved,
          block_id: blockId ?? null,
          max_body_chars: maxBodyChars.value,
        })
        const cursorCheck = readOptionalCursor(input, fingerprint, 'created_at')
        if (!cursorCheck.ok) return cursorCheck.error

        const obj = await getObject(id, workspaceId)
        if (!obj) return notFound(`Object ${id} not found in this workspace`)

        const [commentPage, members] = await Promise.all([
          listCommentsForObject(id, workspaceId),
          listMembers(workspaceId).catch(() => [] as AuroraWorkspaceMember[]),
        ])

        const needsAnchors = commentPage.items.some((item) => Boolean(item.block_id))
        let doc: Record<string, unknown> | null = null
        let contentEncrypted = false
        if (needsAnchors) {
          const contentMap = await listContentRecords([id], workspaceId).catch(() => new Map())
          const entry = contentMap.get(id)
          doc = entry?.doc ?? null
          contentEncrypted = Boolean(entry?.encrypted)
        }

        const built = buildMcpComments(commentPage.items, {
          members,
          doc,
          contentEncrypted,
          includeResolved,
          blockId,
          maxBodyChars: maxBodyChars.value,
        })

        const page = paginateSnapshotItems(built.comments, {
          limit: limit.value,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort: 'created_at',
          getUpdatedAt: (comment) => comment.updated_at,
          getId: (comment) => comment.id,
          getBoundaryKey: (comment) => [comment.created_at, comment.id],
          isValidBoundaryKey: (boundary) => (
            boundary.length === 2
            && typeof boundary[0] === 'string'
            && typeof boundary[1] === 'string'
          ),
          compareBoundary: (comment, boundary) => (
            comment.created_at.localeCompare(boundary[0] as string)
            || comment.id.localeCompare(boundary[1] as string)
          ),
        })

        const notes: string[] = []
        if (built.encryptedCount > 0) {
          notes.push(`${built.encryptedCount} comment(s) are end-to-end encrypted and their text is hidden.`)
        }
        if (contentEncrypted && needsAnchors) {
          notes.push('Object content is end-to-end encrypted, so block anchor text is hidden.')
        }
        if (commentPage.truncatedByCap) {
          notes.push('Only the first 1000 comments were scanned.')
        }

        return {
          type: 'comments',
          object: {
            id: obj.id,
            title: obj.title && !isEncryptedMetadataValue(obj.title) ? obj.title : null,
            type: obj.type,
          },
          comments: page.items,
          next_cursor: page.nextCursor,
          total: page.total,
          ...(page.remaining > 0 ? { remaining: page.remaining } : {}),
          ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
        }
      }

      case 'list_saved_views': {
        let sourceKind: 'database' | 'collection' | undefined
        if (Object.hasOwn(input, 'source_kind') && input['source_kind'] !== undefined) {
          const value = readString(input['source_kind'])
          if (value !== 'database' && value !== 'collection') {
            return invalidInput('source_kind must be database or collection')
          }
          sourceKind = value
        }
        let ownerObjectId: string | undefined
        if (Object.hasOwn(input, 'owner_object_id') && input['owner_object_id'] !== undefined) {
          const value = readString(input['owner_object_id'])
          if (!value) return invalidInput('owner_object_id must be a non-empty string')
          ownerObjectId = value
        }
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 20, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)

        const fingerprint = queryFingerprint('list_saved_views', workspaceId, {
          source_kind: sourceKind ?? null,
          owner_object_id: ownerObjectId ?? null,
        })
        const cursorCheck = readOptionalCursor(input, fingerprint, 'owner_id')
        if (!cursorCheck.ok) return cursorCheck.error

        const loaded = await loadWorkspaceSavedViews(workspaceId, { sourceKind, ownerObjectId })
        if (loaded.ownerNotFound) return notFound(`Object ${loaded.ownerNotFound} not found in this workspace`)
        if (loaded.invalidOwner) return invalidInput(loaded.invalidOwner)

        const page = paginateSnapshotItems(loaded.views, {
          limit: limit.value,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort: 'owner_id',
          getUpdatedAt: (view) => view.ownerUpdatedAt,
          getId: (view) => view.id,
          getBoundaryKey: (view) => [view.ownerObjectId, view.id],
          isValidBoundaryKey: (boundary) => (
            boundary.length === 2
            && typeof boundary[0] === 'string'
            && typeof boundary[1] === 'string'
          ),
          compareBoundary: (view, boundary) => (
            view.ownerObjectId.localeCompare(boundary[0] as string)
            || view.id.localeCompare(boundary[1] as string)
          ),
        })
        const encryptedViews = loaded.views.filter((view) => view.encrypted).length
        return {
          type: 'saved_views',
          views: page.items.map(toSavedViewSummary),
          next_cursor: page.nextCursor,
          total: page.total,
          ...(page.remaining > 0 ? { remaining: page.remaining } : {}),
          ...(encryptedViews > 0
            ? { note: `${encryptedViews} database/collection configuration(s) are end-to-end encrypted and cannot be inspected.` }
            : {}),
        }
      }

      case 'run_saved_view': {
        const viewId = readString(input['view_id'])
        const ownerObjectId = readString(input['owner_object_id'])
        const viewName = readString(input['name'])
        if (!viewId && !ownerObjectId && !viewName) {
          return invalidInput('At least one of view_id, owner_object_id, or name is required')
        }
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 20, min: 1, max: 50 })
        if (!limit.ok) return invalidInput(limit.message)
        const maxValueChars = readBoundedInteger(input, 'max_value_chars', { defaultValue: 500, min: 20, max: 10000 })
        if (!maxValueChars.ok) return invalidInput(maxValueChars.message)

        const fingerprint = queryFingerprint('run_saved_view', workspaceId, {
          view_id: viewId ?? null,
          owner_object_id: ownerObjectId ?? null,
          name: viewName?.toLowerCase() ?? null,
          max_value_chars: maxValueChars.value,
        })
        const cursorCheck = readOptionalCursor(input, fingerprint, 'view_sort')
        if (!cursorCheck.ok) return cursorCheck.error

        const loaded = await loadWorkspaceSavedViews(workspaceId, { ownerObjectId: ownerObjectId ?? undefined })
        if (loaded.ownerNotFound) return notFound(`Object ${loaded.ownerNotFound} not found in this workspace`)
        if (loaded.invalidOwner) return invalidInput(loaded.invalidOwner)

        let targetView: ParsedSavedView | undefined
        if (viewId) {
          targetView = loaded.views.find((view) => view.id === viewId)
        } else if (viewName) {
          const wanted = viewName.toLowerCase()
          const matches = loaded.views.filter((view) => view.name?.toLowerCase() === wanted)
          if (matches.length > 1) {
            return invalidInput(`Multiple saved views match "${viewName}". Specify view_id: ${matches.map((m) => m.id).join(', ')}`)
          }
          targetView = matches[0]
        } else if (ownerObjectId) {
          targetView = loaded.views[0]
        }

        if (!targetView) {
          return notFound(`Saved view ${viewId ?? viewName ?? ownerObjectId} not found in this workspace`)
        }

        const summary = toSavedViewSummary(targetView)
        if (targetView.encrypted) {
          return {
            type: 'saved_view_rows',
            view: summary,
            availability: 'encrypted_locked',
            rows: [],
            next_cursor: null,
            total: 0,
            note: 'This saved view configuration is end-to-end encrypted and cannot be evaluated by the MCP server.',
          }
        }

        let candidates: AuroraObjectRecord[] = []
        let candidateCapReached = false
        const manualIdSet = new Set(targetView.manualIds)

        if (targetView.sourceKind === 'database') {
          const dbRowType = `database-row:${targetView.ownerObjectId}`
          candidates = await listVisibleObjects(workspaceId, dbRowType, PLANNING_TASKS_MAX, { excludeTemplates: true })
          if (candidates.length === 0 && targetView.targetTypeId && !isHiddenSystemObjectType(targetView.targetTypeId)) {
            candidates = await listVisibleObjects(workspaceId, targetView.targetTypeId, PLANNING_TASKS_MAX, { excludeTemplates: true })
          }
          candidateCapReached = candidates.length >= PLANNING_TASKS_MAX
        } else if (targetView.collectionQuery) {
          const singleType = targetView.collectionQuery.typeFilters.length === 1
            ? targetView.collectionQuery.typeFilters[0]
            : undefined
          const scanned = singleType && isHiddenSystemObjectType(singleType)
            ? []
            : await listVisibleObjects(workspaceId, singleType, PLANNING_TASKS_MAX, { excludeTemplates: true })
          candidateCapReached = scanned.length >= PLANNING_TASKS_MAX
          const byId = new Map<string, AuroraObjectRecord>()
          for (const item of scanned) {
            if (item.id === targetView.ownerObjectId || item.is_template) continue
            byId.set(item.id, item)
          }
          const missingManual = targetView.manualIds.filter((manualId) => !byId.has(manualId)).slice(0, PLANNING_TASKS_MAX)
          if (missingManual.length > 0) {
            for (const manualObj of await listObjectsByIds(missingManual, workspaceId)) {
              byId.set(manualObj.id, manualObj)
            }
          }
          candidates = [...byId.values()]
        } else {
          candidates = await listObjectsByIds(targetView.manualIds.slice(0, PLANNING_TASKS_MAX), workspaceId)
          candidateCapReached = targetView.manualIds.length > PLANNING_TASKS_MAX
        }

        const allProps = candidates.length > 0
          ? await listProperties(candidates.map((item) => item.id), workspaceId, { maxPages: 100 })
          : []
        const propsByObject = new Map<string, AuroraPropertyRecord[]>()
        for (const prop of allProps) {
          const list = propsByObject.get(prop.object_id) ?? []
          list.push(prop)
          propsByObject.set(prop.object_id, list)
        }

        const now = new Date()
        const unevaluatedSet = new Set<string>()
        const matching: AuroraObjectRecord[] = []
        for (const candidate of candidates) {
          const props = propsByObject.get(candidate.id) ?? []
          if (targetView.sourceKind === 'collection' && manualIdSet.has(candidate.id)) {
            matching.push(candidate)
            continue
          }
          const evaluation = evaluateSavedViewCandidate(targetView, candidate, props, now)
          for (const key of evaluation.unevaluatedFilters) unevaluatedSet.add(key)
          if (evaluation.matches) matching.push(candidate)
        }

        const sorted = sortSavedViewCandidates(matching, propsByObject, targetView)
        const savedViewBoundary = createSavedViewPaginationBoundary(targetView, propsByObject)
        const page = paginateSnapshotItems(sorted, {
          limit: limit.value,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort: 'view_sort',
          getUpdatedAt: (item) => item.updated_at,
          ...savedViewBoundary,
        })

        const rows = page.items.map((item) => buildSavedViewRow(item, propsByObject.get(item.id) ?? [], {
          visibleProperties: targetView.visibleProperties,
          schema: targetView.schema,
          maxValueChars: maxValueChars.value,
        }))

        const notes: string[] = []
        if (candidateCapReached) {
          notes.push(`Evaluated up to ${PLANNING_TASKS_MAX} candidate objects; narrow the view or workspace scope for exhaustive results.`)
        }
        const unevaluatedFilters = [...unevaluatedSet]
        if (unevaluatedFilters.length > 0) {
          notes.push(`Filters on computed or relation fields (${unevaluatedFilters.join(', ')}) require local Aurora evaluation and did not match remotely.`)
        }
        if (rows.some((row) => row.encrypted_fields?.length)) {
          notes.push('Some row values are end-to-end encrypted and are omitted (see encrypted_fields); filters never match encrypted values.')
        }

        return {
          type: 'saved_view_rows',
          view: summary,
          availability: 'available',
          rows,
          next_cursor: page.nextCursor,
          total: page.total,
          ...(page.remaining > 0 ? { remaining: page.remaining } : {}),
          ...(unevaluatedFilters.length > 0 ? { unevaluated_filters: unevaluatedFilters } : {}),
          ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
        }
      }

      case 'get_object': {
        const id = String(input['id'] ?? '')
        const format = readContentFormat(input)
        const maxChars = readBoundedInteger(input, 'max_chars', {
          defaultValue: DEFAULT_GET_OBJECT_MAX_CHARS,
          min: 1,
          max: MAX_GET_OBJECT_MAX_CHARS,
        })
        if (!maxChars.ok) return invalidInput(maxChars.message)
        const offset = readBoundedInteger(input, 'offset', {
          defaultValue: 0,
          min: 0,
          max: MAX_GET_OBJECT_OFFSET,
        })
        if (!offset.ok) return invalidInput(offset.message)
        let section: string | undefined
        if (Object.hasOwn(input, 'section') && input['section'] !== undefined) {
          const parsedSection = readString(input['section'])
          if (!parsedSection) return invalidInput('section must be a non-empty heading string')
          section = parsedSection
        }
        const fieldsResult = parseGetObjectFields(input['fields'])
        if (!fieldsResult.ok) return invalidInput(fieldsResult.message)
        const includeContent = fieldsResult.fields.has('content')
        const includeProperties = fieldsResult.fields.has('properties')
        if (section && !includeContent) {
          return invalidInput('section requires content in fields')
        }

        const read = await readConsistently(id, workspaceId, {
          content: includeContent,
          properties: includeProperties,
          format,
        })
        if (read === 'not_found') return notFound(`Object ${id} not found in this workspace`)
        if (read === 'unstable') return unstableRead(id)
        const { obj, properties: rawProps } = read

        let propertyResult: ReturnType<typeof buildMcpObjectPropertyResult> | null = null
        if (includeProperties) {
          let schema: readonly unknown[] = []
          let computedPropertiesStatus: 'complete' | 'unavailable' = 'complete'
          if (obj.type.startsWith('custom:')) {
            try {
              const typeId = obj.type.slice('custom:'.length)
              const objectType = (await listAuroraObjectTypes(workspaceId))
                .find((candidate) => candidate.id === typeId)
              if (objectType) schema = objectType.schema
              else computedPropertiesStatus = 'unavailable'
            } catch {
              computedPropertiesStatus = 'unavailable'
            }
          } else if (obj.type.startsWith('database-row:')) {
            // Freeform schemas may exist only in a trusted client or encrypted
            // database config; this remote server must not infer/evaluate them.
            computedPropertiesStatus = 'unavailable'
          }
          propertyResult = buildMcpObjectPropertyResult({
            rawProperties: rawProps,
            schema,
            computedPropertiesStatus,
          })
        }

        let contentFields: {
          availability: Availability
          content: string | null
          total_chars?: number
          truncated?: boolean
          offset?: number
          next_offset?: number | null
          section?: string
        } | null = null

        if (includeContent) {
          const content = read.content!
          const isMarkdownDoc = format === 'markdown' && content.doc?.['type'] === 'doc'
          const renderedSourceText = content.availability === 'available' && content.text !== null
            ? (isMarkdownDoc ? tipTapDocToMarkdown(content.doc!) : content.text)
            : (content.availability === 'empty' && isMarkdownDoc ? tipTapDocToMarkdown(content.doc!) : null)
          if (renderedSourceText !== null && renderedSourceText.trim().length > 0) {
            let sourceText = renderedSourceText
            if (section) {
              const matchedSection = extractSectionFromDoc(
                content.doc,
                sourceText,
                section,
                isMarkdownDoc ? tipTapDocToMarkdown : undefined,
              )
              if (matchedSection === null) return notFound(`Section "${section}" not found in object ${id}`)
              sourceText = matchedSection
            }
            const sliced = sliceBoundedText(sourceText, { maxChars: maxChars.value, offset: offset.value })
            contentFields = {
              availability: 'available',
              content: sliced.content,
              total_chars: sliced.totalChars,
              truncated: sliced.truncated,
              ...(offset.value > 0 ? { offset: offset.value } : {}),
              ...(sliced.truncated ? { next_offset: sliced.nextOffset } : {}),
              ...(section ? { section } : {}),
            }
          } else {
            contentFields = {
              availability: content.availability,
              content: null,
              total_chars: 0,
              truncated: false,
              ...(section ? { section } : {}),
            }
          }
        }

        return {
          type: 'object',
          object: { id: obj.id, title: obj.title, type: obj.type, icon: obj.icon },
          // #51: pass this back as expected_updated_at so a write refuses if the object changed meanwhile.
          updated_at: read.revision,
          ...(fieldsResult.explicit ? { fields: [...fieldsResult.fields] } : {}),
          ...(contentFields ?? {}),
          ...(propertyResult ?? {}),
        }
      }

      case 'list_workspace_members': {
        const members = await listMembers(workspaceId)
        return { type: 'members', members }
      }

      case 'list_task_lists': {
        const snapshot = await readTaskLists(workspaceId)
        return {
          type: 'task_lists',
          task_lists: snapshot.lists.map((l) => ({ id: l.id, name: l.name })),
          ...(snapshot.encryptedCount > 0
            ? {
                encrypted_lists: snapshot.encryptedCount,
                note: `${snapshot.encryptedCount} task list(s) in this workspace are end-to-end encrypted. Their names cannot be read by the MCP server; open Aurora to see them.`,
              }
            : {}),
        }
      }

      case 'list_tasks': {
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 25, min: 1, max: 100 })
        if (!limit.ok) return invalidInput(limit.message)
        const sortRaw = readString(input['sort']) ?? 'due_date'
        if (sortRaw !== 'due_date' && sortRaw !== 'updated_at' && sortRaw !== 'priority') {
          return invalidInput('sort must be one of: due_date, updated_at, priority')
        }
        const sort: TaskSort = sortRaw
        const statusGroupRaw = readString(input['status_group'])
        if (statusGroupRaw !== null && !isStatusGroup(statusGroupRaw)) return invalidInput('status_group must be one of: todo, inProgress, done')
        for (const key of ['due_before', 'due_after'] as const) {
          const value = readString(input[key])
          if (value !== null && !isDateKey(value)) return invalidInput(`${key} must be a valid date formatted YYYY-MM-DD`)
        }
        for (const key of ['overdue', 'has_due_date', 'recurring', 'include_completed'] as const) {
          if (input[key] !== undefined && typeof input[key] !== 'boolean') return invalidInput(`${key} must be true or false`)
        }
        const fingerprint = queryFingerprint('list_tasks', workspaceId, {
          status: input['status'],
          status_group: statusGroupRaw ?? undefined,
          task_list: input['task_list'],
          assignee: input['assignee'],
          label: input['label'],
          due_before: input['due_before'],
          due_after: input['due_after'],
          overdue: input['overdue'],
          has_due_date: input['has_due_date'],
          recurring: input['recurring'],
          include_completed: input['include_completed'] === true,
          sort,
        })
        const cursorCheck = readOptionalCursor(input, fingerprint, sort)
        if (!cursorCheck.ok) return cursorCheck.error

        // A bounded number of requests whatever the page size: one task read, batched properties, statuses, lists, members.
        const [tasks, statuses, snapshot, members] = await Promise.all([
          listPlanningTasks(workspaceId),
          readWorkspaceTaskStatuses(workspaceId),
          readTaskLists(workspaceId),
          listMembers(workspaceId),
        ])
        const filters: TaskFilters = { includeCompleted: input['include_completed'] === true, today: todayDateKey() }
        const statusRaw = readString(input['status'])
        if (statusRaw !== null) filters.statuses = new Set([resolveStatus(statusRaw, statuses)])
        if (statusGroupRaw !== null) filters.statusGroup = statusGroupRaw as TaskFilters['statusGroup']
        const listQuery = readString(input['task_list'])
        if (listQuery !== null) {
          // An id outranks any name: a list whose name is encrypted is found by its exact id first.
          const sealedId = snapshot.encryptedNameIds.find((id) => id === listQuery.trim()) ?? null
          const match = sealedId ? null : matchTaskList(listQuery, snapshot.lists)
          if (!match && !sealedId) {
            return invalidInput(snapshot.encryptedCount > 0
              ? `Could not resolve task list: ${listQuery}. ${snapshot.encryptedCount} task list(s) have encrypted names; pass such a list by its exact id.`
              : `Could not resolve task list: ${listQuery}`)
          }
          filters.taskListId = match?.id ?? sealedId!
        }
        const assigneeQuery = readString(input['assignee'])
        if (assigneeQuery !== null) {
          const isMe = assigneeQuery.trim().toLowerCase() === 'me'
          const id = isMe ? await getAuthenticatedUserId() : matchMember(assigneeQuery, members)?.id
          if (!id && isMe) {
            return invalidInput('AuroraCloud does not tell this server which member "me" is when it connects with an MCP client credential. Pass your name, email or id from list_workspace_members instead.')
          }
          if (!id) return invalidInput(`Could not resolve assignee: ${assigneeQuery}`)
          filters.assigneeId = id
        }
        const label = readString(input['label'])
        if (label !== null) filters.label = label
        const dueBefore = readString(input['due_before'])
        if (dueBefore !== null) filters.dueBefore = dueBefore
        const dueAfter = readString(input['due_after'])
        if (dueAfter !== null) filters.dueAfter = dueAfter
        if (typeof input['overdue'] === 'boolean') filters.overdue = input['overdue']
        if (typeof input['has_due_date'] === 'boolean') filters.hasDueDate = input['has_due_date']
        if (typeof input['recurring'] === 'boolean') filters.recurring = input['recurring']

        const context = { statuses: statuses.judged, lists: snapshot.lists, members }
        const matching = sortTaskRows(
          tasks.map((task) => toTaskRow(task, context)).filter((row) => matchesTaskFilters(row, filters, statuses.judged)),
          sort,
        )
        const page = paginateSnapshotItems(matching, {
          limit: limit.value,
          cursor: cursorCheck.cursor,
          fingerprint,
          sort,
          getUpdatedAt: (row) => row.updated_at,
          getId: (row) => row.id,
          getBoundaryKey: (row) => getTaskBoundaryKey(row, sort),
          isValidBoundaryKey: (boundary) => isValidTaskBoundaryKey(boundary, sort),
          compareBoundary: (row, boundary) => compareTaskToBoundary(row, boundary, sort),
        })
        const notes: string[] = []
        if (tasks.length >= PLANNING_TASKS_MAX) notes.push(`Only the ${PLANNING_TASKS_MAX} most recently updated tasks are searched.`)
        const encryptedFields = [...new Set(matching.flatMap((row) => row.encrypted_fields ?? []))]
        if (encryptedFields.length > 0) {
          notes.push('Some values are end-to-end encrypted and are not shown (see encrypted_fields). Filters never match them.')
          emitDiagnosticLog({
            level: 'warning',
            logger: 'aurora-mcp.e2ee',
            event: 'encrypted_values_skipped',
            message: 'Withheld end-to-end encrypted task fields.',
            details: { area: 'tasks', fields: encryptedFields },
          })
        }
        return {
          type: 'tasks',
          tasks: page.items,
          next_cursor: page.nextCursor,
          total: page.total,
          ...(page.remaining > 0 ? { remaining: page.remaining } : {}),
          ...(notes.length ? { note: notes.join(' ') } : {}),
        }
      }

      case 'get_task': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Task ID is required')
        const [read, statuses, snapshot, members] = await Promise.all([
          readConsistently(id, workspaceId, { content: false }),
          readWorkspaceTaskStatuses(workspaceId),
          readTaskLists(workspaceId),
          listMembers(workspaceId),
        ])
        if (read === 'not_found') return notFound(`Task ${id} not found in this workspace`)
        if (read === 'unstable') return unstableRead(id)
        const { obj, properties: props } = read
        if (obj.type !== 'task') return invalidInput(`${id} is not a task`)
        const taskProps = propsToTaskProps(props, id)
        const recurrence = props.find((prop) => prop.key === TASK_PROPERTY_KEYS.recurrence)?.value_text || null
        const recurrenceNext = props.find((prop) => prop.key === TASK_PROPERTY_KEYS.recurrenceNext)?.value_text || null
        const row = toTaskRow(
          { id, title: obj.title, updated_at: obj.updated_at, ...taskProps, recurrence, recurrence_next: recurrenceNext },
          { statuses: statuses.judged, lists: snapshot.lists, members },
        )
        const encrypted = [...(row.encrypted_fields ?? [])]
        const description = taskProps.description && isEncryptedMetadataValue(taskProps.description) ? null : taskProps.description
        if (description === null && taskProps.description) encrypted.push('description')
        const readableRule = recurrence && !isEncryptedMetadataValue(recurrence) ? recurrence : null
        const completed = isCompletedTaskStatus(row.status, statuses.judged)
        // The forecast is anchored on the due date and only holds for an open
        // task: with either of them encrypted it is unknown, so none is given.
        const anchorHidden = encrypted.includes('due_date') || encrypted.includes('status')
        const next = readableRule && !completed && !anchorHidden
          ? nextRecurrenceDue(readableRule, row.due_date)
          : null
        // A completed repeating task has lost its rule; the occurrence its
        // completion created is named by its live marker. Shown while it exists.
        let made: { id: string; due_date: string | null } | null = null
        const successorId = completed ? liveRecurrenceSuccessor(props) : null
        if (successorId) {
          const successor = await getObject(successorId, workspaceId)
          if (successor && !successor.is_deleted) {
            const due = propsToTaskProps(await listProperties([successorId], workspaceId), successorId).due_date
            made = { id: successorId, due_date: due && !isEncryptedMetadataValue(due) ? due : null }
          }
        }
        if (encrypted.length > 0) {
          emitDiagnosticLog({
            level: 'warning',
            logger: 'aurora-mcp.e2ee',
            event: 'encrypted_values_skipped',
            message: 'Withheld end-to-end encrypted task fields.',
            details: { area: 'task', fields: [...new Set(encrypted)] },
          })
        }
        return {
          type: 'task',
          task: {
            ...row,
            ...(encrypted.length ? { encrypted_fields: encrypted } : {}),
            description,
            // A completed repeating task shows the rule it ran on, kept in its marker;
            // that rule never drives a forecast here.
            recurrence: readableRule ?? (completed ? markerRule(recurrenceNext) : null),
            next_occurrence: next ? { id: recurrenceSuccessorId(id, next.date), due_date: next.dueDate } : made,
            // #51: the revision to pass back to update_task as expected_updated_at, as get_object's.
            updated_at: read.revision,
          },
        }
      }

      case 'list_task_statuses': {
        const statuses = await readWorkspaceTaskStatuses(workspaceId)
        const note = TASK_STATUS_SOURCE_NOTES[statuses.source]
        return {
          type: 'task_statuses',
          statuses: statuses.statuses.map((status) => status.id),
          status_definitions: statuses.statuses.map((status) => ({ id: status.id, group: status.group })),
          source: statuses.source,
          ...(note ? { note } : {}),
        }
      }

      case 'get_mcp_tool_coverage':
        return { type: 'mcp_tool_coverage', audit: getMcpToolCoverageAudit() }

      case 'get_mcp_workflow_recipes':
        return { type: 'mcp_workflow_recipes', recipes: getMcpWorkflowRecipes() }

      case 'get_custom_database_recipes':
        return { type: 'custom_database_recipes', recipes: CUSTOM_DATABASE_RECIPES.map(cloneRecipe) }

      case 'analyze_obsidian_vault': {
        let config
        try { config = resolveObsidianConfig() } catch (error) {
          throw new ToolInputError(error instanceof Error ? error.message : 'Obsidian vault authorization is unavailable')
        }
        const vault = await openAuthorizedVault(config)
        const analysis = await analyzeObsidianVault(vault)
        const plan = buildObsidianImportPlan(analysis, workspaceId, {
          hierarchyPolicy: readPolicy(input, 'hierarchy_policy', ['spaces', 'parents', 'flatten'] as const, 'spaces'),
          collisionPolicy: readPolicy(input, 'collision_policy', ['rename', 'skip', 'fail'] as const, 'rename'),
          attachmentPolicy: readPolicy(input, 'attachment_policy', ['referenced', 'skip'] as const, 'referenced'),
          unsupportedPolicy: readPolicy(input, 'unsupported_policy', ['preserve', 'skip'] as const, 'preserve'),
          adjustments: parseObsidianAdjustments(input['adjustments']),
        })
        storeObsidianImportPlan(plan, analysis)
        await writeObsidianImportPlan(config.stateDir, plan)
        return { type: 'obsidian_import_plan', plan: summarizeObsidianImportPlan(plan) }
      }

      case 'get_obsidian_import_plan': {
        const planId = readString(input['plan_id'])
        if (!planId) return invalidInput('Plan ID is required')
        const stored = await loadStoredObsidianImportPlan(workspaceId, planId)
        if (!stored) return notFound('Obsidian import plan was not found for this workspace')
        if (Date.now() >= Date.parse(stored.plan.expiresAt)) return invalidInput('Obsidian import plan has expired; analyze the vault again')
        const section = readString(input['section']) ?? 'groups'
        if (section !== 'groups' && section !== 'entries' && section !== 'warnings') return invalidInput('section must be groups, entries, or warnings')
        const page = readBoundedInteger(input, 'page', { defaultValue: 1, min: 1, max: 10_000 })
        if (!page.ok) return invalidInput(page.message)
        const perPage = readBoundedInteger(input, 'per_page', { defaultValue: 50, min: 1, max: 100 })
        if (!perPage.ok) return invalidInput(perPage.message)
        return { type: 'obsidian_import_plan_page', page: getObsidianImportPlanPage(stored.plan, section, page.value, perPage.value) }
      }

      case 'import_obsidian_vault': {
        const planId = readString(input['plan_id'])
        const planHash = readString(input['plan_hash'])
        if (!planId || !planHash) return invalidInput('Plan ID and plan hash are required')
        if (input['confirmed'] !== undefined && typeof input['confirmed'] !== 'boolean') return invalidInput('confirmed must be a boolean')
        const batchSize = readBoundedInteger(input, 'batch_size', { defaultValue: 50, min: 1, max: 100 })
        if (!batchSize.ok) return invalidInput(batchSize.message)
        const stored = await loadStoredObsidianImportPlan(workspaceId, planId)
        if (!stored || stored.plan.planHash !== planHash) return invalidInput('The Obsidian import plan is missing or does not match the approved hash')
        const now = options.now?.() ?? new Date()
        if (now.getTime() >= Date.parse(stored.plan.expiresAt)) return invalidInput('Obsidian import plan has expired; analyze the vault again')
        const summary = summarizeObsidianImportPlan(stored.plan)
        const preview: ObsidianConsentPreview = {
          planId: summary.planId, planHash: summary.planHash,
          vaultDisplayName: summary.vaultDisplayName, workspaceId: summary.workspaceId,
          counts: {
            notes: summary.counts.notes, templates: summary.counts.templates,
            canvases: summary.counts.canvases, attachments: summary.counts.attachments,
            customGroups: summary.counts.customGroups,
          },
          policies: summary.policies,
          acceptedGroupCount: stored.plan.groups.filter((group) => group.decision === 'accept').length,
        }
        const consent = await decideObsidianImportConsent({
          confirmed: input['confirmed'], preview,
          requestConsent: options.requestObsidianImportConsent,
        })
        if (consent.outcome === 'confirmation_required') {
          return { type: 'obsidian_import_confirmation_required', plan_id: planId, plan_hash: planHash, preview }
        }
        if (consent.outcome !== 'accepted') {
          const message = consent.outcome === 'adjustment_required'
            ? 'Import not started. Re-analyze with the requested policy or group changes, then review the new plan.'
            : 'Obsidian import was not approved; no Aurora writes were performed.'
          return { type: 'no_op', message }
        }
        const run = options.runObsidianImport ?? (async (approved, size) => {
          let config
          try { config = resolveObsidianConfig() } catch (error) {
            throw new ToolInputError(error instanceof Error ? error.message : 'Obsidian vault authorization is unavailable')
          }
          const vault = await openAuthorizedVault(config)
          return runObsidianImportBatch(approved, vault, config.stateDir, {
            batchSize: size,
            onProgress: options.reportProgress,
          })
        })
        return { type: 'obsidian_import_batch', result: await run(stored, batchSize.value) }
      }

      case 'get_obsidian_import_status': {
        const planId = readString(input['plan_id'])
        if (!planId) return invalidInput('Plan ID is required')
        const stored = await loadStoredObsidianImportPlan(workspaceId, planId)
        if (!stored) return notFound('Obsidian import plan was not found for this workspace')
        let config
        try { config = resolveObsidianConfig() } catch (error) {
          throw new ToolInputError(error instanceof Error ? error.message : 'Obsidian vault authorization is unavailable')
        }
        const journal = await readImportJournal(config.stateDir, planId)
        if (journal && journal.workspaceId !== workspaceId) return notFound('Obsidian import status was not found for this workspace')
        return { type: 'obsidian_import_status', status: summarizeImportJournal(stored.plan, journal) }
      }

      case 'list_object_types': {
        const objectTypes = await listAuroraObjectTypes(workspaceId)
        return { type: 'object_types', object_types: objectTypes }
      }

      case 'plan_custom_database': {
        const recipeId = readString(input['recipe_id'])
        const recipe = recipeId ? CUSTOM_DATABASE_RECIPES.find((entry) => entry.id === recipeId) : undefined
        if (recipeId && !recipe) return invalidInput(`Unknown custom database recipe: ${recipeId}`)
        const name = readString(input['name']) ?? recipe?.name ?? null
        if (!name) return invalidInput('Custom database name is required')
        const schema = input['schema'] === undefined
          ? recipe?.schema.map((field) => ({ ...field, ...(field.options ? { options: [...field.options] } : {}) }))
          : parseObjectTypeSchema(input['schema'])
        if (!schema) return invalidInput('A free-form custom database requires a schema')
        const template = Object.hasOwn(input, 'template')
          ? parseTemplateDefinition(input['template'])
          : recipe?.template ? cloneRecipe(recipe).template ?? null : null
        const objectTypes = await listAuroraObjectTypes(workspaceId)
        const requestedIcon = optionalPresentation(input, 'icon')
        const requestedColor = optionalPresentation(input, 'color')
        const plan = buildCustomDatabasePlan({
          workspaceId, name,
          icon: requestedIcon === undefined ? recipe?.icon ?? null : requestedIcon,
          color: requestedColor === undefined ? recipe?.color ?? null : requestedColor,
          schema, template,
          source: recipe ? { kind: 'recipe', value: recipe.id } : { kind: 'free_form', value: name },
          existingTypes: objectTypes,
          assumptions: Array.isArray(input['assumptions']) ? input['assumptions'].map((entry) => String(entry).trim()).filter(Boolean).slice(0, 20) : [],
        })
        await writeCustomDatabasePlan(plan)
        return { type: 'custom_database_plan', plan, summary: summarizeCustomDatabasePlan(plan) }
      }

      case 'apply_custom_database_plan': {
        const planId = readString(input['plan_id'])
        const planHash = readString(input['plan_hash'])
        if (!planId || !planHash) return invalidInput('Plan ID and plan hash are required')
        const plan = await readCustomDatabasePlan(workspaceId, planId)
        if (!plan || plan.planHash !== planHash) return invalidInput('The custom database plan is missing, expired, or does not match the approved hash')
        const existingTypes = await listAuroraObjectTypes(workspaceId)
        const applicable = assertApplicableCustomDatabasePlan(plan, workspaceId, existingTypes)
        let objectType: ObjectTypeDef
        let outcome: 'created' | 'updated' | 'reused'
        if (applicable.outcome === 'create') {
          objectType = await createAuroraObjectType(workspaceId, {
            id: plan.operation.objectTypeId, name: plan.name, icon: plan.icon, color: plan.color, schema: plan.schema,
          })
          outcome = 'created'
        } else if (applicable.outcome === 'update') {
          objectType = await updateAuroraObjectType(workspaceId, plan.operation.objectTypeId, {
            name: plan.name, icon: plan.icon, color: plan.color, schema: plan.schema,
          })
          outcome = 'updated'
        } else {
          objectType = applicable.existing as ObjectTypeDef
          outcome = 'reused'
        }
        let templateId: string | null = null
        if (plan.template) {
          const template = await createAuroraTemplate({
            workspaceId, objectId: plan.template.objectId, type: `custom:${objectType.id}`,
            title: plan.template.title, icon: plan.template.icon, body: plan.template.body, defaults: plan.template.defaults,
          })
          templateId = template.id
        }
        return { type: 'custom_database_applied', outcome, object_type: objectType, template_id: templateId, plan_id: plan.planId, plan_hash: plan.planHash }
      }

      case 'update_object_type': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object type ID is required')
        const objectTypes = await listAuroraObjectTypes(workspaceId)
        const existing = objectTypes.find((entry) => entry.id === id)
        if (!existing) return notFound(`Object type ${id} not found in this workspace`)
        const name = Object.hasOwn(input, 'name') ? readString(input['name']) : existing.name
        if (!name) return invalidInput('Object type name cannot be empty')
        if (objectTypes.some((entry) => entry.id !== id && entry.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
          return invalidInput(`Another object type already uses the name "${name}"`)
        }
        const proposed = input['schema'] === undefined ? existing.schema : parseObjectTypeSchema(input['schema'], existing.schema)
        const normalized = validateCustomDatabaseSchema(proposed, { existingTypes: objectTypes, selfTargetType: `custom:${id}`, legacySchema: existing.schema })
        const schema = validateAdditiveObjectTypePatch(existing.schema, normalized)
        const icon = optionalPresentation(input, 'icon')
        const color = optionalPresentation(input, 'color')
        const updated = await updateAuroraObjectType(workspaceId, id, {
          name, icon: icon === undefined ? existing.icon : icon, color: color === undefined ? existing.color : color, schema,
        })
        return { type: 'object_type_updated', object_type: updated }
      }

      case 'list_templates': {
        const type = readString(input['type']) ?? undefined
        const templates = await listAuroraTemplates(workspaceId, type)
        return { type: 'templates', templates: templates.map((template) => ({ id: template.id, title: template.title, type: template.type, icon: template.icon })) }
      }

      case 'create_template': {
        const type = readString(input['type'])
        const title = readString(input['title'])
        if (!type || !title) return invalidInput('Template type and title are required')
        if (input['body'] !== undefined && typeof input['body'] !== 'string') return invalidInput('Template body must be text')
        const template = await createAuroraTemplate({
          workspaceId, objectId: readString(input['object_id']) ?? undefined, type, title,
          icon: optionalPresentation(input, 'icon'), body: input['body'] as string | undefined,
          defaults: parseTemplateDefaults(input['defaults']),
        })
        return { type: 'template_created', template: { id: template.id, title: template.title, type: template.type, icon: template.icon } }
      }

      case 'create_from_template': {
        const templateId = readString(input['template_id'])
        if (!templateId) return invalidInput('Template ID is required')
        const objectId = await createAuroraObjectFromTemplate(workspaceId, templateId, readString(input['object_id']) ?? undefined)
        return { type: 'template_instantiated', template_id: templateId, object_id: objectId }
      }

      case 'get_project_context': {
        const projectId = readString(input['project_id'])
        const query = readString(input['query'])
        if ((projectId === null) === (query === null)) {
          return invalidInput('Exactly one of project_id or query is required')
        }
        const activityDays = readBoundedInteger(input, 'activity_days', { defaultValue: 14, min: 1, max: 90 })
        if (!activityDays.ok) return invalidInput(activityDays.message)
        const taskLimit = readBoundedInteger(input, 'task_limit', { defaultValue: 20, min: 1, max: 50 })
        if (!taskLimit.ok) return invalidInput(taskLimit.message)
        const sourceLimit = readBoundedInteger(input, 'source_limit', { defaultValue: 10, min: 1, max: 25 })
        if (!sourceLimit.ok) return invalidInput(sourceLimit.message)
        const result = await getProjectContext(workspaceId, {
          ...(projectId ? { projectId } : { query: query as string }),
          activityDays: activityDays.value,
          taskLimit: taskLimit.value,
          sourceLimit: sourceLimit.value,
        })
        return { type: 'project_context', ...result }
      }

      case 'list_project_changes': {
        const projectId = readString(input['project_id'])
        if (!projectId) return invalidInput('project_id is required')
        const cursor = readString(input['cursor'])
        if (!cursor) return invalidInput('cursor is required')
        const limit = readBoundedInteger(input, 'limit', { defaultValue: 50, min: 1, max: 100 })
        if (!limit.ok) return invalidInput(limit.message)
        const result = await listProjectChanges(workspaceId, { projectId, cursor, limit: limit.value })
        return { type: 'project_changes', ...result }
      }

      case 'list_week_plan': {
        const anchorDate = readString(input['anchor_date']) ?? todayDateKey()
        if (!isDateKey(anchorDate)) {
          return invalidInput('anchor_date must be a valid date formatted YYYY-MM-DD')
        }

        const includeUnscheduled = input['include_unscheduled'] !== false
        const unscheduledLimit = readBoundedInteger(input, 'unscheduled_limit', { defaultValue: 12, min: 1, max: 50 })
        if (!unscheduledLimit.ok) return invalidInput(unscheduledLimit.message)
        const [tasks, statuses] = await Promise.all([listPlanningTasks(workspaceId), readWorkspaceTaskStatuses(workspaceId)])
        return {
          type: 'week_plan',
          plan: buildWeekPlan(tasks.map((task) => ({
            id: task.id,
            title: task.title,
            status: task.status,
            due_date: task.due_date,
            updated_at: task.updated_at,
            labels: task.labels,
          })), {
            anchorDate,
            includeUnscheduled,
            unscheduledLimit: unscheduledLimit.value,
            isDone: (status) => isCompletedTaskStatus(status, statuses.judged),
          }),
        }
      }

      case 'read_canvas': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Canvas object ID is required')
        const result = await readCanvasContent(workspaceId, id)
        if (!result) return notFound(`Canvas ${id} not found in this workspace`)
        const includeText = input['include_text'] !== false
        return {
          type: 'canvas',
          canvas: normalizeCanvasContent(
            { id: result.object.id, title: result.object.title, type: result.object.type },
            result.contentJson,
            { includeText },
          ),
        }
      }

      case 'schedule_task_block': {
        const mode = readString(input['mode'])
        const date = readString(input['date'])
        if (mode !== 'schedule_existing_task' && mode !== 'create_time_block') {
          return invalidInput('mode must be schedule_existing_task or create_time_block')
        }
        if (!date || !isDateKey(date)) {
          return invalidInput('date must be a valid date formatted YYYY-MM-DD')
        }

        const startTime = readString(input['start_time'])
        if (startTime && !isTimeKey(startTime)) {
          return invalidInput('start_time must be a valid time formatted HH:mm')
        }

        if (mode === 'schedule_existing_task') {
          const taskId = readString(input['task_id'])
          if (!taskId) return invalidInput('task_id is required for schedule_existing_task')

          const object = await getObject(taskId, workspaceId)
          if (!object) return notFound(`Object ${taskId} not found in this workspace`)
          if (object.type !== 'task') return invalidInput(`${taskId} is not a task`)

          const props = await getTaskProps(taskId, workspaceId)
          const statuses = await readWorkspaceTaskStatuses(workspaceId)
          if (isCompletedTaskStatus(props.status, statuses.judged)) return invalidInput('Completed tasks cannot be scheduled')

          const dueDate = startTime ? `${date}T${startTime}` : weekPlanningDueDateForDay(date, props.due_date)
          await updateTaskProps(taskId, workspaceId, { due_date: dueDate })
          return { type: 'scheduled_task_block', id: taskId, title: object.title, due_date: dueDate, mode }
        }

        const title = readString(input['title'])
        if (!title) return invalidInput('title is required for create_time_block')

        const durationRaw = input['duration_minutes']
        if (
          durationRaw !== undefined
          && (typeof durationRaw !== 'number' || !Number.isFinite(durationRaw) || durationRaw <= 0)
        ) {
          return invalidInput('duration_minutes must be a positive number')
        }

        const blockInput = buildWeekPlanningTimeBlockTaskInput({
          title,
          dateKey: date,
          startTime: startTime ?? '09:00',
          durationMinutes: typeof durationRaw === 'number' ? durationRaw : 30,
        })
        const object = await createPlanningTimeBlock(workspaceId, {
          title: blockInput.title,
          dueDate: blockInput.due_date,
          labels: blockInput.labels,
          description: blockInput.description,
        })
        return { type: 'scheduled_task_block', id: object.id, title: object.title, due_date: blockInput.due_date, mode }
      }

      // ── Write tools ────────────────────────────────────────────────────

      case 'get_artifact_capabilities': {
        const capabilities = await getAuroraImportCapabilities(workspaceId)
        const artifacts = capabilities.artifacts
        if (!artifacts) {
          emitDiagnosticLog({
            level: 'warning',
            logger: 'aurora-mcp.fallback',
            event: 'artifact_capabilities_fallback',
            message: 'AuroraCloud did not return artifact capability metadata; using contract defaults.',
            details: { area: 'artifact_capabilities' },
          })
        }
        return {
          type: 'artifact_capabilities',
          workspaceId: capabilities.workspaceId,
          supported: artifacts?.supported ?? true,
          e2eeBlocked: artifacts?.e2eeBlocked ?? capabilities.e2ee.importBlocked,
          tiers: artifacts?.tiers ?? [...ARTIFACT_TIERS],
          themeModes: artifacts?.themeModes ?? [...ARTIFACT_THEME_MODES],
          runtimeLibs: artifacts?.runtimeLibs ?? [...ARTIFACT_RUNTIME_LIBS],
          maxFrames: artifacts?.maxFrames ?? MAX_ARTIFACT_FRAMES,
          themeTokens: artifacts?.themeTokens ?? [...ARTIFACT_THEME_TOKENS],
          presentationLayouts: artifacts?.presentationLayouts ?? [...PRESENTATION_LAYOUTS],
          presentationThemes: artifacts?.presentationThemes ?? [...PRESENTATION_THEMES],
          assetUriScheme: artifacts?.assetUriScheme ?? AURORA_ASSET_URI_SCHEME,
          scopes: capabilities.scopes,
        }
      }

      case 'create_artifact': {
        const title = readString(input['title'])
        if (!title) return invalidInput('Artifact title is required')
        const content = buildArtifactContent(input)
        const created = await createObject(workspaceId, 'artifact', title)
        try {
          await setContent(created.id, workspaceId, content as unknown as Record<string, unknown>)
        } catch (error) {
          await deleteObject(created.id, workspaceId).catch(() => undefined)
          throw error
        }
        return {
          type: 'artifact_created',
          id: created.id,
          title: created.title ?? title,
          tier: content.tier,
          kind: content.kind,
          themeMode: content.themeMode,
          frame_ids: content.frames.map((frame) => frame.id),
        }
      }

      case 'update_artifact': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Artifact object ID is required')
        let newTitle: string | undefined
        if (Object.hasOwn(input, 'title')) {
          const parsedTitle = readString(input['title'])
          if (!parsedTitle) return invalidInput('title must be a non-empty string')
          newTitle = parsedTitle
        }

        const expectedUpdatedAt = readExpectedUpdatedAt(input)
        if (isErrorResult(expectedUpdatedAt)) return expectedUpdatedAt

        const obj = await getObject(id, workspaceId)
        if (!obj) return notFound(`Object ${id} not found in this workspace`)
        if (obj.type !== 'artifact') return invalidInput(`${id} is not an artifact`)
        if (await getObjectE2eeStatus(id, workspaceId)) {
          return invalidInput('Object content is end-to-end encrypted and cannot be modified by the MCP server')
        }

        const contentRow = expectedUpdatedAt !== undefined ? await readContentRow(id, workspaceId) : undefined
        const existingContent = await getContentJson(id, workspaceId)
        if (!existingContent) return invalidInput(`Artifact ${id} has no readable content to patch`)

        const { content: nextContent, changedFields } = applyArtifactPatch(existingContent, input)
        if (!changedFields.length && newTitle === undefined) {
          return { type: 'no_op', message: 'No artifact fields were provided to update.' }
        }

        const guarded = expectedUpdatedAt !== undefined ? await assertObjectRevision(id, workspaceId, expectedUpdatedAt) : undefined
        const allChanged: string[] = []
        const steps: Array<{ fields: string[]; write: () => Promise<void> }> = []
        if (newTitle !== undefined) {
          const titleToWrite = newTitle
          allChanged.push('title')
          steps.push({
            fields: ['title'],
            write: () => updateObjectTitle(id, titleToWrite, workspaceId, guarded ? { expectedObjectUpdatedAt: guarded.objectUpdatedAt } : {}),
          })
        }
        if (changedFields.length > 0) {
          allChanged.push(...changedFields)
          steps.push({
            fields: changedFields,
            write: () => setContent(id, workspaceId, nextContent as unknown as Record<string, unknown>, contentRow === undefined ? {} : { expectedContent: contentRow }),
          })
        }
        await runEditSteps(id, workspaceId, steps)
        return {
          type: 'artifact_updated',
          id,
          title: newTitle ?? obj.title ?? '',
          tier: nextContent.tier,
          frame_ids: nextContent.frames.map((frame) => frame.id),
          changed_fields: allChanged,
        }
      }

      case 'create_presentation': {
        const title = readString(input['title'])
        if (!title) return invalidInput('Presentation title is required')
        const content = buildPresentationContent(input)
        const created = await createObject(workspaceId, 'presentation', title)
        try {
          await setContent(created.id, workspaceId, content as unknown as Record<string, unknown>)
        } catch (error) {
          await deleteObject(created.id, workspaceId).catch(() => undefined)
          throw error
        }
        return {
          type: 'presentation_created',
          id: created.id,
          title: created.title ?? title,
          theme: content.theme,
          slide_ids: content.slides.map((slide) => slide.id),
        }
      }

      case 'update_presentation': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Presentation object ID is required')
        let newTitle: string | undefined
        if (Object.hasOwn(input, 'title')) {
          const parsedTitle = readString(input['title'])
          if (!parsedTitle) return invalidInput('title must be a non-empty string')
          newTitle = parsedTitle
        }

        const expectedUpdatedAt = readExpectedUpdatedAt(input)
        if (isErrorResult(expectedUpdatedAt)) return expectedUpdatedAt

        const obj = await getObject(id, workspaceId)
        if (!obj) return notFound(`Object ${id} not found in this workspace`)
        if (obj.type !== 'presentation') return invalidInput(`${id} is not a presentation`)
        if (await getObjectE2eeStatus(id, workspaceId)) {
          return invalidInput('Object content is end-to-end encrypted and cannot be modified by the MCP server')
        }

        const contentRow = expectedUpdatedAt !== undefined ? await readContentRow(id, workspaceId) : undefined
        const existingContent = await getContentJson(id, workspaceId) ?? { type: 'presentation', theme: 'aurora', slides: [] }
        const { content: nextContent, applied } = applyPresentationOperations(existingContent, input['operations'])

        const guarded = expectedUpdatedAt !== undefined ? await assertObjectRevision(id, workspaceId, expectedUpdatedAt) : undefined
        const steps: Array<{ fields: string[]; write: () => Promise<void> }> = []
        if (newTitle !== undefined) {
          const titleToWrite = newTitle
          steps.push({
            fields: ['title'],
            write: () => updateObjectTitle(id, titleToWrite, workspaceId, guarded ? { expectedObjectUpdatedAt: guarded.objectUpdatedAt } : {}),
          })
        }
        steps.push({
          fields: ['slides'],
          write: () => setContent(id, workspaceId, nextContent as unknown as Record<string, unknown>, contentRow === undefined ? {} : { expectedContent: contentRow }),
        })
        await runEditSteps(id, workspaceId, steps)
        return {
          type: 'presentation_updated',
          id,
          title: newTitle ?? obj.title ?? '',
          theme: nextContent.theme,
          slide_ids: nextContent.slides.map((slide) => slide.id),
          applied: newTitle !== undefined ? ['set_title', ...applied] : applied,
        }
      }

      case 'create_canvas': {
        const title = readString(input['title'])
        if (!title) return invalidInput('Canvas title is required')
        const content = buildCanvasContent(input)
        const created = await createObject(workspaceId, 'canvas', title)
        try {
          await setContent(created.id, workspaceId, content as unknown as Record<string, unknown>)
        } catch (error) {
          await deleteObject(created.id, workspaceId).catch(() => undefined)
          throw error
        }
        return {
          type: 'canvas_created',
          id: created.id,
          title: created.title ?? title,
          card_ids: content.cards.map((card) => card.id),
          edge_ids: content.edges.map((edge) => edge.id),
          frame_ids: content.frames.map((frame) => frame.id),
        }
      }

      case 'create_object': {
        const type = String(input['type'] ?? 'page')
        if (type === 'task') return invalidInput('Use create_task for tasks')
        const refusal = uncreatableObjectTypeReason(type)
        if (refusal) return invalidInput(refusal)
        const title = String(input['title'] ?? 'Untitled')
        const obj = await createObject(workspaceId, type, title)
        return { type: 'created', id: obj.id, title: obj.title ?? title }
      }

      case 'create_task': {
        const title = readString(input['title'])
        if (!title) return invalidInput('Task title is required')

        // Resolve task fields before creating, so a bad status or list creates nothing.
        const resolved = await resolveTaskInput(input, workspaceId)
        const patch = resolved.patch
        const obj = await createObject(workspaceId, 'task', title)
        if (Object.keys(patch).length > 0) {
          await updateTaskProps(obj.id, workspaceId, patch)
        }

        const taskListName = resolved.taskList?.name ?? null

        return { type: 'task_created', id: obj.id, title, status: patch.status ?? null, task_list_name: taskListName }
      }

      case 'quick_add_task':
        return executeQuickAddTask(input, workspaceId, options)

      case 'create_tasks':
        return executeCreateTasks(input, workspaceId)

      case 'update_task': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Task ID is required')

        const expectedUpdatedAt = readExpectedUpdatedAt(input)
        if (isErrorResult(expectedUpdatedAt)) return expectedUpdatedAt

        const obj = await getObject(id, workspaceId)
        if (!obj) return notFound(`Object ${id} not found in this workspace`)
        if (obj.type !== 'task') return invalidInput(`${id} is not a task`)

        const changedFields: string[] = []
        // Resolved first, so an unknown status or list changes nothing.
        const resolved = await resolveTaskInput(input, workspaceId)
        const patch = resolved.patch
        const newTitle = 'title' in input ? readString(input['title']) : undefined
        if ('title' in input && !newTitle) return invalidInput('Task title cannot be empty')
        // #51: checked just before the first write; the title write is also guarded by AuroraCloud.
        const checked = expectedUpdatedAt === undefined ? undefined : await assertObjectRevision(id, workspaceId, expectedUpdatedAt)

        // With expected_updated_at each property write goes only over the row
        // the check read (#51).
        const fieldOfKey: Record<string, string> = {
          status: 'status', priority: 'priority', due_date: 'due_date', assignee: 'assignees', assignees: 'assignees',
          tags: 'labels', labels: 'labels', description: 'description', task_list_id: 'task_list',
        }
        const propertyFields = [
          ...(patch.priority !== undefined ? ['priority'] : []),
          ...(patch.due_date !== undefined ? ['due_date'] : []),
          ...(patch.assignees !== undefined ? ['assignees'] : []),
          ...(patch.labels !== undefined ? ['labels'] : []),
          ...(patch.description !== undefined ? ['description'] : []),
          ...(patch.task_list_id !== undefined ? ['task_list'] : []),
          ...(patch.status !== undefined ? ['status'] : []),
        ]
        // Refused before the title is written, so a refusal changes nothing.
        if (newTitle && (patch.assignees !== undefined || patch.labels !== undefined)) {
          const refusal = taskPatchRefusal(patch, checked?.properties ?? await listProperties([id], workspaceId))
          if (refusal) return invalidInput(refusal)
        }
        // The title goes first and the status last, so no conflict can stop
        // the edit after the task is marked done and before its next occurrence.
        // Property rows are guarded by their own times, which the title write does not move.
        const saved = await runEditSteps(id, workspaceId, [
          ...(newTitle ? [{
            fields: ['title'],
            write: () => updateObjectTitle(id, newTitle, workspaceId, checked ? { expectedObjectUpdatedAt: checked.objectUpdatedAt } : {}),
          }] : []),
          ...(Object.keys(patch).length > 0 ? [{
            fields: propertyFields,
            write: (progress: EditProgress) => updateTaskProps(id, workspaceId, patch, {
              existingObject: obj,
              ...(checked ? {
                guardedProperties: checked.properties,
                onSaved: (key: string, complete: boolean) => {
                  const field = fieldOfKey[key] ?? key
                  if (complete) progress.saved(field)
                  else progress.partlySaved(field)
                },
              } : {}),
            }),
          }] : []),
        ])
        if (saved.includes('title')) changedFields.push('title')
        for (const field of propertyFields) if (saved.includes(field)) changedFields.push(field)

        // Completing a recurring task creates its next occurrence, as the app does.
        if (patch.status) {
          const statuses = await resolved.statuses()
          if (isCompletedTaskStatus(patch.status, statuses.judged)) {
            const advance = await advanceRecurrenceChain(workspaceId, id, statuses.judged)
            if (advance.kind === 'created' || advance.kind === 'existing') {
              return {
                type: 'task_updated',
                id,
                title: obj.title ?? id,
                changed_fields: changedFields,
                next_occurrence: { id: advance.occurrenceId, due_date: advance.dueDate, created: advance.kind === 'created' },
              }
            }
            if (advance.kind === 'encrypted') {
              return {
                type: 'task_updated',
                id,
                title: obj.title ?? id,
                changed_fields: changedFields,
                note: 'This recurring task is end-to-end encrypted, so the MCP server could not create its next occurrence. Open Aurora to continue the series.',
              }
            }
          }
        }

        return { type: 'task_updated', id, title: obj.title ?? id, changed_fields: changedFields }
      }

      case 'update_object_title': {
        const id = String(input['id'] ?? '')
        const title = String(input['title'] ?? '')
        await updateObjectTitle(id, title, workspaceId)
        return { type: 'updated', id, title }
      }

      case 'update_object': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object ID is required')
        const format = readContentFormat(input)
        const expectedUpdatedAt = readExpectedUpdatedAt(input)
        if (isErrorResult(expectedUpdatedAt)) return expectedUpdatedAt
        const dryRun = readDryRun(input)
        if (isErrorResult(dryRun)) return dryRun

        const obj = await getObject(id, workspaceId)
        if (!obj) return notFound(`Object ${id} not found in this workspace`)

        const hasContentUpdate = 'text' in input || 'content' in input
        // Pre-check E2EE before any write so a mixed title+content update fails
        // atomically instead of leaving the title written and the content write blocked.
        if (hasContentUpdate) {
          const e2ee = await getObjectE2eeStatus(id, workspaceId)
          if (e2ee) return invalidInput('Object content is end-to-end encrypted and cannot be modified by the MCP server')
        }
        const title = 'title' in input ? readString(input['title']) : undefined
        if ('title' in input && !title) return invalidInput('Object title cannot be empty')
        const text = hasContentUpdate ? readString(input['text'] ?? input['content']) : undefined
        if (hasContentUpdate && !text) return invalidInput('Object content cannot be empty')
        const nextDoc = text != null
          ? (format === 'markdown' ? markdownToTipTapDoc(text).document : textToTipTapDoc(text))
          : undefined

        // The row the content write replaces is read before the check, so a later change fails its guard.
        const contentRow = expectedUpdatedAt !== undefined && hasContentUpdate ? await readContentRow(id, workspaceId) : undefined
        const objectUpdatedAt = expectedUpdatedAt === undefined ? undefined : (await assertObjectRevision(id, workspaceId, expectedUpdatedAt)).objectUpdatedAt

        if (dryRun) {
          return {
            type: 'dry_run',
            id,
            ...(title ? { title: { old: obj.title, new: title } } : {}),
            ...(text ? { content: contentReplacementSummary(await getContentJson(id, workspaceId), text, format, nextDoc) } : {}),
          }
        }

        // A body write moves the object row, so the guarded title goes first; a
        // conflict on the body then says that the title was saved (#51).
        const changedFields = await runEditSteps(id, workspaceId, [
          ...(title ? [{
            fields: ['title'],
            write: () => updateObjectTitle(id, title, workspaceId, objectUpdatedAt === undefined ? {} : { expectedObjectUpdatedAt: objectUpdatedAt }),
          }] : []),
          ...(nextDoc ? [{
            fields: ['content'],
            write: () => setContent(id, workspaceId, nextDoc, contentRow === undefined ? {} : { expectedContent: contentRow }),
          }] : []),
        ])

        return changedFields.length
          ? { type: 'object_updated', id, changed_fields: changedFields }
          : { type: 'no_op', message: `No updates supplied for ${id}` }
      }

      case 'set_content': {
        const id = String(input['id'] ?? '')
        const text = String(input['text'] ?? '')
        const format = readContentFormat(input)
        const expectedUpdatedAt = readExpectedUpdatedAt(input)
        if (isErrorResult(expectedUpdatedAt)) return expectedUpdatedAt
        const dryRun = readDryRun(input)
        if (isErrorResult(dryRun)) return dryRun
        const doc = format === 'markdown' ? markdownToTipTapDoc(text).document : textToTipTapDoc(text)
        const contentRow = expectedUpdatedAt !== undefined ? await readContentRow(id, workspaceId) : undefined
        if (expectedUpdatedAt !== undefined) await assertObjectRevision(id, workspaceId, expectedUpdatedAt)
        if (dryRun) {
          const current = await getContentJson(id, workspaceId)
          if (current === null && !await getObject(id, workspaceId)) return notFound(`Object ${id} not found in this workspace`)
          return { type: 'dry_run', id, content: contentReplacementSummary(current, text, format, doc) }
        }
        await runEditSteps(id, workspaceId, [{
          fields: ['content'],
          write: () => setContent(id, workspaceId, doc, contentRow === undefined ? {} : { expectedContent: contentRow }),
        }])
        return { type: 'content_set', id }
      }

      case 'append_block': {
        const id = readString(input['id'])
        const text = readString(input['text'] ?? input['content'])
        const format = readContentFormat(input)
        if (!id) return invalidInput('Object ID is required')
        if (!text) return invalidInput('Text is required')
        if (format === 'markdown') {
          await appendContentNodes(id, workspaceId, markdownToTipTapDoc(text).document.content)
        } else {
          await appendContentText(id, workspaceId, text)
        }
        return { type: 'content_appended', id }
      }

      case 'append_to_daily_note':
        return executeAppendToDailyNote(input, workspaceId, options)

      case 'delete_object': {
        const id = String(input['id'] ?? '')
        await deleteObject(id, workspaceId)
        return { type: 'deleted', id }
      }

      case 'restore_object': {
        const id = readString(input['id'])
        if (!id) return invalidInput('Object ID is required')
        return { type: 'restored', id, changed: await restoreObject(id, workspaceId) }
      }

      case 'set_property': {
        const objectId = readString(input['object_id'])
        if (!objectId) return invalidInput('Object ID is required')
        const key = readString(input['key'])
        if (!key) return invalidInput('Property key is required')
        const valueTypeRaw = readString(input['value_type']) ?? 'text'
        const valueType = normalizeValueType(valueTypeRaw)
        if (!valueType) return invalidInput('value_type must be one of: text, date, number, boolean')
        // For text, an empty string is a legitimate value (clearing). For other
        // types, an empty string is invalid. `value` may be undefined or null.
        const rawValue = input['value']
        if (rawValue === undefined || rawValue === null) {
          return invalidInput('Property value is required')
        }
        const valueStr = typeof rawValue === 'string' ? rawValue : String(rawValue)
        if (valueType !== 'text' && valueStr.trim() === '') {
          return invalidInput(`Property value is required for value_type ${valueType}`)
        }
        if (valueType === 'number' && !Number.isFinite(Number(valueStr))) {
          return invalidInput(`value must be a finite number for value_type number (got "${valueStr}")`)
        }
        if (valueType === 'boolean' && parseBooleanValue(valueStr) === null) {
          return invalidInput(`value must be true/false/1/0/yes/no for value_type boolean (got "${valueStr}")`)
        }
        const expectedUpdatedAt = readExpectedUpdatedAt(input)
        if (isErrorResult(expectedUpdatedAt)) return expectedUpdatedAt
        // The row this write replaces is read before the check, so a later change fails its guard.
        const propertyRow = expectedUpdatedAt !== undefined ? await readPropertyRow(objectId, workspaceId, key) : undefined
        if (expectedUpdatedAt !== undefined) await assertObjectRevision(objectId, workspaceId, expectedUpdatedAt)
        await runEditSteps(objectId, workspaceId, [{
          fields: [key],
          write: () => upsertProperty(objectId, workspaceId, key, valueType, valueStr, propertyRow === undefined ? {} : { expectedRow: propertyRow }),
        }])
        return { type: 'property_set', objectId, key, value: valueStr }
      }

      case 'navigate_to':
        return { type: 'no_op', message: 'Navigation is not supported in the MCP server context.' }

      default:
        return invalidInput(`Unknown tool: ${name}`)
  }
}

// ── Task input resolution ────────────────────────────────────────────────────

type ResolvedTaskInput = {
  patch: Partial<AuroraTaskProps>
  taskList: AuroraTaskList | null
  /** The workspace's statuses, read once and only when needed. */
  statuses: () => Promise<WorkspaceTaskStatuses>
}

async function resolveTaskInput(
  input: Record<string, unknown>,
  workspaceId: string,
): Promise<ResolvedTaskInput> {
  const patch: Partial<AuroraTaskProps> = {}
  let statusesPromise: Promise<WorkspaceTaskStatuses> | null = null
  const statuses = () => (statusesPromise ??= readWorkspaceTaskStatuses(workspaceId))
  let taskList: AuroraTaskList | null = null

  if ('status' in input) {
    const raw = readString(input['status'])
    if (raw === null) {
      patch.status = null
    } else {
      patch.status = resolveStatus(raw, await statuses())
    }
  }

  if ('priority' in input) {
    const raw = readString(input['priority'])
    if (raw === null) patch.priority = null
    else {
      const normalized = normalizePriority(raw)
      if (!normalized) throw new ToolInputError(`Unknown priority: ${raw}`)
      patch.priority = normalized
    }
  }

  if ('due_date' in input) {
    const raw = readString(input['due_date'])
    // Normalize space-separated datetime to ISO
    patch.due_date = raw && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(raw) ? raw.replace(/\s+/, 'T') : raw
  }

  if ('description' in input) {
    patch.description = readString(input['description'])
  }

  if ('labels' in input || 'tags' in input) {
    patch.labels = readStringArray(input['labels'] ?? input['tags'])
  }

  if ('task_list' in input) {
    const query = readString(input['task_list'])
    if (query === null) {
      patch.task_list_id = null
    } else {
      const snapshot = await readTaskLists(workspaceId)
      const match = matchTaskList(query, snapshot.lists)
      if (!match) {
        throw new ToolInputError(snapshot.encryptedCount > 0
          ? `Could not resolve task list: ${query}. ${snapshot.encryptedCount} task list(s) in this workspace are end-to-end encrypted and cannot be matched by the MCP server.`
          : `Could not resolve task list: ${query}`)
      }
      patch.task_list_id = match.id
      taskList = match
      // Apply the list's default status if none was given and the workspace still has it.
      if (patch.status === undefined && match.default_status) {
        const known = matchTaskStatus(match.default_status, (await statuses()).statuses)
        if (known) patch.status = known
      }
    }
  }

  if ('assignees' in input || 'assignee' in input) {
    const queries = [...readStringArray(input['assignees']), ...readStringArray(input['assignee'])]
    if (!queries.length) {
      patch.assignees = []
    } else {
      const members = await listMembers(workspaceId)
      const resolved = queries.map((q) => {
        const m = matchMember(q, members)
        if (!m) throw new ToolInputError(`Could not resolve assignee: ${q}`)
        return m.id
      })
      patch.assignees = [...new Set(resolved)]
    }
  }

  return { patch, taskList, statuses }
}

const TASK_STATUS_SOURCE_NOTES: Record<TaskStatusSource, string | null> = {
  workspace: null,
  builtin: null,
  encrypted: "This workspace's task statuses are end-to-end encrypted, so Aurora's built-in statuses are shown. The workspace may use others.",
  unsupported: "This workspace's task statuses were saved by a newer Aurora version, so Aurora's built-in statuses are shown. Update the Aurora MCP server.",
}

function resolveStatus(raw: string, statuses: WorkspaceTaskStatuses): string {
  const match = matchTaskStatus(raw, statuses.statuses) ?? canonicalTaskStatus(raw, statuses.judged)
  if (match) return match
  // Statuses this server cannot read (encrypted or newer format) may still exist: pass the value through.
  if (statuses.source === 'encrypted' || statuses.source === 'unsupported') return raw
  throw new ToolInputError(`Unknown task status: ${raw}. Use one of: ${statuses.statuses.map((status) => status.id).join(', ')}`)
}

// ── Content helpers ──────────────────────────────────────────────────────────

function textToTipTapDoc(text: string): Record<string, unknown> {
  const paragraphs = text.split('\n').map((line) => ({
    type: 'paragraph',
    content: line ? [{ type: 'text', text: line }] : [],
  }))
  return { type: 'doc', content: paragraphs }
}

// ── Format result for MCP text response ──────────────────────────────────────

function formatTaskRow(task: TaskRow): string {
  const parts = [`- ${task.title ?? '(Untitled)'} (${task.id})`]
  if (task.status) parts.push(`status ${task.status}`)
  if (task.due_date) parts.push(`due ${task.due_date}`)
  if (task.priority) parts.push(`priority ${task.priority}`)
  if (task.task_list) parts.push(`list ${task.task_list.name ?? task.task_list.id}`)
  if (task.assignees.length) parts.push(`assigned ${task.assignees.map((a) => a.name ?? a.id).join(', ')}`)
  if (task.labels.length) parts.push(`labels ${task.labels.join(', ')}`)
  if (task.recurring) parts.push('repeats')
  if (task.encrypted_fields?.length) parts.push(`encrypted: ${task.encrypted_fields.join(', ')}`)
  return parts.join(' · ')
}

export function formatToolResult(result: ToolResult): string {
  switch (result.type) {
    case 'workspaces':
      if (!result.workspaces.length) return 'No granted workspaces.'
      return result.workspaces.map((workspace) => `- ${workspace.name} (${workspace.alias}, ${workspace.workspaceId})`).join('\n')
    case 'objects': {
      if (!result.objects.length) {
        return result.note ? `No objects found.\nNote: ${result.note}` : 'No objects found.'
      }
      const lines = result.objects.map((o) => `- [${o.type}] ${o.title ?? '(Untitled)'} (${o.id})`)
      const footer = formatCursorFooter(result.next_cursor, result.remaining)
      if (footer) lines.push(footer)
      if (result.note) lines.push(`Note: ${result.note}`)
      return lines.join('\n')
    }
    case 'object': {
      const propLines = result.properties
        ? Object.entries(result.properties)
            .map(([k, v]) => `  ${k}: ${v}`)
            .join('\n')
        : ''
      const computedLines = result.computed_properties
        ? Object.entries(result.computed_properties)
            .map(([key, value]) =>
              `  ${value.label} [${key}]: unavailable (trusted local evaluation required)`,
            )
            .join('\n')
        : ''
      const contentSection = result.availability === undefined && result.content === undefined
        ? ''
        : result.content
          ? `\n\n${result.content}${
              result.truncated && result.next_offset !== undefined && result.next_offset !== null
                ? `\n${formatTruncationFooter(result.content.length, result.total_chars ?? result.content.length, result.next_offset)}`
                : ''
            }`
          : result.availability === 'encrypted_locked'
            ? '\n*(content is end-to-end encrypted and locked)*'
            : result.availability === 'permission_denied'
              ? '\n*(permission denied for content)*'
              : result.availability === 'not_found'
                ? '\n*(content not found)*'
                : result.availability === 'available'
                  ? '\n*(empty slice at requested offset)*'
                  : '\n*(no content)*'
      return [
        `**${result.object.title ?? 'Untitled'}** (${result.object.type}, ${result.object.id})`,
        propLines ? `\nProperties:\n${propLines}` : '',
        computedLines ? `\nComputed properties:\n${computedLines}` : '',
        result.computed_properties_status === 'unavailable'
          ? '\nComputed property schema/results are unavailable to this remote MCP server.'
          : '',
        contentSection,
      ].join('')
    }
    case 'created':
      return `Created: "${result.title}" (${result.id})`
    case 'task_created':
      return `Task created: "${result.title}" (${result.id})${result.status ? ` [${result.status}]` : ''}${result.task_list_name ? ` in ${result.task_list_name}` : ''}`
    case 'task_updated': {
      const lines = [`Task updated: "${result.title}" (${result.id}) — changed: ${result.changed_fields.join(', ') || 'nothing'}`]
      if (result.next_occurrence) {
        lines.push(`Next occurrence ${result.next_occurrence.created ? 'created' : 'already exists'}: ${result.next_occurrence.id} due ${result.next_occurrence.due_date}`)
      }
      if (result.note) lines.push(`Note: ${result.note}`)
      return lines.join('\n')
    }
    case 'object_updated':
      return `Object updated: ${result.id} — changed: ${result.changed_fields.join(', ') || 'nothing'}`
    case 'updated':
      return `Updated: "${result.title}" (${result.id})`
    case 'deleted':
      return `Deleted: ${result.id} (soft-deleted)`
    case 'tasks': {
      if (!result.tasks.length) return result.note ? `No tasks found. ${result.note}` : 'No tasks found.'
      const lines = result.tasks.map(formatTaskRow)
      lines.push(`${result.tasks.length} of ${result.total} matching task(s).`)
      const footer = formatCursorFooter(result.next_cursor, result.remaining)
      if (footer) lines.push(footer)
      if (result.note) lines.push(`Note: ${result.note}`)
      return lines.join('\n')
    }
    case 'task': {
      const task = result.task
      const lines = [formatTaskRow(task)]
      if (task.description) lines.push(`Description: ${task.description}`)
      if (task.recurrence) lines.push(`Repeats: ${task.recurrence}`)
      if (task.next_occurrence) lines.push(`Next occurrence: ${task.next_occurrence.due_date} (${task.next_occurrence.id})`)
      return lines.join('\n')
    }
    case 'dry_run': {
      const lines = [`Dry run for ${result.id}: nothing was written.`]
      if (result.title) lines.push(`Title: "${result.title.old}" -> "${result.title.new}"`)
      if (result.content) {
        const c = result.content
        lines.push(`Content: ${c.old_blocks} -> ${c.new_blocks} blocks, ${c.old_chars} -> ${c.new_chars} characters`)
        for (const change of c.first_changed_lines) {
          lines.push(`  line ${change.line}: ${JSON.stringify(change.old)} -> ${JSON.stringify(change.new)}`)
        }
        if (c.replaced_formatting.length) {
          lines.push(`  Warning: the plain-text replacement drops ${c.replaced_formatting.join(', ')}.`)
        }
      }
      return lines.join('\n')
    }
    case 'content_set':
      return `Content set on ${result.id}`
    case 'content_appended':
      return `Content appended to ${result.id}`
    case 'property_set':
      return `Set property "${result.key}" = "${result.value}" on ${result.objectId}`
    case 'knowledge_sources': {
      if (!result.sources.length) {
        return result.note ? `No matching workspace sources.\nNote: ${result.note}` : 'No matching workspace sources.'
      }
      const rendered = result.sources.map((source, index) => {
        const header = `[${index + 1}] ${source.title ?? '(Untitled)'} (${source.objectType}, ${source.objectId})`
        const lines = [
          header,
          `  sourceId: ${source.sourceId}`,
          `  deepLink: ${source.deepLink}`,
          `  updatedAt: ${source.updatedAt ?? '(unknown)'}`,
          `  availability: ${source.availability}`,
        ]
        if (source.snippet) lines.push(`  snippet: ${source.snippet}`)
        if (source.matchedFields.length) lines.push(`  matchedFields: ${source.matchedFields.join(', ')}`)
        if (source.plainText) {
          lines.push('  content:')
          lines.push(...source.plainText.split('\n').map((line) => `    ${line}`))
        }
        return lines.join('\n')
      }).join('\n\n')
      const extras: string[] = []
      const footer = formatCursorFooter(result.next_cursor, result.remaining)
      if (footer) extras.push(footer)
      if (result.note) extras.push(`Note: ${result.note}`)
      return extras.length ? `${rendered}\n${extras.join('\n')}` : rendered
    }
    case 'knowledge_health':
      return formatKnowledgeHealthText(result.health, result.advice, result.summary)
    case 'knowledge_reindex':
      return formatKnowledgeReindexText(result)
    case 'backlinks':
      return formatBacklinksText(result)
    case 'comments':
      return formatCommentsText(result)
    case 'saved_views':
      return formatSavedViewsText(result)
    case 'saved_view_rows':
      return formatSavedViewRowsText(result)
    case 'mcp_tool_coverage':
      return JSON.stringify(result.audit, null, 2)
    case 'mcp_workflow_recipes':
      return result.recipes.map((recipe) => [
        `## ${recipe.id}: ${recipe.title}`,
        recipe.goal,
        `Scopes: ${recipe.requiredScopes.join(', ')}`,
        `Tools: ${recipe.toolSteps.join(' -> ')}`,
        `Approval: ${recipe.approvalMode}`,
        `Write boundary: ${recipe.writeBoundary.allowedTools.join(', ') || 'none'} — ${recipe.writeBoundary.rule}`,
        `Stop conditions: ${recipe.stopConditions.join(' | ')}`,
        `Expected result types: ${recipe.expectedResultTypes.join(', ')}`,
        `Prompt: ${recipe.prompt}`,
      ].join('\n')).join('\n\n')
    case 'object_types':
      return result.object_types.length
        ? result.object_types.map((entry) => `- ${entry.name} (${entry.id}): ${entry.schema.length} properties`).join('\n')
        : 'No custom object types found.'
    case 'custom_database_recipes':
      return result.recipes.map((entry) => `- ${entry.name} (${entry.id}): ${entry.description}`).join('\n')
    case 'custom_database_plan':
      return `${result.summary}\nPlan ID: ${result.plan.planId}\nPlan hash: ${result.plan.planHash}\nExpires: ${result.plan.expiresAt}`
    case 'custom_database_applied':
      return `Custom database ${result.outcome}: ${result.object_type.name} (${result.object_type.id})${result.template_id ? `; template ${result.template_id}` : ''}`
    case 'object_type_updated':
      return `Object type updated: ${result.object_type.name} (${result.object_type.id})`
    case 'templates':
      return result.templates.length ? result.templates.map((entry) => `- ${entry.title ?? '(Untitled)'} [${entry.type}] (${entry.id})`).join('\n') : 'No templates found.'
    case 'template_created':
      return `Template created: ${result.template.title ?? '(Untitled)'} (${result.template.id})`
    case 'template_instantiated':
      return `Created ${result.object_id} from template ${result.template_id}`
    case 'obsidian_import_plan':
      return [
        `Obsidian plan ${result.plan.planId} (${result.plan.planHash})`,
        `Vault: ${result.plan.vaultDisplayName}; workspace: ${result.plan.workspaceId}`,
        `Notes: ${result.plan.counts.notes}; templates: ${result.plan.counts.templates}; Canvas: ${result.plan.counts.canvases}; attachments: ${result.plan.counts.attachments}`,
        `Groups: ${result.plan.groups.map((group) => `${group.name} (${group.noteCount})`).join(', ') || 'none'}`,
        result.plan.nextAction,
      ].join('\n')
    case 'obsidian_import_plan_page':
      return JSON.stringify(result.page, null, 2)
    case 'obsidian_import_confirmation_required':
      return [
        `Confirmation required for Obsidian plan ${result.plan_id} (${result.plan_hash}).`,
        `Vault: ${result.preview.vaultDisplayName}; workspace: ${result.preview.workspaceId}.`,
        `Notes: ${result.preview.counts.notes}; templates: ${result.preview.counts.templates}; Canvas: ${result.preview.counts.canvases}; attachments: ${result.preview.counts.attachments}.`,
        'Present this plan to the user and wait for a later user message. Then call import_obsidian_vault with the exact plan_id, plan_hash, and confirmed: true.',
      ].join('\n')
    case 'obsidian_import_batch':
      return [
        `Obsidian import ${result.result.status}: ${result.result.completed} complete, ${result.result.failed} failed, ${result.result.remaining} remaining.`,
        `Plan: ${result.result.planId} (${result.result.planHash}).`,
        result.result.nextCursor === null ? 'No next cursor.' : `Next cursor: ${result.result.nextCursor}.`,
        result.result.warnings.length ? `Warnings: ${result.result.warnings.map((warning) => warning.code).join(', ')}` : 'Warnings: none.',
      ].join('\n')
    case 'obsidian_import_status':
      return [
        `Obsidian import ${result.status.status}: ${result.status.completed} complete, ${result.status.failed} failed, ${result.status.remaining} remaining.`,
        `Plan: ${result.status.planId} (${result.status.planHash}).`,
        result.status.nextAction,
      ].join('\n')
    case 'week_plan':
      return [
        `Week ${result.plan.range.start} to ${result.plan.range.end}`,
        ...result.plan.days.map((day) => {
          const tasks = day.tasks.length
            ? day.tasks.map((task) => {
              const block = task.timeBlock.isTimeBlock
                ? ` [time block${task.timeBlock.durationMinutes ? `, ${task.timeBlock.durationMinutes}m` : ''}]`
                : ''
              return `  - ${task.title ?? '(Untitled)'} (${task.id})${task.due_date ? ` due ${task.due_date}` : ''}${block}`
            }).join('\n')
            : '  - No scheduled tasks'
          return `${day.date}\n${tasks}`
        }),
        result.plan.unscheduled.length
          ? `Unscheduled\n${result.plan.unscheduled.map((task) => `  - ${task.title ?? '(Untitled)'} (${task.id})`).join('\n')}`
          : 'Unscheduled\n  - None',
      ].join('\n\n')
    case 'canvas': {
      const cardLines = result.canvas.cards.length
        ? result.canvas.cards.map((card) => {
          const ref = card.objectId ? ` object=${card.objectId}${card.objectTitle ? ` (${card.objectTitle})` : ''}` : ''
          const text = card.text ? ` text="${card.text}"` : ''
          return `- ${card.id} [${card.type}] x=${card.x ?? '?'} y=${card.y ?? '?'} w=${card.width ?? '?'} h=${card.height ?? '?'}${ref}${text}`
        })
        : ['- No cards']
      const edgeLines = result.canvas.edges.length
        ? result.canvas.edges.map((edge) => `- ${edge.id}: ${edge.fromCard ?? '?'} -> ${edge.toCard ?? '?'}${edge.label ? ` (${edge.label})` : ''}`)
        : ['- No edges']
      const warningLines = result.canvas.warnings.length
        ? ['Warnings:', ...result.canvas.warnings.map((warning) => `- ${warning}`)]
        : []
      return [
        `Canvas: ${result.canvas.canvas.title ?? '(Untitled)'} (${result.canvas.canvas.id})`,
        'Cards:',
        ...cardLines,
        'Edges:',
        ...edgeLines,
        ...warningLines,
      ].join('\n')
    }
    case 'canvas_created':
      return `Canvas created: "${result.title}" (${result.id}) — ${result.card_ids.length} card(s), ${result.edge_ids.length} edge(s), ${result.frame_ids.length} frame(s)`
    case 'artifact_capabilities':
      return [
        `Artifact capabilities for workspace ${result.workspaceId}:`,
        `- Supported: ${result.supported} · E2EE blocked: ${result.e2eeBlocked}`,
        `- Tiers: ${result.tiers.join(', ')} (max frames: ${result.maxFrames})`,
        `- Theme modes: ${result.themeModes.join(', ')} · Runtime libs: ${result.runtimeLibs.join(', ')}`,
        `- Presentation themes: ${result.presentationThemes.join(', ')} · Layouts (${result.presentationLayouts.length}): ${result.presentationLayouts.join(', ')}`,
        `- Asset URI scheme: ${result.assetUriScheme}`,
      ].join('\n')
    case 'artifact_created':
      return `Artifact created: "${result.title}" (${result.id}) [${result.tier}, ${result.kind}, theme=${result.themeMode}] — frames: ${result.frame_ids.join(', ')}`
    case 'artifact_updated':
      return `Artifact updated: "${result.title}" (${result.id}) [${result.tier}] — changed: ${result.changed_fields.join(', ')} — frames: ${result.frame_ids.join(', ')}`
    case 'presentation_created':
      return `Presentation created: "${result.title}" (${result.id}) [theme=${result.theme}] — ${result.slide_ids.length} slide(s): ${result.slide_ids.join(', ')}`
    case 'presentation_updated':
      return `Presentation updated: "${result.title}" (${result.id}) [theme=${result.theme}] — applied: ${result.applied.join(', ')} — ${result.slide_ids.length} slide(s)`
    case 'scheduled_task_block':
      return `Scheduled: ${result.title ?? '(Untitled)'} (${result.id}) due ${result.due_date} via ${result.mode}`
    case 'members':
      if (!result.members.length) return 'No members found.'
      return result.members.map((m) => `- ${m.name ?? m.email} (${m.role}, ${m.id})`).join('\n')
    case 'task_lists': {
      const lines = result.task_lists.map((l) => `- ${l.name} (${l.id})`)
      if (!lines.length) lines.push('No readable task lists found.')
      if (result.note) lines.push(`Note: ${result.note}`)
      return lines.join('\n')
    }
    case 'task_statuses': {
      const text = result.status_definitions.map((status) => `${status.id} (${status.group})`).join(', ')
      return result.note ? `${text}\nNote: ${result.note}` : text
    }
    case 'restored':
      return result.changed
        ? `Restored object ${result.id} from trash.`
        : `Object ${result.id} is already active; no change was needed.`
    case 'project_context': {
      const header = [
        `Workspace: ${result.workspace.name} (${result.workspace.id})`,
        result.status === 'ok'
          ? `Project: ${result.project.title} (${result.project.id})`
          : result.status === 'ambiguous'
            ? 'Project: ambiguous query'
            : 'Project: not found',
        `As of: ${result.asOf}`,
      ]
      if (result.status === 'ambiguous') {
        return [...header, 'Candidates:', ...result.candidates.map((candidate) => `- ${candidate.title} (${candidate.id})`)].join('\n')
      }
      if (result.status === 'not_found') return header.join('\n')
      return [
        ...header,
        'Blockers:',
        ...(result.project.blockers.length ? result.project.blockers.map((item) => `- ${item}`) : ['- None']),
        'Next actions:',
        ...(result.project.nextActions.length ? result.project.nextActions.map((item) => `- ${item}`) : ['- None']),
        'Citations:',
        ...(result.project.sources.length
          ? result.project.sources.map((source) => `- ${source.title ?? '(Untitled)'} [${source.sourceId}] ${source.deepLink}`)
          : ['- None']),
      ].join('\n')
    }
    case 'project_changes': {
      const header = [
        `Workspace: ${result.workspace.name} (${result.workspace.id})`,
        result.status === 'ok' ? `Project: ${result.project.title} (${result.project.id})` : 'Project: not found',
        `As of: ${result.asOf}`,
      ]
      if (result.status === 'not_found') return header.join('\n')
      return [
        ...header,
        'Changes:',
        ...(result.items.length
          ? result.items.map((item) => `- ${item.updatedAt ?? '(unknown)'} ${item.type}: ${item.title ?? item.id} (${item.id})`)
          : ['- None']),
        `Next cursor: ${result.nextCursor ?? 'none'}`,
        `Has more: ${result.hasMore}`,
      ].join('\n')
    }
    case 'task_quick_added':
    case 'quick_add_preview':
    case 'tasks_created':
    case 'daily_note_appended':
      return formatQuickCaptureResult(result)
    case 'no_op':
      return result.message
    case 'error':
      return `Error: ${result.message}`
  }
}

export function toMcpToolCallResult(result: ToolResult): McpToolCallResult {
  return {
    content: [{ type: 'text', text: formatToolResult(result) }],
    structuredContent: result,
    isError: result.type === 'error' || (result.type === 'tasks_created' && !result.written),
  }
}
