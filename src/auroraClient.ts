/**
 * auroraClient.ts — AuroraCloud client helpers for the MCP server.
 *
 * SECURITY: Client credentials discover only independently granted workspaces.
 * Legacy credentials verify membership in their configured default workspace.
 * Tool execution resolves a granted or verified workspace before data access.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { AuroraConnectionContext, Availability, ContentReadResult, GrantedWorkspace } from './contracts.js'
import { AuroraApiError, ToolConflictError, ToolInputError, ToolNotFoundError } from './errors.js'
import {
  auroraRoute,
  DAILY_NOTE_COMPAT_OBJECT_TYPES,
  DAILY_NOTE_ICON,
  DAILY_NOTE_OBJECT_TYPE,
  E2EE_MARKER,
  MCP_WORKSPACE_REQUIRED_CODE,
  TASK_LIST_OBJECT_TYPE,
  TASK_LIST_PROPERTY_KEYS as LIST_KEYS,
  TASK_PROPERTY_KEYS as KEYS,
} from './auroraContract.js'
import { appendBlocksToDocument, plainTextToParagraphNodes, selectDailyNoteCandidate } from './dailyNotes.js'
import { tipTapDocToMarkdown, type ContentFormat } from './markdown.js'
import { emitDiagnosticLog, recordHttpRequestDiagnostic, sanitizeRequestPath } from './diagnostics.js'
import {
  executeWithRetry,
  isSafeToRetryRequest,
  parseRetryAfterMs,
  readMaxRetries,
  readRequestTimeoutMs,
} from './retry.js'
import { isHiddenSystemObjectType, uncreatableObjectTypeReason } from './objectTypes.js'
import {
  compareIsoTimestamps,
  encodePageCursor,
  maxIsoTimestamp,
  type PageCursorPayload,
} from './pagination.js'
import {
  normalizeWorkspaceKnowledgeHealth,
  normalizeWorkspaceKnowledgeReindex,
  type WorkspaceKnowledgeHealth,
  type WorkspaceKnowledgeReindexResult,
} from './wikiHealth.js'
import type {
  CustomDatabaseTemplateDefault,
  ObjectTypeDef,
  ObjectTypeSchema,
  PropertyValueType,
} from './customDatabases.js'
import {
  isEncryptedMetadataValue,
  resolveWorkspaceTaskStatuses,
  TASK_STATUS_CONFIG_PROPERTY_KEY,
  workspaceConfigObjectId,
  type WorkspaceTaskStatuses,
} from './taskStatuses.js'

// ── Types ────────────────────────────────────────────────────────────────────

export type AuroraObjectRecord = {
  id: string
  workspace_id: string
  type: string
  title: string | null
  icon: string | null
  parent_id: string | null
  is_deleted: boolean
  is_template: boolean
  created_at: string
  updated_at: string
}

export type AuroraContentRecord = {
  id?: string
  object_id: string
  content_json: Record<string, unknown> | string | null
}

export type FullContentReadResult = {
  availability: Availability
  text: string | null
  doc: Record<string, unknown> | null
}

export type AuroraContentLookupEntry = {
  encrypted: boolean
  doc: Record<string, unknown> | null
}

export type AuroraCommentRecord = {
  id: string
  object_id: string
  workspace_id: string
  block_id: string | null
  parent_id: string | null
  user_id: string
  body: string
  mention_user_ids: string[]
  is_deleted: boolean
  resolved_at: string | null
  resolved_by: string | null
  guest_name: string | null
  created_at: string
  updated_at: string
}

export type AuroraPropertyRecord = {
  id: string
  object_id: string
  key: string
  value_type: string
  value_text: string | null
  value_num: number | null
  value_date: string | null
  value_bool: boolean | null
  value_ref: string | null
  /** When AuroraCloud last changed this row (#51 revisions). */
  updated_at?: string | null
}

export type AuroraTemplateInput = {
  workspaceId: string
  objectId?: string
  type: string
  title: string
  icon?: string | null
  body?: string
  defaults?: CustomDatabaseTemplateDefault[]
}

export type AuroraWorkspaceMember = {
  id: string
  name: string | null
  email: string
  role: string
}

export type AuroraTaskList = {
  id: string
  name: string
  default_status: string | null
}

export const WORKSPACE_KNOWLEDGE_SOURCE_KINDS = [
  'object',
  'content_chunk',
  'property',
  'comment',
  'attachment_metadata',
  'relationship',
] as const

export type WorkspaceKnowledgeSourceKind = (typeof WORKSPACE_KNOWLEDGE_SOURCE_KINDS)[number]

export const WORKSPACE_KNOWLEDGE_AVAILABILITY_STATES = [
  'available',
  'encrypted_locked',
  'not_indexed',
  'unsupported_type',
  'permission_denied',
] as const

export type WorkspaceKnowledgeAvailability = (typeof WORKSPACE_KNOWLEDGE_AVAILABILITY_STATES)[number]

export const WORKSPACE_KNOWLEDGE_RELATIONSHIP_TYPES = [
  'parent',
  'child',
  'link',
  'backlink',
  'tag',
  'task_project',
] as const

export type WorkspaceKnowledgeRelationshipType = (typeof WORKSPACE_KNOWLEDGE_RELATIONSHIP_TYPES)[number]

export type WorkspaceKnowledgeRelationship = {
  type: WorkspaceKnowledgeRelationshipType
  objectId: string
  title: string | null
}

export type WorkspaceKnowledgeSource = {
  sourceId: string
  workspaceId: string
  objectId: string
  kind: WorkspaceKnowledgeSourceKind
  title: string | null
  objectType: string
  icon: string | null
  breadcrumb: string[]
  deepLink: string
  snippet: string | null
  plainText: string | null
  blockId: string | null
  updatedAt: string | null
  score: number | null
  matchedFields: Array<'title' | 'content' | 'properties' | 'relationships'>
  availability: WorkspaceKnowledgeAvailability
  relationships: WorkspaceKnowledgeRelationship[]
}

export type WorkspaceKnowledgeResponse = {
  workspaceId: string
  query: string | null
  limit: number
  offset?: number
  total?: number
  hasMore?: boolean
  items: WorkspaceKnowledgeSource[]
}

export type WorkspaceKnowledgeSearchOptions = {
  limit?: number
  offset?: number
  updatedBefore?: string | null
  type?: string
}

export type WorkspaceKnowledgeSearchPage = {
  items: WorkspaceKnowledgeSource[]
  offset: number
  total: number | null
  hasMore: boolean
  rawCount: number
  serverPaginated: boolean
}

export type AuroraObjectSearchItem = {
  id: string
  title: string | null
  objectType: string
  icon: string | null
  updatedAt: string | null
  deepLink: string
}

export type AuroraObjectSearchPage = {
  workspaceId: string
  query: string
  limit: number
  offset: number
  total: number
  hasMore: boolean
  items: AuroraObjectSearchItem[]
  rawCount: number
}

export type AuroraBacklinkItem = {
  sourceId: string
  title: string | null
  objectType: string
  updatedAt: string | null
  snippet: string | null
  encrypted: boolean
  deepLink: string
  kind: 'link' | 'relation'
}

export type AuroraBacklinksResponse = {
  target: {
    id: string
    title: string | null
    objectType: string
    updatedAt: string | null
  }
  availability: 'available' | 'encrypted' | 'encrypted_locked'
  limit: number
  offset: number
  total: number
  hasMore: boolean
  items: AuroraBacklinkItem[]
  rawCount: number
}

type AuthRecord = Record<string, unknown> | null

type BackendAuthStore = {
  token: string
  record: AuthRecord
  save(token: string, record: AuthRecord): void
}

export type CollectionPage<T> = {
  items: T[]
  page: number
  perPage: number
  totalPages: number
  totalItems: number
}

type BackendCollection = {
  listPage(options: {
    filter?: string
    sort?: string
    expand?: string
    page: number
    perPage: number
  }): Promise<CollectionPage<Record<string, unknown>>>
  get(id: string): Promise<Record<string, unknown>>
  create(data: Record<string, unknown>): Promise<Record<string, unknown>>
  update(id: string, data: Record<string, unknown>): Promise<Record<string, unknown>>
  authWithPassword?(email: string, password: string): Promise<{ record: Record<string, unknown>; token: string }>
}

export type BackendClient = {
  authStore: BackendAuthStore
  filter(template: string, params: Record<string, unknown>): string
  collection(name: string): BackendCollection
  request<T = unknown>(
    path: string,
    options?: { method?: string; body?: unknown; rawBody?: BodyInit; headers?: HeadersInit; retry?: boolean; auth?: boolean },
  ): Promise<T>
}

export type IsolatedAuroraClientOptions = {
  apiUrl: string
  token: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

type AuroraCloudClientOptions = {
  rejectRedirects?: boolean
  timeoutMs?: number
  fetchImpl?: typeof fetch
  disablePasswordAuth?: boolean
}

// ── Singleton backend instance & per-request isolation ───────────────────────

let _client: BackendClient | null = null
const requestClientStorage = new AsyncLocalStorage<{ client: BackendClient | null }>()

export function resetAuroraClientForTests(): void {
  if (process.env['NODE_ENV'] !== 'test') {
    throw new Error('resetAuroraClientForTests is only available in test environments')
  }
  _client = null
}

export function createIsolatedAuroraClient(options: IsolatedAuroraClientOptions): BackendClient {
  const baseUrl = options.apiUrl.trim().replace(/\/+$/, '')
  if (!baseUrl) throw new Error('AuroraCloud API URL is required')
  if (!options.token.startsWith('aur_mcp_client_') || options.token.length <= 'aur_mcp_client_'.length) {
    throw new Error('Isolated remote AuroraCloud client requires an aur_mcp_client_ credential')
  }
  const client = createAuroraCloudClient(baseUrl, {
    rejectRedirects: true,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    disablePasswordAuth: true,
  })
  client.authStore.save(options.token, null)
  return client
}

export function runWithIsolatedAuroraClient<T>(client: BackendClient, fn: () => T): T {
  return requestClientStorage.run({ client }, fn)
}

export function runWithoutAmbientAuroraClient<T>(fn: () => T): T {
  return requestClientStorage.run({ client: null }, fn)
}

export function getAuroraClient(): BackendClient {
  const scoped = requestClientStorage.getStore()
  if (scoped) {
    if (!scoped.client) throw new Error('Ambient AuroraCloud client is disabled in isolated remote mode')
    return scoped.client
  }
  if (_client) return _client
  _client = createAuroraCloudClient(getAuroraApiUrl())
  return _client
}

/**
 * Authenticate and verify workspace membership.
 * Exits the process if the user is not a member of the target workspace.
 */
export type AuthenticateOptions = {
  token?: string
  workspaceId?: string
  silent?: boolean
}

export async function listGrantedWorkspaces(): Promise<GrantedWorkspace[]> {
  const response = await getAuroraClient().request<{ items?: unknown }>(auroraRoute('mcpWorkspaces'), { method: 'GET' })
  if (!Array.isArray(response.items)) throw new Error('Invalid granted workspace response')
  return response.items.map((item) => mapGrantedWorkspace(item))
}

export function authenticate(): Promise<void>
export function authenticate(options: AuthenticateOptions): Promise<AuroraConnectionContext>
export async function authenticate(options: AuthenticateOptions = {}): Promise<AuroraConnectionContext | void> {
  const client = getAuroraClient()
  const workspaceId = options.workspaceId ?? process.env['AURORA_WORKSPACE_ID']

  const token = options.token ?? process.env['AURORA_API_TOKEN']
  if (token) {
    client.authStore.save(token, null)
    if (token.startsWith('aur_mcp_client_')) {
      const workspaces = await listGrantedWorkspaces()
      if (!options.silent) process.stderr.write('Aurora MCP authenticated.\n')
      return { kind: 'client', workspaces }
    }
    if (!workspaceId) throw new Error('AURORA_WORKSPACE_ID environment variable is required for legacy credentials')
  } else {
    const email = process.env['AURORA_API_EMAIL']
    const password = process.env['AURORA_API_PASSWORD']
    const users = client.collection('users')
    if (email && password && users.authWithPassword) {
      await users.authWithPassword(email, password)
    } else {
      throw new Error(
        'Provide AURORA_API_TOKEN (recommended: workspace MCP token `aur_mcp_...`), or AURORA_API_EMAIL + AURORA_API_PASSWORD for local development only.',
      )
    }
    if (!workspaceId) throw new Error('AURORA_WORKSPACE_ID environment variable is required for email/password credentials')
  }

  await ensureAuthRecord()

  // Verify workspace membership
  const userId = getAuthUserId()
  if (!userId) throw new Error('Could not determine authenticated user ID')
  const members = await client.collection('workspace_members').listPage({
    filter: client.filter('workspace_id = {:wid} && user_id = {:uid}', { wid: workspaceId, uid: userId }),
    page: 1,
    perPage: 1,
  })
  if (!members.items.length) {
    throw new Error('Authenticated user is not a member of the configured workspace')
  }
  if (!options.silent) process.stderr.write('Aurora MCP authenticated.\n')
  return { kind: 'legacy_workspace', defaultWorkspaceId: workspaceId, workspaces: [] }
}

function mapGrantedWorkspace(value: unknown): GrantedWorkspace {
  if (!value || typeof value !== 'object') throw new Error('Invalid granted workspace')
  const item = value as Record<string, unknown>
  const fields = ['workspaceId', 'alias', 'name', 'role', 'grantId'] as const
  for (const field of fields) {
    if (typeof item[field] !== 'string' || !(item[field] as string).trim()) {
      throw new Error('Invalid granted workspace')
    }
  }
  if (!Array.isArray(item['scopes']) || !item['scopes'].every((scope) => typeof scope === 'string')) {
    throw new Error('Invalid granted workspace')
  }
  if (item['expiresAt'] !== null && (typeof item['expiresAt'] !== 'string' || !item['expiresAt'].trim())) {
    throw new Error('Invalid granted workspace')
  }
  return {
    workspaceId: item['workspaceId'] as string,
    alias: item['alias'] as string,
    name: item['name'] as string,
    role: item['role'] as string,
    scopes: [...item['scopes']] as string[],
    grantId: item['grantId'] as string,
    expiresAt: item['expiresAt'] as string | null,
  }
}

/**
 * The user this server's credential acts as, for `assignee: "me"` (#50), or
 * null when AuroraCloud does not say. An MCP client credential is refused by
 * `/auth/me` (it is an identity route) and the granted-workspace list carries
 * no user id, so with one this answers null without asking.
 */
export async function getAuthenticatedUserId(): Promise<string | null> {
  if (usesMcpClientCredential() && !getAuroraClient().authStore.record?.['id']) return null
  await ensureAuthRecord()
  return getAuthUserId()
}

/** Whether this server authenticates with an MCP client credential (`aur_mcp_client_…`). */
export function usesMcpClientCredential(): boolean {
  return getAuroraClient().authStore.token.startsWith('aur_mcp_client_')
}

function getAuthUserId(): string | null {
  const client = getAuroraClient()
  const record = client.authStore.record as Record<string, unknown> | null
  return (record?.['id'] as string) ?? null
}

// ── Object CRUD ──────────────────────────────────────────────────────────────

export async function listObjects(workspaceId: string, type?: string): Promise<AuroraObjectRecord[]> {
  return (await listObjectsPage(workspaceId, type, 1, 50)).items
}

export async function listObjectsPage(
  workspaceId: string,
  type: string | undefined,
  page: number,
  perPage: number,
  options: { excludeTemplates?: boolean } = {},
): Promise<CollectionPage<AuroraObjectRecord>> {
  if (!Number.isInteger(page) || page < 1) throw new ToolInputError('page must be a positive integer')
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50) {
    throw new ToolInputError('perPage must be an integer between 1 and 50')
  }
  const client = getAuroraClient()
  const filters = ['workspace_id = {:wid}', 'is_deleted = false']
  const params: Record<string, unknown> = { wid: workspaceId }
  if (type) {
    filters.push('type = {:type}')
    params.type = type
  }
  if (options.excludeTemplates) filters.push('is_template = false')
  const filter = client.filter(filters.join(' && '), params)
  const result = await client.collection('objects').listPage({ filter, sort: '-updated_at', page, perPage })
  const items = result.items.map(mapObject)
  // Hidden system objects (workspace_config, task_list) are infrastructure, not
  // content. The collection filter cannot exclude a type, so they are dropped
  // here; only a caller that names the type explicitly gets them.
  return { ...result, items: type && isHiddenSystemObjectType(type) ? items : items.filter((item) => !isHiddenSystemObjectType(item.type)) }
}

/**
 * Up to `limit` visible objects, newest first. Hidden system objects are
 * dropped page by page, so they never use up the caller's limit.
 */
export async function listVisibleObjects(
  workspaceId: string,
  type: string | undefined,
  limit: number,
  options: { excludeTemplates?: boolean; maxPages?: number } = {},
): Promise<AuroraObjectRecord[]> {
  if (type && isHiddenSystemObjectType(type)) throw new ToolInputError(`${type} objects are internal to Aurora and cannot be listed`)
  const output: AuroraObjectRecord[] = []
  // Full pages, so a run of hidden rows cannot exhaust the page budget for a small limit.
  const maxPages = options.maxPages ?? 20
  for (let page = 1; page <= maxPages && output.length < limit; page += 1) {
    const result = await listObjectsPage(workspaceId, type, page, 50, { excludeTemplates: options.excludeTemplates })
    output.push(...result.items)
    if (!result.totalPages || page >= result.totalPages) break
  }
  return output.slice(0, limit)
}

export type VisibleObjectsPageResult = {
  items: AuroraObjectRecord[]
  nextCursor: string | null
  remaining: number | undefined
  snapshotUpdatedAt: string | null
}

/**
 * Cursor-paginated listing of visible objects sorted `-updated_at` (#53).
 *
 * Keeps `perPage: 50` so runs of hidden system objects never starve a page,
 * anchors `snapshotUpdatedAt` on page 1, and tracks boundary IDs so inserts
 * above the snapshot or deletions across page boundaries do not skip or
 * duplicate rows.
 */
export async function listVisibleObjectsPage(
  workspaceId: string,
  type: string | undefined,
  limit: number,
  options: {
    excludeTemplates?: boolean
    maxPages?: number
    cursor?: PageCursorPayload | null
    fingerprint: string
    sort: string
  },
): Promise<VisibleObjectsPageResult> {
  if (type && isHiddenSystemObjectType(type)) {
    throw new ToolInputError(`${type} objects are internal to Aurora and cannot be listed`)
  }
  const maxPages = options.maxPages ?? 20
  const cursor = options.cursor ?? null
  const pageCache = new Map<number, CollectionPage<AuroraObjectRecord>>()
  let requestsMade = 0

  const fetchBackendPage = async (page: number): Promise<CollectionPage<AuroraObjectRecord>> => {
    const cached = pageCache.get(page)
    if (cached) return cached
    requestsMade += 1
    const fetched = await listObjectsPage(workspaceId, type, page, 50, {
      excludeTemplates: options.excludeTemplates,
    })
    pageCache.set(page, fetched)
    return fetched
  }

  const filterVisible = (items: readonly AuroraObjectRecord[]): AuroraObjectRecord[] =>
    options.excludeTemplates ? items.filter((item) => !item.is_template) : [...items]

  let startPage = cursor?.lu ? Math.max(1, Math.floor(cursor.o / 50) + 1) : 1
  const boundarySeen = new Set(cursor?.seen ?? [])

  // Step back if earlier deletions shifted items across a backend page boundary.
  if (cursor && cursor.lu && startPage > 1) {
    while (startPage > 1 && requestsMade < maxPages) {
      const probe = await fetchBackendPage(startPage)
      const visible = filterVisible(probe.items)
      const first = visible[0]
      const cmp = first ? compareIsoTimestamps(first.updated_at, cursor.lu) : -1
      const overshot = !first || cmp < 0 || (cmp === 0 && !boundarySeen.has(first.id))
      if (!overshot) break
      startPage -= 1
    }
  }

  const collected: AuroraObjectRecord[] = []
  const emittedIds = new Set<string>()
  let skippedVisible = 0
  let totalPages = 1
  let totalItems = 0
  let lastPage = startPage
  let hiddenDroppedOnStart = 0

  for (let page = startPage; collected.length < limit + 1; page += 1) {
    if (!pageCache.has(page) && requestsMade >= maxPages) break
    const result = await fetchBackendPage(page)
    lastPage = page
    totalPages = result.totalPages || 1
    totalItems = result.totalItems || result.items.length
    const visible = filterVisible(result.items)
    if (page < totalPages) {
      hiddenDroppedOnStart += Math.max(0, (result.perPage || 50) - result.items.length)
    }

    for (const item of visible) {
      if (emittedIds.has(item.id)) continue
      if (cursor) {
        if (cursor.u !== null && compareIsoTimestamps(item.updated_at, cursor.u) > 0) {
          continue
        }
        if (cursor.lu) {
          const cmp = compareIsoTimestamps(item.updated_at, cursor.lu)
          if (cmp > 0) continue
          if (cmp === 0 && boundarySeen.has(item.id)) continue
        } else if (skippedVisible < cursor.o) {
          skippedVisible += 1
          continue
        }
      }
      emittedIds.add(item.id)
      collected.push(item)
    }

    if (!result.totalPages || page >= result.totalPages) break
  }

  const items = collected.slice(0, limit)
  const snapshotUpdatedAt = cursor ? cursor.u : maxIsoTimestamp(items.map((item) => item.updated_at))
  const hasMore = collected.length > limit

  let remaining: number | undefined
  if (hasMore) {
    if (lastPage >= totalPages) {
      remaining = collected.length - items.length
    } else if (totalItems > 0) {
      const approx = totalItems - ((cursor?.o ?? 0) + items.length) - (startPage === 1 ? hiddenDroppedOnStart : 0)
      remaining = Math.max(collected.length - items.length, approx)
    } else {
      remaining = collected.length - items.length
    }
  }

  let nextCursor: string | null = null
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1]!
    const lu = last.updated_at || null
    const sameAsPrevBoundary = Boolean(lu && cursor?.lu && compareIsoTimestamps(lu, cursor.lu) === 0)
    const idsAtLu = [
      ...(sameAsPrevBoundary ? (cursor?.seen ?? []) : []),
      ...items.filter((item) => lu !== null && compareIsoTimestamps(item.updated_at, lu) === 0).map((item) => item.id),
    ]
    const dedupSeen = [...new Set(idsAtLu)]
    nextCursor = encodePageCursor({
      q: options.fingerprint,
      p: (cursor?.p ?? 1) + 1,
      o: (cursor?.o ?? 0) + items.length,
      s: options.sort,
      u: snapshotUpdatedAt,
      ...(lu && dedupSeen.length <= 200 ? { lu, seen: dedupSeen } : {}),
    })
  }

  return { items, nextCursor, remaining, snapshotUpdatedAt }
}

/**
 * Fetch a specific set of visible non-deleted objects in the workspace by ID
 * (batched in groups of 50), skipping hidden system types and foreign rows.
 */
export async function listObjectsByIds(
  objectIds: readonly string[],
  workspaceId: string,
): Promise<AuroraObjectRecord[]> {
  const uniqueIds = [...new Set(objectIds.map((id) => id.trim()).filter(Boolean))]
  if (!uniqueIds.length) return []
  const client = getAuroraClient()
  const found = new Map<string, AuroraObjectRecord>()

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const batch = uniqueIds.slice(i, i + 50)
    const clauses = batch.map((_, idx) => `id = {:id${idx}}`)
    const params: Record<string, string> = { wid: workspaceId }
    batch.forEach((id, idx) => { params[`id${idx}`] = id })
    const filter = client.filter(`(${clauses.join(' || ')}) && workspace_id = {:wid} && is_deleted = false`, params)
    const page = await client.collection('objects').listPage({ filter, page: 1, perPage: 50 })
    for (const raw of page.items) {
      const mapped = mapObject(raw)
      if (mapped.workspace_id !== workspaceId || mapped.is_deleted || isHiddenSystemObjectType(mapped.type)) continue
      found.set(mapped.id, mapped)
    }
  }

  return uniqueIds.map((id) => found.get(id)).filter((item): item is AuroraObjectRecord => item !== undefined)
}

export async function searchObjectsPage(
  workspaceId: string,
  query: string,
  limit: number,
): Promise<WorkspaceKnowledgeSource[]> {
  return searchWorkspaceKnowledgeServer(workspaceId, query, limit)
}

export async function getObject(
  id: string,
  workspaceId: string,
  options: { includeHidden?: boolean } = {},
): Promise<AuroraObjectRecord | null> {
  const client = getAuroraClient()
  try {
    const r = await client.collection('objects').get(id)
    const obj = mapObject(r)
    // SECURITY: reject objects outside the configured workspace
    if (obj.workspace_id !== workspaceId) return null
    // Hidden system objects are not content: to every object tool they do not
    // exist, so they cannot be read, edited, deleted or restored by id.
    if (!options.includeHidden && isHiddenSystemObjectType(obj.type)) return null
    return obj
  } catch (error) {
    if (
      error instanceof AuroraApiError
      && (error.status === 404 || (error.status === 400 && error.code === MCP_WORKSPACE_REQUIRED_CODE))
    ) return null
    throw error
  }
}

export async function createObject(
  workspaceId: string,
  type: string,
  title: string,
  options: { id?: string; icon?: string | null; parentId?: string | null; isTemplate?: boolean } = {},
): Promise<AuroraObjectRecord> {
  const refusal = uncreatableObjectTypeReason(type)
  if (refusal) throw new ToolInputError(refusal)
  const client = getAuroraClient()
  const r = await client.collection('objects').create({
    ...(options.id ? { id: options.id } : {}),
    workspace_id: workspaceId,
    type,
    title,
    ...(options.icon !== undefined ? { icon: options.icon ?? '' } : {}),
    ...(options.parentId !== undefined ? { parent_id: options.parentId ?? '' } : {}),
    is_deleted: false,
    is_template: options.isTemplate ?? false,
  })
  return mapObject(r)
}

export async function createAuroraObjectStable(
  workspaceId: string,
  input: { id: string; type: string; title: string; icon?: string | null; parentId?: string | null; isTemplate?: boolean },
): Promise<AuroraObjectRecord> {
  const existing = await getObject(input.id, workspaceId)
  if (existing) {
    if (
      existing.type !== input.type || existing.title !== input.title || existing.is_deleted
      || existing.is_template !== (input.isTemplate ?? false)
      || (input.icon !== undefined && existing.icon !== input.icon)
      || (input.parentId !== undefined && existing.parent_id !== input.parentId)
    ) throw new ToolInputError('Planned object ID already belongs to a different object')
    return existing
  }
  return createObject(workspaceId, input.type, input.title, {
    id: input.id, icon: input.icon, parentId: input.parentId, isTemplate: input.isTemplate,
  })
}

const DAILY_NOTE_LOOKUP_PAGE_LIMIT = 5

/**
 * Find an existing daily note for `dateKey` (`YYYY-MM-DD`) using Aurora's exact
 * identity rule: non-deleted, non-template `daily` or `note` object in
 * `workspaceId` with `title === dateKey`, preferring `daily` over `note`.
 */
export async function findDailyNote(
  workspaceId: string,
  dateKey: string,
): Promise<AuroraObjectRecord | null> {
  const client = getAuroraClient()
  const filter = client.filter(
    'workspace_id = {:wid} && title = {:title} && is_deleted = false && is_template = false && (type = {:daily} || type = {:note})',
    {
      wid: workspaceId,
      title: dateKey,
      daily: DAILY_NOTE_COMPAT_OBJECT_TYPES[0],
      note: DAILY_NOTE_COMPAT_OBJECT_TYPES[1],
    },
  )
  const candidates: AuroraObjectRecord[] = []
  for (let page = 1; page <= DAILY_NOTE_LOOKUP_PAGE_LIMIT; page += 1) {
    const result = await client.collection('objects').listPage({ filter, sort: 'created_at', page, perPage: 50 })
    const mapped = result.items.map(mapObject)
    if (mapped.some((record) => record.workspace_id !== workspaceId)) {
      throw new Error('Daily note lookup returned a foreign workspace record')
    }
    candidates.push(...mapped)
    if (!result.totalPages || page >= result.totalPages) break
  }
  return selectDailyNoteCandidate(candidates, workspaceId, dateKey)
}

/** Create a new daily note matching Aurora's `getDailyNote` shape (`type: 'daily'`, `icon: '📅'`). */
export async function createDailyNote(workspaceId: string, dateKey: string): Promise<AuroraObjectRecord> {
  return createObject(workspaceId, DAILY_NOTE_OBJECT_TYPE, dateKey, { icon: DAILY_NOTE_ICON })
}

// ── Custom object types and templates ───────────────────────────────────────

function mapObjectType(record: Record<string, unknown>): ObjectTypeDef {
  const rawSchema = record['schema']
  let schema: ObjectTypeSchema[] = []
  if (Array.isArray(rawSchema)) schema = rawSchema as ObjectTypeSchema[]
  else if (typeof rawSchema === 'string' && rawSchema.trim()) {
    const parsed = JSON.parse(rawSchema) as unknown
    if (!Array.isArray(parsed)) throw new Error('Invalid object type schema response')
    schema = parsed as ObjectTypeSchema[]
  }
  return {
    id: String(record['id'] ?? ''),
    workspace_id: String(record['workspace_id'] ?? ''),
    name: String(record['name'] ?? ''),
    icon: typeof record['icon'] === 'string' && record['icon'] ? record['icon'] : null,
    color: typeof record['color'] === 'string' && record['color'] ? record['color'] : null,
    schema,
    created_at: String(record['created_at'] ?? record['created'] ?? ''),
    updated_at: String(record['updated_at'] ?? record['updated'] ?? ''),
  }
}

export async function listAuroraObjectTypes(workspaceId: string): Promise<ObjectTypeDef[]> {
  const client = getAuroraClient()
  const filter = client.filter('workspace_id = {:wid}', { wid: workspaceId })
  const output: ObjectTypeDef[] = []
  for (let page = 1; page <= 100; page += 1) {
    const response = await client.collection('object_types').listPage({ filter, sort: 'created_at', page, perPage: 50 })
    const mapped = response.items.map(mapObjectType)
    if (mapped.some((entry) => entry.workspace_id !== workspaceId)) throw new Error('Object type lookup returned a foreign workspace record')
    output.push(...mapped)
    if (!response.totalPages || page >= response.totalPages) break
    if (page === 100) throw new Error('Object type lookup exceeded its safety page limit')
  }
  return output
}

export async function createAuroraObjectType(
  workspaceId: string,
  input: { id: string; name: string; icon: string | null; color: string | null; schema: ObjectTypeSchema[] },
): Promise<ObjectTypeDef> {
  const record = await getAuroraClient().collection('object_types').create({
    id: input.id,
    workspace_id: workspaceId,
    name: input.name,
    icon: input.icon ?? '',
    color: input.color ?? '',
    schema: input.schema,
  })
  const created = mapObjectType(record)
  if (created.workspace_id !== workspaceId || created.id !== input.id) throw new Error('Object type writer returned an invalid record')
  return created
}

export async function updateAuroraObjectType(
  workspaceId: string,
  id: string,
  changes: { name?: string; icon?: string | null; color?: string | null; schema?: ObjectTypeSchema[] },
): Promise<ObjectTypeDef> {
  const client = getAuroraClient()
  const existing = mapObjectType(await client.collection('object_types').get(id))
  if (existing.workspace_id !== workspaceId) throw new ToolNotFoundError(`Object type ${id} not found in this workspace`)
  const body: Record<string, unknown> = {}
  if (changes.name !== undefined) body['name'] = changes.name
  if (changes.icon !== undefined) body['icon'] = changes.icon ?? ''
  if (changes.color !== undefined) body['color'] = changes.color ?? ''
  if (changes.schema !== undefined) body['schema'] = changes.schema
  const updated = mapObjectType(await client.collection('object_types').update(id, body))
  if (updated.workspace_id !== workspaceId || updated.id !== id) throw new Error('Object type writer returned an invalid record')
  return updated
}

export async function listAuroraTemplates(workspaceId: string, type?: string): Promise<AuroraObjectRecord[]> {
  return (await listAuroraTemplatesPage(workspaceId, type)).items
}

export async function listAuroraTemplatesPage(
  workspaceId: string,
  type?: string,
): Promise<CollectionPage<AuroraObjectRecord>> {
  const client = getAuroraClient()
  const filter = type
    ? client.filter('workspace_id = {:wid} && is_deleted = false && is_template = true && type = {:type}', { wid: workspaceId, type })
    : client.filter('workspace_id = {:wid} && is_deleted = false && is_template = true', { wid: workspaceId })
  const page = await client.collection('objects').listPage({ filter, sort: '-updated_at', page: 1, perPage: 50 })
  return { ...page, items: page.items.map(mapObject) }
}

function propertyValueField(valueType: PropertyValueType): keyof Pick<AuroraPropertyRecord, 'value_text' | 'value_num' | 'value_date' | 'value_bool' | 'value_ref'> {
  if (valueType === 'number' || valueType === 'progress') return 'value_num'
  if (valueType === 'date') return 'value_date'
  if (valueType === 'boolean') return 'value_bool'
  if (valueType === 'relation' || valueType === 'person' || valueType === 'file') return 'value_ref'
  return 'value_text'
}

export async function upsertAuroraPropertyStable(
  objectId: string,
  workspaceId: string,
  key: string,
  valueType: PropertyValueType,
  value: string | number | boolean | null,
): Promise<void> {
  const object = await getObject(objectId, workspaceId)
  if (!object) throw new ToolNotFoundError(`Object ${objectId} not found in this workspace`)
  if ((valueType === 'relation' || valueType === 'person') && value !== null) {
    const target = await getObject(String(value), workspaceId)
    if (!target) throw new ToolInputError(`Template property "${key}" references an object outside this workspace`)
  }
  const client = getAuroraClient()
  const existing = await client.collection('object_properties').listPage({
    filter: client.filter('object_id = {:oid} && key = {:key} && workspace_id = {:wid}', { oid: objectId, key, wid: workspaceId }),
    page: 1,
    perPage: 1,
  })
  const fieldName = propertyValueField(valueType)
  const storedValue = (valueType === 'multi_select' && typeof value === 'string' && !value.startsWith('['))
    ? JSON.stringify(value.split(',').map((entry) => entry.trim()).filter(Boolean))
    : value
  const body = {
    value_type: valueType,
    value_text: null,
    value_num: null,
    value_date: null,
    value_bool: null,
    value_ref: null,
    [fieldName]: storedValue,
  }
  if (existing.items[0]?.['id']) await client.collection('object_properties').update(String(existing.items[0]['id']), body)
  else await client.collection('object_properties').create({ object_id: objectId, key, ...body })
}

function plainTextDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: text.split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
  }
}

export async function createAuroraTemplate(input: AuroraTemplateInput): Promise<AuroraObjectRecord> {
  const title = input.title.trim()
  if (!title || title.length > 200) throw new ToolInputError('Template title must be 1-200 characters')
  if ((input.body?.length ?? 0) > 100_000) throw new ToolInputError('Template body is too large')
  let schema: ObjectTypeSchema[] = []
  if (input.type.startsWith('custom:')) {
    const typeId = input.type.slice('custom:'.length)
    const target = (await listAuroraObjectTypes(input.workspaceId)).find((entry) => entry.id === typeId)
    if (!target) throw new ToolInputError('Template custom object type does not exist in this workspace')
    schema = target.schema
  }
  const fields = new Map(schema.map((fieldValue) => [fieldValue.key, fieldValue]))
  for (const value of input.defaults ?? []) {
    const field = fields.get(value.key)
    if (input.type.startsWith('custom:') && (!field || field.value_type !== value.valueType)) {
      throw new ToolInputError(`Template default "${value.key}" is not declared with the matching value type`)
    }
  }
  let object = input.objectId ? await getObject(input.objectId, input.workspaceId) : null
  if (object && (
    object.type !== input.type || object.title !== title || object.is_deleted || !object.is_template
    || (input.icon !== undefined && object.icon !== input.icon)
  )) {
    throw new ToolInputError('Planned template ID already belongs to a different object')
  }
  object ??= await createObject(input.workspaceId, input.type, title, {
    id: input.objectId,
    icon: input.icon,
    isTemplate: true,
  })
  if (!object.is_template) throw new Error('Template writer did not create a template object')
  if (input.body !== undefined) await setContent(object.id, input.workspaceId, plainTextDocument(input.body))
  for (const value of input.defaults ?? []) {
    await upsertAuroraPropertyStable(object.id, input.workspaceId, value.key, value.valueType, value.value)
  }
  return object
}

function propertyRecordValue(record: AuroraPropertyRecord): string | number | boolean | null {
  return record.value_text ?? record.value_num ?? record.value_date ?? record.value_bool ?? record.value_ref
}

export async function createAuroraObjectFromTemplate(
  workspaceId: string,
  templateId: string,
  objectId?: string,
): Promise<string> {
  const template = await getObject(templateId, workspaceId)
  if (!template || template.is_deleted || !template.is_template) throw new ToolNotFoundError('Template is not available in this workspace')
  let schema: ObjectTypeSchema[] = []
  if (template.type.startsWith('custom:')) {
    const objectType = (await listAuroraObjectTypes(workspaceId)).find((entry) => entry.id === template.type.slice('custom:'.length))
    if (!objectType) throw new ToolInputError('Template custom object type no longer exists')
    schema = objectType.schema
  }
  const allowedFields = new Map(schema.map((fieldValue) => [fieldValue.key, fieldValue]))
  const [content, properties] = await Promise.all([
    getContentJson(templateId, workspaceId),
    listProperties([templateId], workspaceId),
  ])
  let created = objectId ? await getObject(objectId, workspaceId) : null
  if (created && (
    created.type !== template.type || created.title !== template.title || created.is_deleted || created.is_template
  )) throw new ToolInputError('Planned object ID already belongs to a different object')
  created ??= await createObject(workspaceId, template.type, template.title ?? 'Untitled', {
    id: objectId,
    icon: template.icon,
  })
  if (content) await setContent(created.id, workspaceId, content)
  for (const property of properties) {
    const declared = allowedFields.get(property.key)
    if (template.type.startsWith('custom:') && (!declared || declared.value_type !== property.value_type)) continue
    const valueType = property.value_type as PropertyValueType
    const value = propertyRecordValue(property)
    if (value !== null) await upsertAuroraPropertyStable(created.id, workspaceId, property.key, valueType, value)
  }
  return created.id
}

export async function setAuroraContentStable(
  workspaceId: string,
  objectId: string,
  content: Record<string, unknown>,
): Promise<void> {
  const object = await getObject(objectId, workspaceId)
  if (!object) throw new ToolNotFoundError(`Object ${objectId} not found in this workspace`)
  await getAuroraClient().collection('content').create({ object_id: objectId, content_json: content })
}

export type AuroraArtifactCapabilities = {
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
}

export type AuroraImportCapabilities = {
  workspaceId: string
  role: string
  scopes: string[]
  e2ee: { enabled: boolean; importBlocked: boolean; reason: string | null }
  upload: { maxBytes: number; mimePolicy: unknown; limitBytes: number; usedBytes: number; remainingBytes: number }
  storage: { available: boolean; backend: string }
  artifacts?: AuroraArtifactCapabilities
}

function readStringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) return null
  return [...value]
}

function normalizeArtifactCapabilities(value: unknown): AuroraArtifactCapabilities | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid AuroraCloud artifact capability response')
  const raw = value as Record<string, unknown>
  const tiers = readStringList(raw['tiers'])
  const themeModes = readStringList(raw['themeModes'])
  const runtimeLibs = readStringList(raw['runtimeLibs'])
  const themeTokens = readStringList(raw['themeTokens'])
  const presentationLayouts = readStringList(raw['presentationLayouts'])
  const presentationThemes = readStringList(raw['presentationThemes'])
  if (
    typeof raw['supported'] !== 'boolean'
    || typeof raw['e2eeBlocked'] !== 'boolean'
    || !tiers || !themeModes || !runtimeLibs || !themeTokens || !presentationLayouts || !presentationThemes
    || typeof raw['maxFrames'] !== 'number' || !Number.isFinite(raw['maxFrames']) || raw['maxFrames'] < 1
    || typeof raw['assetUriScheme'] !== 'string' || !raw['assetUriScheme'].trim()
  ) {
    throw new Error('Invalid AuroraCloud artifact capability response')
  }
  return {
    supported: raw['supported'],
    e2eeBlocked: raw['e2eeBlocked'],
    tiers,
    themeModes,
    runtimeLibs,
    maxFrames: Math.round(raw['maxFrames']),
    themeTokens,
    presentationLayouts,
    presentationThemes,
    assetUriScheme: raw['assetUriScheme'],
  }
}

export async function getAuroraImportCapabilities(workspaceId: string): Promise<AuroraImportCapabilities> {
  const response = await getAuroraClient().request<Partial<AuroraImportCapabilities>>(
    auroraRoute('importCapabilities', { workspaceId: encodeURIComponent(workspaceId) }),
    { method: 'GET' },
  )
  if (
    response.workspaceId !== workspaceId || typeof response.role !== 'string' || !Array.isArray(response.scopes)
    || !response.scopes.every((scope) => typeof scope === 'string')
    || !response.e2ee || typeof response.e2ee.importBlocked !== 'boolean'
    || !response.upload || typeof response.upload.maxBytes !== 'number' || typeof response.upload.remainingBytes !== 'number'
    || !response.storage || typeof response.storage.available !== 'boolean'
  ) throw new Error('Invalid AuroraCloud import capability response')
  const artifacts = normalizeArtifactCapabilities(response.artifacts)
  return {
    ...(response as AuroraImportCapabilities),
    ...(artifacts ? { artifacts } : {}),
  }
}

export type AuroraAttachmentUpload = {
  id: string
  workspaceId: string
  objectId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  url: string
  assetUri?: string
}

export async function uploadAuroraMcpAttachment(input: {
  workspaceId: string
  objectId: string
  fileName: string
  mimeType: string
  bytes: Buffer
  idempotencyKey: string
}): Promise<AuroraAttachmentUpload> {
  const fileName = input.fileName.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 240) || 'attachment.bin'
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(input.bytes)], { type: input.mimeType || 'application/octet-stream' }), fileName)
  const response = await getAuroraClient().request<Partial<AuroraAttachmentUpload>>(
    auroraRoute('objectAttachments', { workspaceId: encodeURIComponent(input.workspaceId), objectId: encodeURIComponent(input.objectId) }),
    { method: 'POST', rawBody: form, headers: { 'idempotency-key': input.idempotencyKey } },
  )
  if (
    response.workspaceId !== input.workspaceId || response.objectId !== input.objectId
    || typeof response.id !== 'string' || typeof response.fileName !== 'string'
    || typeof response.mimeType !== 'string' || response.sizeBytes !== input.bytes.length || typeof response.url !== 'string'
    || (response.assetUri !== undefined && typeof response.assetUri !== 'string')
  ) throw new Error('Invalid AuroraCloud attachment upload response')
  return response as AuroraAttachmentUpload
}

export async function updateObjectTitle(
  id: string,
  title: string,
  workspaceId: string,
  options: { expectedObjectUpdatedAt?: string } = {},
): Promise<void> {
  // Verify ownership before update
  const obj = await getObject(id, workspaceId)
  if (!obj) throw new ToolNotFoundError(`Object ${id} not found in this workspace`)
  const client = getAuroraClient()
  if (options.expectedObjectUpdatedAt === undefined) {
    await client.collection('objects').update(id, { title })
    return
  }
  // #51: AuroraCloud writes only over the row the caller checked.
  await guardedWrite(() => client.collection('objects').update(id, {
    title,
    _expected_record: { updated_at: options.expectedObjectUpdatedAt },
  }))
}

/** A row's id and time, as a write guard holds it (#51). `null`: the caller saw no row. */
export type GuardedRow = { id: string; updated_at: string } | null

const CHANGED_ON_AURORACLOUD = 'The object changed on AuroraCloud after it was read. Read it again with get_object, then retry with its new updated_at.'

/** Runs a write that carries `_expected_record`; AuroraCloud's 409 for it becomes a conflict. */
async function guardedWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof AuroraApiError && error.status === 409) throw new ToolConflictError(CHANGED_ON_AURORACLOUD)
    throw error
  }
}

/** The object's content row, for a guarded content write (#51). */
export async function readContentRow(objectId: string, workspaceId: string): Promise<GuardedRow> {
  const client = getAuroraClient()
  const records = await client.collection('content').listPage({
    filter: client.filter('object_id = {:id} && workspace_id = {:wid}', { id: objectId, wid: workspaceId }),
    page: 1,
    perPage: 1,
  })
  const row = records.items[0]
  if (!row) return null
  return { id: String(row.id), updated_at: String(row['updated_at'] ?? '') }
}

/** One property row, for a guarded property write (#51). */
export async function readPropertyRow(objectId: string, workspaceId: string, key: string): Promise<GuardedRow> {
  const client = getAuroraClient()
  const records = await client.collection('object_properties').listPage({
    filter: client.filter('object_id = {:oid} && key = {:key} && workspace_id = {:wid}', { oid: objectId, key, wid: workspaceId }),
    page: 1,
    perPage: 1,
  })
  const row = records.items[0]
  if (!row) return null
  return { id: String(row.id), updated_at: String(row['updated_at'] ?? '') }
}

export async function deleteObject(id: string, workspaceId: string): Promise<void> {
  const obj = await getObject(id, workspaceId)
  if (!obj) throw new ToolNotFoundError(`Object ${id} not found in this workspace`)
  const client = getAuroraClient()
  await client.collection('objects').update(id, { is_deleted: true })
}

export async function restoreObject(id: string, workspaceId: string): Promise<boolean> {
  const obj = await getObject(id, workspaceId)
  if (!obj) throw new ToolNotFoundError(`Object ${id} not found in this workspace`)
  if (!obj.is_deleted) return false
  await getAuroraClient().collection('objects').update(id, { is_deleted: false })
  return true
}

// ── Content ──────────────────────────────────────────────────────────────────

/** Sentinel returned by getContent when content is E2EE-encrypted. */
export const E2EE_LOCKED_SENTINEL = '<<E2EE_LOCKED>>'

function isE2eeEncryptedPayload(json: unknown): boolean {
  if (typeof json === 'string') {
    return json.startsWith('v1:') || json.startsWith('v2:') || json.startsWith(E2EE_MARKER)
  }
  return Boolean(json)
    && typeof json === 'object'
    && !Array.isArray(json)
    && typeof (json as Record<string, unknown>)[E2EE_MARKER] === 'string'
}

/**
 * Read an object's content as plain text.
 *
 * Returns distinct availability states:
 *   - `not_found` — the object does not exist in this workspace
 *   - `empty` — the object exists but has no content record or empty content
 *   - `encrypted_locked` — content is end-to-end encrypted (cannot be read)
 *   - `permission_denied` — the token lacks `read:content` scope
 *   - `available` — content was read successfully
 */
export async function getContent(
  objectId: string,
  workspaceId: string,
  options: { format?: ContentFormat } = {},
): Promise<ContentReadResult> {
  try {
    // Verify object belongs to workspace
    const obj = await getObject(objectId, workspaceId)
    if (!obj) return { availability: 'not_found', text: null }

    const client = getAuroraClient()
    const records = await client.collection('content').listPage({
      filter: client.filter('object_id = {:id} && workspace_id = {:wid}', { id: objectId, wid: workspaceId }),
      page: 1,
      perPage: 1,
    })
    const r = records.items[0]
    if (!r) return { availability: 'empty', text: null }
    const json = r['content_json']
    if (!json) return { availability: 'empty', text: null }
    if (isE2eeEncryptedPayload(json)) {
      emitDiagnosticLog({
        level: 'warning',
        logger: 'aurora-mcp.e2ee',
        event: 'encrypted_content_skipped',
        message: 'Skipped end-to-end encrypted object content.',
        details: { area: 'content' },
      })
      return { availability: 'encrypted_locked', text: null }
    }
    const parsed = (typeof json === 'string' ? JSON.parse(json) : json) as Record<string, unknown>
    const format = options.format ?? 'text'
    const text = format === 'markdown' && parsed['type'] === 'doc'
      ? tipTapDocToMarkdown(parsed)
      : extractTextFromDoc(parsed)
    return text.trim()
      ? { availability: 'available', text }
      : { availability: 'empty', text: null }
  } catch (error) {
    if (error instanceof AuroraApiError && error.status === 403) {
      return { availability: 'permission_denied', text: null }
    }
    if (error instanceof AuroraApiError && error.status === 404) {
      return { availability: 'not_found', text: null }
    }
    throw error
  }
}

/**
 * Read an object's full readable content and parsed document without the legacy
 * 3,000-character truncation so `get_object` can enforce explicit `max_chars`,
 * `offset`, and `section` slicing (#53).
 */
export async function getFullContent(
  objectId: string,
  workspaceId: string,
  options: { format?: ContentFormat } = {},
): Promise<FullContentReadResult> {
  try {
    const obj = await getObject(objectId, workspaceId)
    if (!obj) return { availability: 'not_found', text: null, doc: null }

    const client = getAuroraClient()
    const records = await client.collection('content').listPage({
      filter: client.filter('object_id = {:id} && workspace_id = {:wid}', { id: objectId, wid: workspaceId }),
      page: 1,
      perPage: 1,
    })
    const r = records.items[0]
    if (!r) return { availability: 'empty', text: null, doc: null }
    const json = r['content_json']
    if (!json) return { availability: 'empty', text: null, doc: null }
    if (isE2eeEncryptedPayload(json)) {
      emitDiagnosticLog({
        level: 'warning',
        logger: 'aurora-mcp.e2ee',
        event: 'encrypted_content_skipped',
        message: 'Skipped end-to-end encrypted object content.',
        details: { area: 'content' },
      })
      return { availability: 'encrypted_locked', text: null, doc: null }
    }
    const parsed = (typeof json === 'string' ? JSON.parse(json) : json) as Record<string, unknown>
    const format = options.format ?? 'text'
    const text = format === 'markdown' && parsed['type'] === 'doc'
      ? tipTapDocToMarkdown(parsed)
      : extractTextFromDoc(parsed, false)
    return text.trim()
      ? { availability: 'available', text, doc: parsed }
      : { availability: 'empty', text: null, doc: parsed }
  } catch (error) {
    if (error instanceof AuroraApiError && error.status === 403) {
      return { availability: 'permission_denied', text: null, doc: null }
    }
    if (error instanceof AuroraApiError && error.status === 404) {
      return { availability: 'not_found', text: null, doc: null }
    }
    throw error
  }
}

/**
 * Batch-read stored content rows for up to N objects in one workspace (groups
 * of 50). Encrypted envelopes are flagged (`encrypted: true`, `doc: null`) and
 * never parsed or returned.
 */
export async function listContentRecords(
  objectIds: readonly string[],
  workspaceId: string,
): Promise<Map<string, AuroraContentLookupEntry>> {
  const uniqueIds = [...new Set(objectIds.map((id) => id.trim()).filter(Boolean))]
  const result = new Map<string, AuroraContentLookupEntry>()
  if (!uniqueIds.length) return result
  const client = getAuroraClient()

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const batch = uniqueIds.slice(i, i + 50)
    const clauses = batch.map((_, idx) => `object_id = {:id${idx}}`)
    const params: Record<string, string> = { wid: workspaceId }
    batch.forEach((id, idx) => { params[`id${idx}`] = id })
    const filter = client.filter(`(${clauses.join(' || ')}) && workspace_id = {:wid}`, params)
    const page = await client.collection('content').listPage({ filter, page: 1, perPage: 50 })
    for (const row of page.items) {
      const objectId = typeof row['object_id'] === 'string' ? row['object_id'] : ''
      if (!objectId) continue
      const rowWorkspace = typeof row['workspace_id'] === 'string' ? row['workspace_id'] : null
      if (rowWorkspace && rowWorkspace !== workspaceId) continue
      const raw = row['content_json']
      if (!raw) {
        result.set(objectId, { encrypted: false, doc: null })
        continue
      }
      if (isE2eeEncryptedPayload(raw)) {
        result.set(objectId, { encrypted: true, doc: null })
        continue
      }
      try {
        const parsed = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw
        const doc = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null
        result.set(objectId, { encrypted: false, doc })
      } catch {
        result.set(objectId, { encrypted: false, doc: null })
      }
    }
  }
  return result
}

/**
 * List non-deleted comments on one object in the granted workspace (#61).
 * Carries `workspace_id` in the filter so AuroraCloud pins MCP client grants.
 */
export async function listCommentsForObject(
  objectId: string,
  workspaceId: string,
  options: { maxPages?: number } = {},
): Promise<{ items: AuroraCommentRecord[]; truncatedByCap: boolean }> {
  const maxPages = options.maxPages ?? 20
  const client = getAuroraClient()
  const filter = client.filter('object_id = {:oid} && is_deleted = false && workspace_id = {:wid}', {
    oid: objectId,
    wid: workspaceId,
  })
  const items: AuroraCommentRecord[] = []
  let truncatedByCap = false

  for (let page = 1; page <= maxPages; page += 1) {
    const result = await client.collection('comments').listPage({
      filter,
      sort: 'created_at',
      page,
      perPage: 50,
    })
    for (const raw of result.items) {
      const recordWorkspace = typeof raw['workspace_id'] === 'string' ? raw['workspace_id'] : workspaceId
      if (recordWorkspace !== workspaceId) continue
      const recordObjectId = typeof raw['object_id'] === 'string' ? raw['object_id'] : ''
      if (recordObjectId !== objectId) continue
      items.push({
        id: String(raw['id'] ?? ''),
        object_id: recordObjectId,
        workspace_id: recordWorkspace,
        block_id: typeof raw['block_id'] === 'string' && raw['block_id'] ? raw['block_id'] : null,
        parent_id: typeof raw['parent_id'] === 'string' && raw['parent_id'] ? raw['parent_id'] : null,
        user_id: typeof raw['user_id'] === 'string' ? raw['user_id'] : '',
        body: typeof raw['body'] === 'string' ? raw['body'] : '',
        mention_user_ids: Array.isArray(raw['mention_user_ids'])
          ? raw['mention_user_ids'].filter((entry): entry is string => typeof entry === 'string')
          : [],
        is_deleted: Boolean(raw['is_deleted']),
        resolved_at: typeof raw['resolved_at'] === 'string' && raw['resolved_at'] ? raw['resolved_at'] : null,
        resolved_by: typeof raw['resolved_by'] === 'string' && raw['resolved_by'] ? raw['resolved_by'] : null,
        guest_name: typeof raw['guest_name'] === 'string' && raw['guest_name'] ? raw['guest_name'] : null,
        created_at: String(raw['created_at'] ?? raw['created'] ?? ''),
        updated_at: String(raw['updated_at'] ?? raw['updated'] ?? ''),
      })
    }
    if (!result.totalPages || page >= result.totalPages) break
    if (page === maxPages) truncatedByCap = true
  }

  return { items, truncatedByCap }
}

export async function getContentJson(objectId: string, workspaceId: string): Promise<Record<string, unknown> | null> {
  return (await readContentSnapshot(objectId, workspaceId)).document
}

// Keep the payload and its revision together so an append cannot replace a
// concurrent edit, even if that edit lands between the read and the write.
async function readContentSnapshot(objectId: string, workspaceId: string): Promise<{
  document: Record<string, unknown> | null
  revision: GuardedRow
}> {
  const obj = await getObject(objectId, workspaceId)
  if (!obj) return { document: null, revision: null }

  const client = getAuroraClient()
  const records = await client.collection('content').listPage({
    filter: client.filter('object_id = {:id} && workspace_id = {:wid}', { id: objectId, wid: workspaceId }),
    page: 1,
    perPage: 1,
  })
  const r = records.items[0]
  if (!r) return { document: null, revision: null }
  const revision = { id: String(r.id), updated_at: String(r['updated_at'] ?? '') }
  const json = r['content_json']
  if (!json) return { document: null, revision }
  if (isE2eeEncryptedPayload(json)) {
    throw new ToolInputError('Object content is end-to-end encrypted and cannot be modified by the MCP server')
  }
  const document = typeof json === 'string' ? JSON.parse(json) : json
  return { document: document as Record<string, unknown>, revision }
}

export async function searchWorkspaceKnowledgePageServer(
  workspaceId: string,
  query: string,
  options: WorkspaceKnowledgeSearchOptions = {},
): Promise<WorkspaceKnowledgeSearchPage> {
  const trimmedWorkspaceId = workspaceId.trim()
  const trimmedQuery = query.trim()
  const clampedLimit = Math.max(1, Math.min(50, options.limit ?? 20))
  const clampedOffset = Math.max(0, Math.min(10_000, options.offset ?? 0))
  if (!trimmedWorkspaceId || !trimmedQuery) {
    return { items: [], offset: clampedOffset, total: 0, hasMore: false, rawCount: 0, serverPaginated: false }
  }

  const queryParts = [
    `q=${encodeURIComponent(trimmedQuery)}`,
    `limit=${clampedLimit}`,
  ]
  if (clampedOffset > 0) queryParts.push(`offset=${clampedOffset}`)
  if (options.updatedBefore) queryParts.push(`updatedBefore=${encodeURIComponent(options.updatedBefore)}`)
  if (options.type) queryParts.push(`type=${encodeURIComponent(options.type)}`)

  const payload = await getAuroraClient().request<Partial<WorkspaceKnowledgeResponse>>(
    `${auroraRoute('knowledgeSearch', { workspaceId: trimmedWorkspaceId })}?${queryParts.join('&')}`,
    { method: 'GET' },
  )
  const rawCount = Array.isArray(payload?.items) ? payload.items.length : 0
  const normalized = normalizeWorkspaceKnowledgeResponse(payload)
  const serverPaginated =
    normalized.hasMore !== undefined
    || normalized.total !== undefined
    || normalized.offset !== undefined
  const offset = normalized.offset ?? clampedOffset
  const total = normalized.total ?? null
  const hasMore = normalized.hasMore ?? (total !== null ? offset + rawCount < total : false)
  return {
    items: normalized.items,
    offset,
    total,
    hasMore,
    rawCount,
    serverPaginated,
  }
}

export async function searchWorkspaceKnowledgeServer(
  workspaceId: string,
  query: string,
  limit = 20,
): Promise<WorkspaceKnowledgeSource[]> {
  const page = await searchWorkspaceKnowledgePageServer(workspaceId, query, { limit })
  return page.items
}

export async function searchWorkspaceObjectsServer(
  workspaceId: string,
  query: string,
  options: { limit?: number; offset?: number; type?: string; updatedBefore?: string | null } = {},
): Promise<AuroraObjectSearchPage> {
  const trimmedWorkspaceId = workspaceId.trim()
  const trimmedQuery = query.trim()
  const clampedLimit = Math.max(1, Math.min(50, options.limit ?? 10))
  const clampedOffset = Math.max(0, Math.min(10_000, options.offset ?? 0))
  if (!trimmedWorkspaceId || !trimmedQuery) {
    return {
      workspaceId: trimmedWorkspaceId,
      query: trimmedQuery,
      limit: clampedLimit,
      offset: clampedOffset,
      total: 0,
      hasMore: false,
      items: [],
      rawCount: 0,
    }
  }

  const queryParts = [
    `q=${encodeURIComponent(trimmedQuery)}`,
    `limit=${clampedLimit}`,
  ]
  if (clampedOffset > 0) queryParts.push(`offset=${clampedOffset}`)
  if (options.type) queryParts.push(`type=${encodeURIComponent(options.type)}`)
  if (options.updatedBefore) queryParts.push(`updatedBefore=${encodeURIComponent(options.updatedBefore)}`)

  const payload = await getAuroraClient().request<Record<string, unknown>>(
    `${auroraRoute('mcpObjectSearch', { workspaceId: encodeURIComponent(trimmedWorkspaceId) })}?${queryParts.join('&')}`,
    { method: 'GET' },
  )
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload['items'])) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered an object search request without its items list.')
  }

  const rawItems = payload['items'] as unknown[]
  const parsed: AuroraObjectSearchItem[] = []
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered an object search request with an invalid row.')
    }
    const row = entry as Record<string, unknown>
    const id = typeof row['id'] === 'string' ? row['id'].trim() : ''
    const objectType = typeof row['objectType'] === 'string' && row['objectType'].trim()
      ? row['objectType'].trim()
      : ''
    if (!id || !objectType) {
      throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered an object search request with a row this server cannot read.')
    }
    if (isHiddenSystemObjectType(objectType)) continue
    const rawTitle = typeof row['title'] === 'string' ? row['title'] : null
    parsed.push({
      id,
      title: rawTitle && !isEncryptedMetadataValue(rawTitle) ? rawTitle : null,
      objectType,
      icon: typeof row['icon'] === 'string' && row['icon'] ? row['icon'] : null,
      updatedAt: typeof row['updatedAt'] === 'string' && row['updatedAt'] ? row['updatedAt'] : null,
      deepLink: typeof row['deepLink'] === 'string' && row['deepLink'] ? row['deepLink'] : `/object/${id}`,
    })
  }

  const offset = typeof payload['offset'] === 'number' && Number.isInteger(payload['offset']) && payload['offset'] >= 0
    ? payload['offset']
    : clampedOffset
  const total = typeof payload['total'] === 'number' && Number.isInteger(payload['total']) && payload['total'] >= 0
    ? payload['total']
    : offset + rawItems.length
  const hasMore = typeof payload['hasMore'] === 'boolean'
    ? payload['hasMore']
    : offset + rawItems.length < total

  return {
    workspaceId: typeof payload['workspaceId'] === 'string' ? payload['workspaceId'] : trimmedWorkspaceId,
    query: typeof payload['query'] === 'string' ? payload['query'] : trimmedQuery,
    limit: typeof payload['limit'] === 'number' && Number.isInteger(payload['limit']) ? payload['limit'] : clampedLimit,
    offset,
    total,
    hasMore,
    items: parsed,
    rawCount: rawItems.length,
  }
}

export async function listObjectBacklinksServer(
  workspaceId: string,
  objectId: string,
  options: { limit?: number; offset?: number; updatedBefore?: string | null; maxSnippetChars?: number } = {},
): Promise<AuroraBacklinksResponse> {
  const trimmedWorkspaceId = workspaceId.trim()
  const trimmedObjectId = objectId.trim()
  if (!trimmedWorkspaceId || !trimmedObjectId) {
    throw new ToolInputError('workspace_id and object id are required')
  }

  const clampedLimit = Math.max(1, Math.min(50, options.limit ?? 20))
  const clampedOffset = Math.max(0, Math.min(10_000, options.offset ?? 0))
  const clampedSnippetChars = Math.max(40, Math.min(500, options.maxSnippetChars ?? 120))
  const queryParts = [
    `limit=${clampedLimit}`,
    `maxSnippetChars=${clampedSnippetChars}`,
  ]
  if (clampedOffset > 0) queryParts.push(`offset=${clampedOffset}`)
  if (options.updatedBefore) queryParts.push(`updatedBefore=${encodeURIComponent(options.updatedBefore)}`)

  const payload = await getAuroraClient().request<Record<string, unknown>>(
    `${auroraRoute('mcpObjectBacklinks', {
      workspaceId: encodeURIComponent(trimmedWorkspaceId),
      objectId: encodeURIComponent(trimmedObjectId),
    })}?${queryParts.join('&')}`,
    { method: 'GET' },
  )
  if (
    !payload
    || typeof payload !== 'object'
    || !payload['target']
    || typeof payload['target'] !== 'object'
    || Array.isArray(payload['target'])
    || !Array.isArray(payload['items'])
  ) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a backlinks request with a shape this server cannot read.')
  }

  const rawTarget = payload['target'] as Record<string, unknown>
  const targetId = typeof rawTarget['id'] === 'string' ? rawTarget['id'].trim() : ''
  const targetType = typeof rawTarget['objectType'] === 'string' && rawTarget['objectType'].trim()
    ? rawTarget['objectType'].trim()
    : 'page'
  if (!targetId) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a backlinks request without a target object id.')
  }
  const rawTargetTitle = typeof rawTarget['title'] === 'string' ? rawTarget['title'] : null
  const target = {
    id: targetId,
    title: rawTargetTitle && !isEncryptedMetadataValue(rawTargetTitle) ? rawTargetTitle : null,
    objectType: targetType,
    updatedAt: typeof rawTarget['updatedAt'] === 'string' && rawTarget['updatedAt'] ? rawTarget['updatedAt'] : null,
  }

  const rawAvailability = payload['availability']
  const availability: AuroraBacklinksResponse['availability'] =
    rawAvailability === 'encrypted' || rawAvailability === 'encrypted_locked'
      ? rawAvailability
      : 'available'

  const rawItems = payload['items'] as unknown[]
  const items: AuroraBacklinkItem[] = []
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a backlinks request with an invalid item.')
    }
    const row = entry as Record<string, unknown>
    const sourceId = typeof row['sourceId'] === 'string' ? row['sourceId'].trim() : ''
    const objectType = typeof row['objectType'] === 'string' && row['objectType'].trim()
      ? row['objectType'].trim()
      : 'page'
    if (!sourceId) {
      throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a backlinks request with an item missing sourceId.')
    }
    if (isHiddenSystemObjectType(objectType)) continue
    const encrypted = Boolean(row['encrypted'])
    const rawTitle = typeof row['title'] === 'string' ? row['title'] : null
    const rawSnippet = typeof row['snippet'] === 'string' ? row['snippet'] : null
    const snippet = encrypted || !rawSnippet || isEncryptedMetadataValue(rawSnippet) ? null : rawSnippet
    items.push({
      sourceId,
      title: rawTitle && !isEncryptedMetadataValue(rawTitle) ? rawTitle : null,
      objectType,
      updatedAt: typeof row['updatedAt'] === 'string' && row['updatedAt'] ? row['updatedAt'] : null,
      snippet,
      encrypted,
      deepLink: typeof row['deepLink'] === 'string' && row['deepLink'] ? row['deepLink'] : `/object/${sourceId}`,
      kind: row['kind'] === 'relation' ? 'relation' : 'link',
    })
  }

  const offset = typeof payload['offset'] === 'number' && Number.isInteger(payload['offset']) && payload['offset'] >= 0
    ? payload['offset']
    : clampedOffset
  const total = typeof payload['total'] === 'number' && Number.isInteger(payload['total']) && payload['total'] >= 0
    ? payload['total']
    : offset + rawItems.length
  const hasMore = typeof payload['hasMore'] === 'boolean'
    ? payload['hasMore']
    : offset + rawItems.length < total

  return {
    target,
    availability,
    limit: typeof payload['limit'] === 'number' && Number.isInteger(payload['limit']) ? payload['limit'] : clampedLimit,
    offset,
    total,
    hasMore,
    items,
    rawCount: rawItems.length,
  }
}

export async function getWorkspaceKnowledgeObjectServer(
  workspaceId: string,
  objectId: string,
  includeFullText = false,
): Promise<WorkspaceKnowledgeSource | null> {
  const trimmedWorkspaceId = workspaceId.trim()
  const trimmedObjectId = objectId.trim()
  if (!trimmedWorkspaceId || !trimmedObjectId) return null

  const payload = await getAuroraClient().request<Partial<WorkspaceKnowledgeResponse>>(
    auroraRoute('knowledgeObject', { workspaceId: trimmedWorkspaceId, objectId: trimmedObjectId }),
    { method: 'GET' },
  )
  const source = normalizeWorkspaceKnowledgeResponse(payload).items[0] ?? null
  if (!source) return null
  return includeFullText ? source : { ...source, plainText: null }
}

export async function listWorkspaceRelatedKnowledgeServer(
  workspaceId: string,
  objectId: string,
  limit = 6,
): Promise<WorkspaceKnowledgeSource[]> {
  const trimmedWorkspaceId = workspaceId.trim()
  const trimmedObjectId = objectId.trim()
  if (!trimmedWorkspaceId || !trimmedObjectId) return []

  const payload = await getAuroraClient().request<Partial<WorkspaceKnowledgeResponse>>(
    `${auroraRoute('knowledgeRelated', { workspaceId: trimmedWorkspaceId, objectId: trimmedObjectId })}?limit=${Math.max(1, Math.min(10, limit))}`,
    { method: 'GET' },
  )
  return normalizeWorkspaceKnowledgeResponse(payload).items
}

export async function listWorkspaceRecentKnowledgeServer(
  workspaceId: string,
  limit = 6,
): Promise<WorkspaceKnowledgeSource[]> {
  const trimmedWorkspaceId = workspaceId.trim()
  if (!trimmedWorkspaceId) return []

  const payload = await getAuroraClient().request<Partial<WorkspaceKnowledgeResponse>>(
    `${auroraRoute('knowledgeRecent', { workspaceId: trimmedWorkspaceId })}?limit=${Math.max(1, Math.min(10, limit))}`,
    { method: 'GET' },
  )
  return normalizeWorkspaceKnowledgeResponse(payload).items
}

export async function getWorkspaceKnowledgeHealthServer(
  workspaceId: string,
): Promise<WorkspaceKnowledgeHealth> {
  const trimmedWorkspaceId = workspaceId.trim()
  if (!trimmedWorkspaceId) throw new ToolInputError('workspace_id is required')

  const payload = await getAuroraClient().request<unknown>(
    auroraRoute('knowledgeHealth', { workspaceId: encodeURIComponent(trimmedWorkspaceId) }),
    { method: 'GET' },
  )
  return normalizeWorkspaceKnowledgeHealth(payload)
}

export async function reindexWorkspaceKnowledgeServer(
  workspaceId: string,
): Promise<WorkspaceKnowledgeReindexResult> {
  const trimmedWorkspaceId = workspaceId.trim()
  if (!trimmedWorkspaceId) throw new ToolInputError('workspace_id is required')

  const payload = await getAuroraClient().request<unknown>(
    auroraRoute('knowledgeReindex', { workspaceId: encodeURIComponent(trimmedWorkspaceId) }),
    { method: 'POST' },
  )
  return normalizeWorkspaceKnowledgeReindex(payload)
}

export async function setContent(
  objectId: string,
  workspaceId: string,
  contentJson: Record<string, unknown>,
  options: { expectedContent?: GuardedRow } = {},
): Promise<void> {
  const obj = await getObject(objectId, workspaceId)
  if (!obj) throw new ToolNotFoundError(`Object ${objectId} not found in this workspace`)

  const client = getAuroraClient()
  const existing = await client.collection('content').listPage({
    filter: client.filter('object_id = {:id} && workspace_id = {:wid}', { id: objectId, wid: workspaceId }),
    page: 1,
    perPage: 1,
  })
  if (options.expectedContent !== undefined) {
    // #51: only over the row the caller read before its check, or none if it
    // saw none. A row that changed since (even to encrypted, after an earlier
    // write of this edit landed) is a conflict, so the caller hears what was saved.
    const expected = options.expectedContent
    const row = existing.items[0]
    if ((row ? String(row.id) : null) !== (expected?.id ?? null)) throw new ToolConflictError(CHANGED_ON_AURORACLOUD)
    if (row && expected && String(row['updated_at'] ?? '') !== expected.updated_at) throw new ToolConflictError(CHANGED_ON_AURORACLOUD)
    if (row && isE2eeEncryptedPayload(row['content_json'])) {
      throw new ToolInputError('Object content is end-to-end encrypted and cannot be modified by the MCP server')
    }
    if (row && expected) {
      await guardedWrite(() => client.collection('content').update(String(row.id), {
        content_json: contentJson,
        _expected_record: { updated_at: expected.updated_at },
      }))
    } else {
      await guardedWrite(() => client.collection('content').create({ object_id: objectId, content_json: contentJson, _expected_record: null }))
    }
    return
  }
  if (existing.items.length > 0 && isE2eeEncryptedPayload(existing.items[0]['content_json'])) {
    throw new ToolInputError('Object content is end-to-end encrypted and cannot be modified by the MCP server')
  }
  if (existing.items.length > 0) {
    await client.collection('content').update(String(existing.items[0].id), { content_json: contentJson })
  } else {
    await client.collection('content').create({ object_id: objectId, content_json: contentJson })
  }
}

/**
 * Check whether an object's content is E2EE-encrypted, without fetching the
 * full content payload. Returns `null` if the object or its content record
 * is missing. Used to pre-check before mixed write operations (e.g. updating
 * both title and content) so the operation fails atomically instead of
 * leaving a half-applied update.
 */
export async function getObjectE2eeStatus(objectId: string, workspaceId: string): Promise<boolean | null> {
  const obj = await getObject(objectId, workspaceId)
  if (!obj) return null
  const client = getAuroraClient()
  try {
    const records = await client.collection('content').listPage({
      filter: client.filter('object_id = {:id} && workspace_id = {:wid}', { id: objectId, wid: workspaceId }),
      page: 1,
      perPage: 1,
    })
    const r = records.items[0]
    if (!r) return null
    return isE2eeEncryptedPayload(r['content_json'])
  } catch (error) {
    if (error instanceof AuroraApiError && error.status === 404) return null
    throw error
  }
}

export async function appendContentText(objectId: string, workspaceId: string, text: string): Promise<void> {
  await appendContentNodes(objectId, workspaceId, plainTextToParagraphNodes(text))
}

export async function appendContentNodes(
  objectId: string,
  workspaceId: string,
  nodes: readonly Record<string, unknown>[],
  options: { trimTrailingEmptyParagraph?: boolean } = {},
): Promise<void> {
  const { document, revision } = await readContentSnapshot(objectId, workspaceId)
  const nextDoc = appendBlocksToDocument(document, nodes, options)
  await setContent(objectId, workspaceId, nextDoc, { expectedContent: revision })
}

// ── Properties (parameterized queries) ───────────────────────────────────────

export async function listProperties(
  objectIds: string[],
  workspaceId: string,
  options: { maxPages?: number } = {},
): Promise<AuroraPropertyRecord[]> {
  if (!objectIds.length) return []
  const maxPages = options.maxPages ?? 10
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new ToolInputError('maxPages must be a positive integer')
  const client = getAuroraClient()
  const results: AuroraPropertyRecord[] = []

  // Batch in groups of 50, using parameterized filters
  for (let i = 0; i < objectIds.length; i += 50) {
    const batch = objectIds.slice(i, i + 50)
    // Build parameterized OR filter for AuroraCloud collection queries.
    const conditions = batch.map((_, idx) => `object_id = {:id${idx}}`)
    const params: Record<string, string> = { wid: workspaceId }
    batch.forEach((id, idx) => { params[`id${idx}`] = id })
    const filter = client.filter(`${conditions.join(' || ')} && workspace_id = {:wid}`, params)

    for (let page = 1; page <= maxPages; page += 1) {
      const records = await client.collection('object_properties').listPage({ filter, page, perPage: 50 })
      for (const r of records.items) {
        results.push({
          id: r['id'] as string,
          object_id: r['object_id'] as string,
          key: r['key'] as string,
          value_type: r['value_type'] as string,
          value_text: (r['value_text'] as string | null) ?? null,
          value_num: (r['value_num'] as number | null) ?? null,
          value_date: (r['value_date'] as string | null) ?? null,
          value_bool: r['value_bool'] != null ? Boolean(r['value_bool']) : null,
          value_ref: (r['value_ref'] as string | null) ?? null,
          updated_at: typeof r['updated_at'] === 'string' ? r['updated_at'] : null,
        })
      }
      if (!records.totalPages || page >= records.totalPages) break
      if (page === maxPages) {
        throw new ToolInputError(`Property collection exceeded the ${maxPages}-page safety limit`)
      }
    }
  }
  return results
}

export async function upsertProperty(
  objectId: string,
  workspaceId: string,
  key: string,
  valueType: string,
  value: string,
  options: { expectedRow?: GuardedRow } = {},
): Promise<void> {
  // Verify object belongs to workspace
  const obj = await getObject(objectId, workspaceId)
  if (!obj) throw new ToolNotFoundError(`Object ${objectId} not found in this workspace`)

  const client = getAuroraClient()
  const existing = await client.collection('object_properties').listPage({
    filter: client.filter('object_id = {:oid} && key = {:key} && workspace_id = {:wid}', { oid: objectId, key, wid: workspaceId }),
    page: 1,
    perPage: 1,
  })
  const valueField =
    valueType === 'number' ? 'value_num' :
    valueType === 'date' ? 'value_date' :
    valueType === 'boolean' ? 'value_bool' :
    'value_text'
  const parsedValue =
    valueType === 'number' ? Number(value) :
    valueType === 'boolean' ? parseBooleanValue(value) :
    value

  const fields = {
    value_type: valueType,
    value_text: null,
    value_num: null,
    value_date: null,
    value_bool: null,
    value_ref: null,
    [valueField]: parsedValue,
  }
  if (options.expectedRow !== undefined) {
    // #51: only over the row the caller read before its check, or none if it saw none.
    const expected = options.expectedRow
    const row = existing.items[0]
    if ((row ? String(row.id) : null) !== (expected?.id ?? null)) throw new ToolConflictError(CHANGED_ON_AURORACLOUD)
    if (row && expected) {
      await guardedWrite(() => client.collection('object_properties').update(String(row.id), {
        ...fields,
        _expected_record: { updated_at: expected.updated_at },
      }))
    } else {
      await guardedWrite(() => client.collection('object_properties').create({ object_id: objectId, key, value_type: valueType, [valueField]: parsedValue, _expected_record: null }))
    }
    return
  }
  if (existing.items.length > 0) {
    await client.collection('object_properties').update(String(existing.items[0].id), fields)
  } else {
    await client.collection('object_properties').create({ object_id: objectId, key, value_type: valueType, [valueField]: parsedValue })
  }
}

function parseBooleanValue(value: string): boolean {
  const v = value.trim().toLowerCase()
  if (v === 'true' || v === '1' || v === 'yes') return true
  return false
}

// ── Members ──────────────────────────────────────────────────────────────────

export async function listMembers(workspaceId: string): Promise<AuroraWorkspaceMember[]> {
  const response = await getAuroraClient().request<{
    members?: Array<{ userId?: string; name: string | null; email: string; role: string }>
    items?: Array<{ userId?: string; user?: { displayName?: string | null; email?: string }; role?: string }>
  }>(auroraRoute('workspaceMembers', { workspaceId }), {
    method: 'GET',
  })
  if (Array.isArray(response.members)) {
    return response.members.map((member) => ({
      id: member.userId ?? '',
      name: member.name,
      email: member.email,
      role: member.role,
    }))
  }
  if (Array.isArray(response.items)) {
    return response.items.map((member) => ({
      id: member.userId ?? '',
      name: member.user?.displayName ?? null,
      email: member.user?.email ?? '',
      role: member.role ?? 'viewer',
    }))
  }
  return []
}

// ── Task lists & statuses ────────────────────────────────────────────────────

/**
 * Task lists are hidden `task_list` objects since auroradocs #1227 (#1137): the
 * list name is the object title and the list's stable id sits in its `list_id`
 * property; tasks point at that id through `task_list_id`. The legacy
 * `task_lists` table is frozen (writes answer 410) and stays readable for one
 * release only, so lists that no device has converted yet are still read from
 * it and merged in by list id; the object always wins.
 */
export type TaskListsSnapshot = {
  lists: AuroraTaskList[]
  /** Lists whose name or id is end-to-end encrypted and cannot be read by this server. */
  encryptedCount: number
  /** Ids of live lists whose id is readable but whose name is encrypted: usable as an exact filter only. */
  encryptedNameIds: string[]
}

const TASK_LIST_PAGE_LIMIT = 20

export async function readTaskLists(workspaceId: string): Promise<TaskListsSnapshot> {
  const client = getAuroraClient()
  const filter = client.filter('workspace_id = {:wid} && type = {:type} && is_template = false', {
    wid: workspaceId,
    type: TASK_LIST_OBJECT_TYPE,
  })
  const objects: AuroraObjectRecord[] = []
  for (let page = 1; page <= TASK_LIST_PAGE_LIMIT; page += 1) {
    const result = await client.collection('objects').listPage({ filter, sort: 'created_at', page, perPage: 50 })
    const mapped = result.items.map(mapObject)
    if (mapped.some((object) => object.workspace_id !== workspaceId)) throw new Error('Task list lookup returned a foreign workspace record')
    objects.push(...mapped.filter((object) => object.type === TASK_LIST_OBJECT_TYPE))
    if (!result.totalPages || page >= result.totalPages) break
  }
  const props = await listProperties(objects.map((object) => object.id), workspaceId, { maxPages: 100 })
  const propsByObject = new Map<string, AuroraPropertyRecord[]>()
  for (const prop of props) {
    const list = propsByObject.get(prop.object_id) ?? []
    list.push(prop)
    propsByObject.set(prop.object_id, list)
  }

  let encryptedCount = 0
  const encryptedNameIds: string[] = []
  const knownListIds = new Set<string>()
  const live: Array<{ list: AuroraTaskList; position: number; createdAt: string }> = []
  for (const object of objects) {
    const byKey = new Map((propsByObject.get(object.id) ?? []).map((prop) => [prop.key, prop]))
    const listIdProp = byKey.get(LIST_KEYS.listId)
    const listId = listIdProp?.value_text ?? null
    if (isEncryptedMetadataValue(listId) || isEncryptedMetadataValue(object.title)) {
      if (!object.is_deleted) encryptedCount += 1
      if (listId && !isEncryptedMetadataValue(listId)) {
        knownListIds.add(listId)
        if (!object.is_deleted) encryptedNameIds.push(listId)
      }
      continue
    }
    // An object whose list id has not arrived yet cannot be matched to its tasks.
    if (!listId) continue
    knownListIds.add(listId)
    // Deleted on some device: the delete wins, and hides the legacy row too.
    if (object.is_deleted) continue
    const defaultStatus = byKey.get(LIST_KEYS.defaultStatus)?.value_text ?? null
    const position = byKey.get(LIST_KEYS.position)?.value_num
    live.push({
      list: {
        id: listId,
        name: object.title ?? '',
        default_status: defaultStatus && !isEncryptedMetadataValue(defaultStatus) ? defaultStatus : null,
      },
      position: typeof position === 'number' ? position : Number.MAX_SAFE_INTEGER,
      createdAt: object.created_at ?? '',
    })
  }
  live.sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))

  const lists = live.map((entry) => entry.list)
  for (const legacy of await readLegacyTaskLists(workspaceId)) {
    if (knownListIds.has(legacy.id)) continue
    if (isEncryptedMetadataValue(legacy.name)) {
      encryptedCount += 1
      if (legacy.id && !isEncryptedMetadataValue(legacy.id)) encryptedNameIds.push(legacy.id)
      continue
    }
    lists.push(legacy)
  }
  if (encryptedCount > 0) {
    emitDiagnosticLog({
      level: 'warning',
      logger: 'aurora-mcp.e2ee',
      event: 'encrypted_values_skipped',
      message: 'Skipped end-to-end encrypted task list metadata.',
      details: { area: 'task_lists', count: encryptedCount },
    })
  }
  return { lists, encryptedCount, encryptedNameIds }
}

async function readLegacyTaskLists(workspaceId: string): Promise<AuroraTaskList[]> {
  const client = getAuroraClient()
  try {
    const records = await client.collection('task_lists').listPage({
      filter: client.filter('workspace_id = {:wid}', { wid: workspaceId }),
      sort: 'position',
      page: 1,
      perPage: 50,
    })
    return records.items.map((r) => ({
      id: r['id'] as string,
      name: (r['name'] as string | null) ?? '',
      default_status: (r['default_status'] as string | null) ?? null,
    }))
  } catch (error) {
    // The legacy table is retired: once AuroraCloud drops it, only objects remain.
    if (error instanceof AuroraApiError && (error.status === 404 || error.status === 410)) {
      emitDiagnosticLog({
        level: 'warning',
        logger: 'aurora-mcp.fallback',
        event: 'legacy_task_lists_unavailable',
        message: 'Legacy task_lists collection is unavailable; using task_list objects only.',
        details: { area: 'task_lists', status: error.status },
      })
      return []
    }
    throw error
  }
}

export async function listTaskLists(workspaceId: string): Promise<AuroraTaskList[]> {
  return (await readTaskLists(workspaceId)).lists
}

/**
 * The workspace's task statuses from the synced config on its hidden
 * `workspace_config` object, falling back to Aurora's built-ins when there is
 * none, when it is end-to-end encrypted, or when a newer format wrote it.
 */
export async function readWorkspaceTaskStatuses(workspaceId: string): Promise<WorkspaceTaskStatuses> {
  const client = getAuroraClient()
  const records = await client.collection('object_properties').listPage({
    filter: client.filter('object_id = {:oid} && key = {:key} && workspace_id = {:wid}', {
      oid: workspaceConfigObjectId(workspaceId),
      key: TASK_STATUS_CONFIG_PROPERTY_KEY,
      wid: workspaceId,
    }),
    page: 1,
    perPage: 1,
  })
  const record = records.items[0]
  if (record && record['workspace_id'] !== undefined && record['workspace_id'] !== workspaceId) {
    throw new Error('Task status lookup returned a foreign workspace record')
  }
  const resolved = resolveWorkspaceTaskStatuses(typeof record?.['value_text'] === 'string' ? record['value_text'] : null)
  if (resolved.source === 'encrypted') {
    emitDiagnosticLog({
      level: 'warning',
      logger: 'aurora-mcp.e2ee',
      event: 'encrypted_values_skipped',
      message: 'Task status config is end-to-end encrypted; falling back to built-in statuses.',
      details: { area: 'task_statuses', source: resolved.source },
    })
  } else if (resolved.source !== 'workspace') {
    emitDiagnosticLog({
      level: 'warning',
      logger: 'aurora-mcp.fallback',
      event: 'task_statuses_fallback',
      message: 'Falling back to built-in task statuses.',
      details: { area: 'task_statuses', source: resolved.source },
    })
  }
  return resolved
}

export async function listTaskStatuses(workspaceId: string): Promise<string[]> {
  return (await readWorkspaceTaskStatuses(workspaceId)).statuses.map((status) => status.id)
}

// ── Task properties ──────────────────────────────────────────────────────────

export type AuroraTaskProps = {
  status: string | null
  priority: string | null
  due_date: string | null
  assignees: string[]
  labels: string[]
  description: string | null
  task_list_id: string | null
}

export async function getTaskProps(objectId: string, workspaceId: string): Promise<AuroraTaskProps> {
  const props = await listProperties([objectId], workspaceId)
  return propsToTaskProps(props, objectId)
}

export function propsToTaskProps(props: AuroraPropertyRecord[], objectId: string): AuroraTaskProps {
  const get = (key: string) => props.find((p) => p.object_id === objectId && p.key === key)

  return {
    status: get(KEYS.status)?.value_text ?? null,
    priority: get(KEYS.priority)?.value_text ?? null,
    due_date: get(KEYS.dueDate)?.value_date ?? get(KEYS.dueDate)?.value_text ?? null,
    assignees: taskAssignees(get(KEYS.assignee)?.value_text, get('assignees')?.value_text),
    labels: parseTaskListProperty(get(KEYS.tags)?.value_text, get(KEYS.labels)?.value_text),
    description: get(KEYS.description)?.value_text ?? null,
    task_list_id: get(KEYS.taskListId)?.value_text ?? get(KEYS.taskListId)?.value_ref ?? null,
  }
}

/** Values from comma-separated text (Aurora's format) or a JSON array (older MCP writes), deduplicated. */
export function parseTaskListProperty(...values: Array<string | null | undefined>): string[] {
  const items: string[] = []
  for (const raw of values) {
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        items.push(...parsed.map((entry) => String(entry).trim()).filter(Boolean))
        continue
      }
    } catch {
      // Fall through to comma-separated legacy/current property storage.
    }
    items.push(...raw.split(',').map((entry) => entry.trim()).filter(Boolean))
  }
  return [...new Set(items)]
}

/**
 * Assignee user ids. Aurora keeps them comma-separated in `assignee`, and that
 * value wins: older MCP versions wrote a JSON array under `assignees`, which is
 * only shown when `assignee` is empty, so a reassignment made in the app is
 * never hidden by a stale MCP value. It is never copied into `assignee` on its
 * own: an empty `assignee` may be the app clearing everyone (Aurora deletes the
 * row, leaving no trace), so only an explicit assignee change replaces it.
 */
export function taskAssignees(assignee: string | null | undefined, legacyAssignees: string | null | undefined): string[] {
  const current = parseTaskListProperty(assignee)
  return current.length ? current : parseTaskListProperty(legacyAssignees)
}

/**
 * Why `patch` cannot be written over these property rows, or null. The MCP can
 * neither decrypt nor re-encrypt end-to-end encrypted values, so writing over
 * them would destroy them (and store the new value in plain text).
 */
export function taskPatchRefusal(patch: Partial<AuroraTaskProps>, records: readonly AuroraPropertyRecord[]): string | null {
  const encrypted = (...keys: string[]) => keys.some((key) => isEncryptedMetadataValue(records.find((record) => record.key === key)?.value_text))
  if (patch.assignees !== undefined && encrypted(KEYS.assignee, 'assignees')) {
    return "This task's assignees are end-to-end encrypted, so the MCP server cannot change them. Change them in Aurora."
  }
  if (patch.labels !== undefined && encrypted(KEYS.tags, KEYS.labels)) {
    return "This task's labels are end-to-end encrypted, so the MCP server cannot change them. Change them in Aurora."
  }
  return null
}

export async function updateTaskProps(
  objectId: string,
  workspaceId: string,
  patch: Partial<AuroraTaskProps>,
  options: {
    existingObject?: AuroraObjectRecord
    /**
     * #51: the property rows the caller checked its revision against. Each
     * write then goes only over the row it saw (or none, when it saw none), and
     * AuroraCloud refuses it if that row changed since.
     */
    guardedProperties?: readonly AuroraPropertyRecord[]
    /**
     * Called once a row's write landed, so a conflict can say what was saved:
     * `complete` is false while another row of the same field (the legacy
     * `labels` or `assignees` row) is still to be written.
     */
    onSaved?: (key: string, complete: boolean) => void
  } = {},
): Promise<void> {
  const obj = options.existingObject ?? await getObject(objectId, workspaceId)
  if (!obj) throw new ToolNotFoundError(`Object ${objectId} not found in this workspace`)
  if (obj.type !== 'task') throw new ToolInputError(`${objectId} is not a task`)

  const client = getAuroraClient()

  // Collect the (key, valueType, value) triples to write.
  // undefined => skip, null/'' => clear (set value field to null), otherwise => set
  type Triple = { key: string; valueType: string; value: string | number | boolean | null }
  const triples: Triple[] = []
  if (patch.priority !== undefined) triples.push({ key: KEYS.priority, valueType: 'text', value: patch.priority })
  if (patch.due_date !== undefined) triples.push({ key: KEYS.dueDate, valueType: 'date', value: patch.due_date })
  if (patch.description !== undefined) triples.push({ key: KEYS.description, valueType: 'text', value: patch.description })
  // Aurora stores the list id as text (auroradocs tasks.ts); a ref would not be read back by the app.
  if (patch.task_list_id !== undefined) triples.push({ key: KEYS.taskListId, valueType: 'text', value: patch.task_list_id })

  if (!triples.length && patch.assignees === undefined && patch.labels === undefined && patch.status === undefined) return

  // Batch: fetch all existing properties for this object in one request, then
  // partition by key. This avoids one list request per field (N+1 within a
  // single update_task call).
  const existing = (await listProperties([objectId], workspaceId, { maxPages: 100 }))
    .filter((record) => record.object_id === objectId)
  const existingByKey = new Map<string, string>()
  const recordByKey = new Map<string, AuroraPropertyRecord>()
  for (const record of existing) {
    const key = record.key
    if (key && !existingByKey.has(key)) {
      existingByKey.set(key, record.id)
      recordByKey.set(key, record)
    }
  }

  // Assignees and labels in Aurora's format (auroradocs tasks.ts
  // `writeTaskMetadata`): user ids comma-separated in `assignee`, labels
  // comma-separated in `tags`, and the legacy `labels` key emptied. JSON
  // `labels` from an older MCP are moved into `tags` on the next write to the
  // task, so the app reads them properly. Older MCP `assignees` are replaced
  // when assignees are next set (see `taskAssignees` for why not sooner).
  // The MCP can neither decrypt nor re-encrypt end-to-end encrypted values, so
  // writing over them would destroy them (and store the new value in plain text).
  // Refuse before anything is written.
  const refusal = taskPatchRefusal(patch, existing)
  if (refusal) {
    // #51: a field that was writable in the rows the caller checked, but is
    // encrypted now, changed on AuroraCloud since: a conflict, so the caller
    // hears which earlier writes (the title) already landed.
    const checked = options.guardedProperties?.filter((record) => record.object_id === objectId)
    if (checked && !taskPatchRefusal(patch, checked)) throw new ToolConflictError(CHANGED_ON_AURORACLOUD)
    throw new ToolInputError(refusal)
  }
  if (patch.assignees !== undefined) {
    const assignees = normalizeTaskList(patch.assignees)
    triples.push({ key: KEYS.assignee, valueType: 'text', value: assignees.length ? assignees.join(',') : null })
    if (recordByKey.get('assignees')?.value_text) triples.push({ key: 'assignees', valueType: 'text', value: null })
  }
  const legacyLabels = recordByKey.get(KEYS.labels)?.value_text
  const currentTags = recordByKey.get(KEYS.tags)?.value_text
  // Older MCP JSON labels are merged into `tags`, as both the app and the MCP
  // read the two keys together, unless `tags` is end-to-end encrypted (left to the app).
  const labels = patch.labels !== undefined
    ? normalizeTaskList(patch.labels)
    : legacyLabels?.trim().startsWith('[') && !isEncryptedMetadataValue(currentTags)
      ? parseTaskListProperty(currentTags, legacyLabels)
      : null
  if (labels) {
    triples.push({ key: KEYS.tags, valueType: 'text', value: labels.length ? labels.join(',') : null })
    if (legacyLabels) triples.push({ key: KEYS.labels, valueType: 'text', value: null })
  }
  // The status goes last: a conflict on any other field then stops the edit
  // before the task is marked done, so a recurring task is never left done
  // without its next occurrence.
  if (patch.status !== undefined) triples.push({ key: KEYS.status, valueType: 'text', value: patch.status })

  const guarded = options.guardedProperties
  const seenRowByKey = new Map<string, AuroraPropertyRecord>()
  for (const record of guarded ?? []) {
    if (record.object_id === objectId && record.key && !seenRowByKey.has(record.key)) seenRowByKey.set(record.key, record)
  }

  // The rows of one field: a new value and the legacy row it empties.
  const fieldOf = (key: string) => key === 'assignees' ? 'assignee' : key === 'labels' ? 'tags' : key
  for (const [index, { key, valueType, value }] of triples.entries()) {
    const complete = !triples.slice(index + 1).some((later) => fieldOf(later.key) === fieldOf(key))
    const isClearing = value === null || value === ''
    const valueField =
      valueType === 'number' ? 'value_num' :
      valueType === 'date' ? 'value_date' :
      valueType === 'boolean' ? 'value_bool' :
      valueType === 'ref' ? 'value_ref' :
      'value_text'
    const existingId = existingByKey.get(key)
    if (guarded) {
      // #51: only over the row the caller checked, or none if it saw none.
      const seen = seenRowByKey.get(key)
      if ((existingId ?? null) !== (seen?.id ?? null)) throw new ToolConflictError(CHANGED_ON_AURORACLOUD)
      const values = { value_type: valueType, value_text: null, value_num: null, value_date: null, value_bool: null, value_ref: null, ...(isClearing ? {} : { [valueField]: value }) }
      if (existingId && seen) {
        await guardedWrite(() => client.collection('object_properties').update(existingId, { ...values, _expected_record: { updated_at: seen.updated_at } }))
      } else if (!isClearing) {
        await guardedWrite(() => client.collection('object_properties').create({ object_id: objectId, key, value_type: valueType, [valueField]: value, _expected_record: null }))
      } else {
        // Nothing stored and nothing to store: no write landed, so nothing is reported as saved.
        continue
      }
      options.onSaved?.(fieldOf(key), complete)
      continue
    }
    if (existingId) {
      if (isClearing) {
        await client.collection('object_properties').update(existingId, {
          value_type: valueType,
          value_text: null,
          value_num: null,
          value_date: null,
          value_bool: null,
          value_ref: null,
        })
      } else {
        // Every value column is reset, so a value stored under another type
        // (an older MCP wrote task_list_id as a ref) cannot shadow the new one.
        await client.collection('object_properties').update(existingId, {
          value_type: valueType,
          value_text: null,
          value_num: null,
          value_date: null,
          value_bool: null,
          value_ref: null,
          [valueField]: value,
        })
      }
    } else if (!isClearing) {
      await client.collection('object_properties').create({ object_id: objectId, key, value_type: valueType, [valueField]: value })
    }
    // If clearing and no existing record, there is nothing to clear.
  }
}

/** Trimmed, deduplicated entries; a comma inside one splits it, as Aurora reads the stored text. */
function normalizeTaskList(values: readonly string[]): string[] {
  return [...new Set(values.flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean))]
}

// ── Planning helpers ─────────────────────────────────────────────────────────

export type AuroraPlanningTask = AuroraTaskProps & {
  id: string
  title: string | null
  updated_at: string | null
  /** The task's recurrence rule (RRULE text), or null when it does not repeat (#50). */
  recurrence?: string | null
  /** The raw `recurrence_next` marker a completion leaves on the task, or null (#50). */
  recurrence_next?: string | null
}

/** Maximum number of tasks listPlanningTasks will fetch + hydrate. */
export const PLANNING_TASKS_MAX = 500

export async function listPlanningTasks(workspaceId: string): Promise<AuroraPlanningTask[]> {
  // Cap at PLANNING_TASKS_MAX to avoid pulling an unbounded task list + the
  // associated property hydration cost. list_week_plan's description documents
  // this ceiling.
  const tasks: AuroraObjectRecord[] = []
  for (let page = 1; tasks.length < PLANNING_TASKS_MAX; page += 1) {
    const result = await listObjectsPage(workspaceId, 'task', page, 50, { excludeTemplates: true })
    tasks.push(...result.items)
    if (!result.totalPages || page >= result.totalPages || result.items.length === 0) break
  }
  const capped = tasks.slice(0, PLANNING_TASKS_MAX)
  if (!capped.length) return []
  // Batch: fetch all task properties in one batched request instead of N+1.
  const taskIds = capped.map((task) => task.id)
  const allProps = await listProperties(taskIds, workspaceId, { maxPages: 100 })
  const propsByObject = new Map<string, AuroraPropertyRecord[]>()
  for (const prop of allProps) {
    const list = propsByObject.get(prop.object_id) ?? []
    list.push(prop)
    propsByObject.set(prop.object_id, list)
  }
  return capped.map((task) => {
    const props = propsByObject.get(task.id) ?? []
    return {
      id: task.id,
      title: task.title,
      updated_at: task.updated_at,
      ...propsToTaskProps(props, task.id),
      recurrence: props.find((prop) => prop.key === KEYS.recurrence)?.value_text || null,
      recurrence_next: props.find((prop) => prop.key === KEYS.recurrenceNext)?.value_text || null,
    }
  })
}

export async function readCanvasContent(
  workspaceId: string,
  objectId: string,
): Promise<{ object: AuroraObjectRecord; contentJson: Record<string, unknown> | null } | null> {
  const object = await getObject(objectId, workspaceId)
  if (!object) return null
  if (object.type !== 'canvas') throw new ToolInputError(`${objectId} is not a canvas`)
  const contentJson = await getContentJson(objectId, workspaceId)
  return { object, contentJson }
}

export async function createPlanningTimeBlock(
  workspaceId: string,
  input: { title: string; dueDate: string; labels: string[]; description: string },
): Promise<AuroraObjectRecord> {
  const object = await createObject(workspaceId, 'task', input.title)
  await updateTaskProps(object.id, workspaceId, {
    due_date: input.dueDate,
    labels: input.labels,
    description: input.description,
  })
  return object
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function mapObject(r: Record<string, unknown>): AuroraObjectRecord {
  return {
    id: r['id'] as string,
    workspace_id: r['workspace_id'] as string,
    type: r['type'] as string,
    title: (r['title'] as string | null) ?? null,
    icon: typeof r['icon'] === 'string' && r['icon'] ? r['icon'] : null,
    parent_id: typeof r['parent_id'] === 'string' && r['parent_id'] ? r['parent_id'] : null,
    is_deleted: Boolean(r['is_deleted']),
    is_template: Boolean(r['is_template']),
    created_at: r['created_at'] as string,
    updated_at: r['updated_at'] as string,
  }
}

function extractTextFromDoc(doc: Record<string, unknown>, preview = true): string {
  if (doc['type'] === 'artifact') {
    const tier = typeof doc['tier'] === 'string' ? doc['tier'] : 'static-design'
    const kind = typeof doc['kind'] === 'string' ? doc['kind'] : 'artifact'
    const themeMode = typeof doc['themeMode'] === 'string' ? doc['themeMode'] : 'aurora'
    const frames = Array.isArray(doc['frames']) ? doc['frames'].filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === 'object') : []
    const lines = [
      `Artifact (tier: ${tier}, kind: ${kind}, themeMode: ${themeMode})`,
      `Frames (${frames.length}): ${frames.map((frame, index) => `${String(frame['id'] ?? `frame-${index + 1}`)} (${String(frame['title'] ?? `Frame ${index + 1}`)})`).join(', ')}`,
    ]
    if (typeof doc['css'] === 'string' && doc['css'].trim()) {
      lines.push('', '```css', preview ? doc['css'].slice(0, 800) : doc['css'], '```')
    }
    for (const frame of preview ? frames.slice(0, 2) : frames) {
      const html = typeof frame['html'] === 'string' ? frame['html'] : ''
      lines.push('', `Frame ${String(frame['id'] ?? '')}:`, '```html', preview ? html.slice(0, 1200) : html, '```')
    }
    const full = lines.join('\n')
    return !preview || full.length <= 3000 ? full : `${full.slice(0, 3000)}… (truncated)`
  }
  if (doc['type'] === 'presentation') {
    const theme = typeof doc['theme'] === 'string' ? doc['theme'] : 'aurora'
    const slides = Array.isArray(doc['slides']) ? doc['slides'].filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object') : []
    const lines = [
      `Presentation (theme: ${theme}, slides: ${slides.length})`,
      ...slides.map((slide, index) => {
        const id = typeof slide['id'] === 'string' ? slide['id'] : `slide-${index + 1}`
        const layout = typeof slide['layout'] === 'string' ? slide['layout'] : 'title-body'
        const title = typeof slide['title'] === 'string' && slide['title'].trim() ? `: ${slide['title'].trim()}` : ''
        return `- Slide ${index + 1} [${id}] (${layout})${title}`
      }),
    ]
    const full = lines.join('\n')
    return !preview || full.length <= 3000 ? full : `${full.slice(0, 3000)}… (truncated)`
  }
  const parts: string[] = []
  const stack: unknown[] = [doc]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push(current[i])
      }
      continue
    }
    const node = current as Record<string, unknown>
    if (typeof node['text'] === 'string') parts.push(node['text'])
    const content = node['content']
    if (Array.isArray(content)) {
      for (let i = content.length - 1; i >= 0; i -= 1) {
        stack.push(content[i])
      }
    }
  }
  const full = parts.join(' ')
  if (!preview || full.length <= 3000) return full
  // Append a visible truncation marker so callers can tell the content was cut.
  return `${full.slice(0, 3000)}… (truncated)`
}

function normalizeWorkspaceKnowledgeResponse(
  payload: Partial<WorkspaceKnowledgeResponse> | null | undefined,
): WorkspaceKnowledgeResponse {
  // AuroraCloud always lists sources in `items` (src/auroraContract.ts). An
  // answer without it is a shape this server cannot read, not an empty result.
  if (!Array.isArray(payload?.items)) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge request without its items list.')
  }
  const normalized = payload.items.map((item) => normalizeWorkspaceKnowledgeSource(item))
  // A row without its object or workspace id is a shape this server cannot
  // read either. Refuse it before hidden rows are dropped, so a changed row
  // shape is never reported as an empty result.
  if (normalized.some((item) => item === null)) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge request with a source this server cannot read.')
  }
  const items = (normalized as WorkspaceKnowledgeSource[])
    // Hidden system objects are never knowledge, whichever wiki tool asked.
    .filter((item) => !isHiddenSystemObjectType(item.objectType))
  const offset = typeof payload?.offset === 'number' && Number.isInteger(payload.offset) && payload.offset >= 0
    ? payload.offset
    : undefined
  const total = typeof payload?.total === 'number' && Number.isInteger(payload.total) && payload.total >= 0
    ? payload.total
    : undefined
  const hasMore = typeof payload?.hasMore === 'boolean' ? payload.hasMore : undefined
  return {
    workspaceId: typeof payload?.workspaceId === 'string' ? payload.workspaceId : '',
    query: typeof payload?.query === 'string' ? payload.query : null,
    limit: typeof payload?.limit === 'number' && Number.isFinite(payload.limit) ? payload.limit : items.length,
    ...(offset !== undefined ? { offset } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(hasMore !== undefined ? { hasMore } : {}),
    items,
  }
}

function normalizeWorkspaceKnowledgeSource(
  value: Partial<WorkspaceKnowledgeSource> | null | undefined,
): WorkspaceKnowledgeSource | null {
  if (!value || typeof value !== 'object') return null

  const kind = normalizeWorkspaceKnowledgeKind(value.kind)
  const objectId = typeof value.objectId === 'string' ? value.objectId.trim() : ''
  const workspaceId = typeof value.workspaceId === 'string' ? value.workspaceId.trim() : ''
  const title = typeof value.title === 'string' ? value.title : null
  const objectType = typeof value.objectType === 'string' ? value.objectType : 'page'
  const icon = typeof value.icon === 'string' ? value.icon : null
  const breadcrumb = Array.isArray(value.breadcrumb)
    ? value.breadcrumb.filter((entry): entry is string => typeof entry === 'string')
    : []
  const deepLink = typeof value.deepLink === 'string' ? value.deepLink : objectId ? `/object/${objectId}` : ''
  const snippet = typeof value.snippet === 'string' ? value.snippet : null
  const plainText = typeof value.plainText === 'string' ? value.plainText : null
  const blockId = typeof value.blockId === 'string' ? value.blockId : null
  const updatedAt = typeof value.updatedAt === 'string' && value.updatedAt ? value.updatedAt : null
  const score = typeof value.score === 'number' && Number.isFinite(value.score) ? value.score : null
  const matchedFields = Array.isArray(value.matchedFields)
    ? value.matchedFields.filter((field): field is 'title' | 'content' | 'properties' | 'relationships' =>
      field === 'title' || field === 'content' || field === 'properties' || field === 'relationships')
    : []
  const availability = normalizeWorkspaceKnowledgeAvailability(value.availability)
  const relationships = Array.isArray(value.relationships)
    ? value.relationships
        .map((relationship) => normalizeWorkspaceKnowledgeRelationship(relationship))
        .filter((relationship): relationship is WorkspaceKnowledgeRelationship => relationship !== null)
    : []
  const sourceId = typeof value.sourceId === 'string' && value.sourceId.trim().length
    ? value.sourceId.trim()
    : buildWorkspaceKnowledgeSourceId(kind, objectId)

  if (!workspaceId || !objectId || !deepLink) return null

  return {
    sourceId,
    workspaceId,
    objectId,
    kind,
    title,
    objectType,
    icon,
    breadcrumb,
    deepLink,
    snippet,
    plainText,
    blockId,
    updatedAt,
    score,
    matchedFields,
    availability,
    relationships,
  }
}

function normalizeWorkspaceKnowledgeKind(value: unknown): WorkspaceKnowledgeSourceKind {
  return value === 'content_chunk'
    || value === 'property'
    || value === 'comment'
    || value === 'attachment_metadata'
    || value === 'relationship'
      ? value
      : 'object'
}

function normalizeWorkspaceKnowledgeAvailability(value: unknown): WorkspaceKnowledgeAvailability {
  return WORKSPACE_KNOWLEDGE_AVAILABILITY_STATES.includes(value as WorkspaceKnowledgeAvailability)
    ? value as WorkspaceKnowledgeAvailability
    : 'available'
}

function normalizeWorkspaceKnowledgeRelationship(
  value: Partial<WorkspaceKnowledgeRelationship> | null | undefined,
): WorkspaceKnowledgeRelationship | null {
  if (!value || typeof value !== 'object') return null
  const type = value.type
  const objectId = typeof value.objectId === 'string' ? value.objectId.trim() : ''
  if (!WORKSPACE_KNOWLEDGE_RELATIONSHIP_TYPES.includes(type as WorkspaceKnowledgeRelationshipType) || !objectId) {
    return null
  }
  return {
    type: type as WorkspaceKnowledgeRelationshipType,
    objectId,
    title: typeof value.title === 'string' ? value.title : null,
  }
}

function buildWorkspaceKnowledgeSourceId(
  kind: WorkspaceKnowledgeSourceKind,
  objectId: string,
  suffix?: string | number,
): string {
  const normalizedSuffix = suffix === undefined || suffix === null ? '' : `:${String(suffix)}`
  switch (kind) {
    case 'object':
      return `object:${objectId}`
    case 'content_chunk':
      return `chunk:${objectId}${normalizedSuffix}`
    case 'property':
      return `property:${objectId}${normalizedSuffix}`
    case 'relationship':
      return `relationship:${objectId}${normalizedSuffix}`
    case 'comment':
      return `comment:${objectId}${normalizedSuffix}`
    case 'attachment_metadata':
      return `attachment:${objectId}${normalizedSuffix}`
    default:
      return `${kind}:${objectId}${normalizedSuffix}`
  }
}

function getAuroraApiUrl(): string {
  const value = process.env['AURORA_API_URL']?.trim()
  if (!value) throw new Error('AURORA_API_URL environment variable is required for AuroraCloud MCP mode')
  return value.replace(/\/+$/, '')
}

async function ensureAuthRecord(): Promise<void> {
  const client = getAuroraClient()
  if (client.authStore.record?.['id']) return
  if (!client.authStore.token) throw new Error('Authenticated token missing.')
  const response = await client.request<{ user: Record<string, unknown> }>(auroraRoute('authMe'), { method: 'GET' })
  client.authStore.save(client.authStore.token, response.user)
}

function createAuroraCloudClient(baseUrl: string, clientOptions: AuroraCloudClientOptions = {}): BackendClient {
  const authStore: BackendAuthStore = {
    token: '',
    record: null,
    save(token: string, record: AuthRecord) {
      this.token = token
      this.record = record
    },
  }
  const fetchFn = clientOptions.fetchImpl ?? fetch

  const filter = (template: string, params: Record<string, unknown>): string =>
    template.replace(/\{:(\w+)\}/g, (_match, key: string) => {
      const value = params[key]
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      // Escape backslashes first, then double quotes, to prevent filter injection.
      return `"${String(value ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    })

  const request = async <T = unknown>(
    path: string,
    options: { method?: string; body?: unknown; rawBody?: BodyInit; headers?: HeadersInit; retry?: boolean; auth?: boolean } = {},
  ): Promise<T> => {
    const headers = new Headers(options.headers)
    if (authStore.token && options.auth !== false) headers.set('authorization', `Bearer ${authStore.token}`)
    if (options.body !== undefined && options.rawBody !== undefined) throw new Error('Request cannot contain JSON and raw bodies together')
    if (options.body !== undefined) headers.set('content-type', 'application/json')

    const method = (options.method ?? 'GET').trim().toUpperCase()
    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    const safePath = sanitizeRequestPath(normalizedPath)
    const requestBody = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body))
    const timeoutMs = clientOptions.timeoutMs ?? readRequestTimeoutMs()
    const maxRetries = readMaxRetries()
    const safeToRetry = isSafeToRetryRequest({ method, headers, rawBody: options.rawBody, retry: options.retry })

    return executeWithRetry<T>(
      async ({ attemptTimeoutMs }) => {
        let response: Response
        try {
          response = await fetchFn(`${baseUrl}${normalizedPath}`, {
            method,
            headers,
            body: requestBody,
            signal: attemptTimeoutMs > 0 ? AbortSignal.timeout(attemptTimeoutMs) : undefined,
            ...(clientOptions.rejectRedirects ? { redirect: 'manual' as const } : {}),
          })
        } catch (error) {
          if (error instanceof Error && error.name === 'TimeoutError') {
            return {
              ok: false,
              status: 'timeout',
              retryAfterMs: null,
              error: new AuroraApiError(0, 'timeout', `Request timed out after ${attemptTimeoutMs}ms`),
            }
          }
          return {
            ok: false,
            status: 'network_error',
            retryAfterMs: null,
            error: new AuroraApiError(
              0,
              'network_error',
              error instanceof Error ? error.message : 'Network request failed',
            ),
          }
        }

        if (
          clientOptions.rejectRedirects
          && (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))
        ) {
          return {
            ok: false,
            status: response.status || 302,
            retryAfterMs: null,
            error: new AuroraApiError(0, 'network_error', 'AuroraCloud API redirected unexpectedly'),
          }
        }

        if (!response.ok) {
          let message = `${response.status} ${response.statusText}`
          let code: string | null = null
          try {
            const json = await response.json() as { code?: unknown; error?: unknown; message?: unknown }
            if (typeof json.code === 'string') code = json.code
            if (typeof json.error === 'string') message = json.error
            else if (typeof json.message === 'string') message = json.message
          } catch {
            // ignore parse failure
          }
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
          const retryAfterSeconds = retryAfterMs === null ? null : Math.ceil(retryAfterMs / 1000)
          return {
            ok: false,
            status: response.status,
            retryAfterMs,
            error: new AuroraApiError(response.status, code, message, retryAfterSeconds),
          }
        }

        if (response.status === 204) return { ok: true, status: 204, value: undefined as T }
        try {
          return { ok: true, status: response.status, value: await response.json() as T }
        } catch (error) {
          if (error instanceof Error && error.name === 'TimeoutError') {
            const isReadMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
            return {
              ok: false,
              status: isReadMethod ? 'timeout' : response.status,
              retryAfterMs: null,
              error: new AuroraApiError(0, 'timeout', `Request timed out after ${attemptTimeoutMs}ms`),
            }
          }
          return { ok: false, status: response.status, retryAfterMs: null, error }
        }
      },
      {
        safeToRetry,
        maxRetries,
        timeoutMs,
        onRetry(info) {
          emitDiagnosticLog({
            level: 'debug',
            logger: 'aurora-mcp.http',
            event: 'request_retry',
            message: 'Retrying safe AuroraCloud request after transient failure.',
            details: {
              method,
              path: safePath,
              attempt: info.attempt,
              nextAttempt: info.nextAttempt,
              maxAttempts: info.maxAttempts,
              status: info.status,
              delayMs: info.delayMs,
              source: info.source,
            },
          })
        },
        onComplete(info) {
          recordHttpRequestDiagnostic({
            method,
            path: safePath,
            status: info.status,
            durationMs: info.durationMs,
            retries: info.retries,
          })
          if (!info.ok && info.retries > 0 && info.exhaustedReason) {
            emitDiagnosticLog({
              level: 'warning',
              logger: 'aurora-mcp.http',
              event: 'request_retry_exhausted',
              message: 'AuroraCloud request failed after exhausting safe retries.',
              details: {
                method,
                path: safePath,
                attempts: info.attempts,
                retries: info.retries,
                status: info.status,
                reason: info.exhaustedReason,
              },
            })
          }
        },
      },
    )
  }

  const collection = (name: string): BackendCollection => ({
    async listPage(options: { filter?: string; sort?: string; expand?: string; page: number; perPage: number }) {
      return request<CollectionPage<Record<string, unknown>>>(
        `/api/collections/${name}/records?${toQueryString(options.page, options.perPage, options)}`,
        { method: 'GET' },
      )
    },
    async get(id: string) {
      return request<Record<string, unknown>>(`/api/collections/${name}/records/${encodeURIComponent(id)}`, { method: 'GET' })
    },
    async create(data: Record<string, unknown>) {
      return request<Record<string, unknown>>(`/api/collections/${name}/records`, { method: 'POST', body: data })
    },
    async update(id: string, data: Record<string, unknown>) {
      return request<Record<string, unknown>>(`/api/collections/${name}/records/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: data,
      })
    },
    ...(clientOptions.disablePasswordAuth
      ? {}
      : {
          async authWithPassword(email: string, password: string) {
            const result = await request<{ user: Record<string, unknown>; accessToken: string }>(
              auroraRoute('authLogin'),
              { method: 'POST', body: { email, password } },
            )
            authStore.save(result.accessToken, result.user)
            return { record: result.user, token: result.accessToken }
          },
        }),
  })

  return { authStore, filter, collection, request }
}

function toQueryString(
  page: number,
  perPage: number,
  options: { filter?: string; sort?: string; expand?: string },
): string {
  const params = new URLSearchParams({
    page: String(page),
    perPage: String(perPage),
  })
  if (options.filter) params.set('filter', options.filter)
  if (options.sort) params.set('sort', options.sort)
  if (options.expand) params.set('expand', options.expand)
  return params.toString()
}
