/**
 * wikiHealth.ts — Workspace knowledge index health, recovery advice, and reindex
 * response normalization (#54).
 *
 * Matches auroradocs `apps/api/src/lib/knowledgeHealth.ts` and
 * `apps/api/src/routes/knowledge.ts` (`GET /health`, `POST /reindex`).
 */
import {
  KNOWLEDGE_HEALTH_RECOVERY_ACTIONS,
  KNOWLEDGE_HEALTH_STATUSES,
  type WorkspaceKnowledgeHealthStatus,
  type WorkspaceKnowledgeRecoveryAction,
} from './auroraContract.js'
import { AuroraApiError } from './errors.js'

export type { WorkspaceKnowledgeHealthStatus, WorkspaceKnowledgeRecoveryAction }

export type WorkspaceKnowledgeLocalEmbeddingStatus = 'not_configured' | 'ready' | 'unavailable'

export type WorkspaceKnowledgeHealth = {
  status: WorkspaceKnowledgeHealthStatus
  indexedObjectCount: number
  eligibleObjectCount: number
  staleObjectCount: number
  lastIndexedAt: string | null
  semanticIndexingEnabled: boolean
  localEmbeddingStatus: WorkspaceKnowledgeLocalEmbeddingStatus
  recoveryActions: WorkspaceKnowledgeRecoveryAction[]
}

export type WorkspaceKnowledgeReindexResult = {
  repair: {
    reindexedObjectCount: number
    failedObjectCount: number
  }
  health: WorkspaceKnowledgeHealth
}

export type KnowledgeHealthAdvice = {
  action: WorkspaceKnowledgeRecoveryAction
  message: string
}

const LOCAL_EMBEDDING_STATUSES = new Set<WorkspaceKnowledgeLocalEmbeddingStatus>([
  'not_configured',
  'ready',
  'unavailable',
])

const DEGRADED_STATUSES = new Set<WorkspaceKnowledgeHealthStatus>([
  'indexing',
  'stale',
  'disabled',
  'encrypted_locked',
  'provider_missing',
  'offline_unavailable',
])

function readNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value)
  return null
}

export function normalizeWorkspaceKnowledgeHealth(payload: unknown): WorkspaceKnowledgeHealth {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge health request with an unexpected shape.')
  }
  const raw = payload as Record<string, unknown>
  const status = raw['status']
  if (typeof status !== 'string' || !(KNOWLEDGE_HEALTH_STATUSES as readonly string[]).includes(status)) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge health request with an unknown status.')
  }
  const indexedObjectCount = readNonNegativeInt(raw['indexedObjectCount'])
  const eligibleObjectCount = readNonNegativeInt(raw['eligibleObjectCount'])
  const staleObjectCount = readNonNegativeInt(raw['staleObjectCount'])
  if (indexedObjectCount === null || eligibleObjectCount === null || staleObjectCount === null) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge health request with invalid object counts.')
  }
  if (typeof raw['semanticIndexingEnabled'] !== 'boolean') {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge health request without semanticIndexingEnabled.')
  }
  const lastIndexedAtRaw = raw['lastIndexedAt']
  if (lastIndexedAtRaw !== null && lastIndexedAtRaw !== undefined && typeof lastIndexedAtRaw !== 'string') {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge health request with an invalid lastIndexedAt.')
  }
  const embeddingStatusRaw = raw['localEmbeddingStatus']
  const localEmbeddingStatus: WorkspaceKnowledgeLocalEmbeddingStatus =
    typeof embeddingStatusRaw === 'string' && LOCAL_EMBEDDING_STATUSES.has(embeddingStatusRaw as WorkspaceKnowledgeLocalEmbeddingStatus)
      ? (embeddingStatusRaw as WorkspaceKnowledgeLocalEmbeddingStatus)
      : 'not_configured'

  if (!Array.isArray(raw['recoveryActions'])) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge health request without recoveryActions.')
  }
  const recoveryActions: WorkspaceKnowledgeRecoveryAction[] = []
  for (const item of raw['recoveryActions']) {
    if (typeof item === 'string' && (KNOWLEDGE_HEALTH_RECOVERY_ACTIONS as readonly string[]).includes(item)) {
      const action = item as WorkspaceKnowledgeRecoveryAction
      if (!recoveryActions.includes(action)) recoveryActions.push(action)
    }
  }
  if (recoveryActions.length === 0) recoveryActions.push('none')

  return {
    status: status as WorkspaceKnowledgeHealthStatus,
    indexedObjectCount,
    eligibleObjectCount,
    staleObjectCount,
    lastIndexedAt: typeof lastIndexedAtRaw === 'string' && lastIndexedAtRaw ? lastIndexedAtRaw : null,
    semanticIndexingEnabled: raw['semanticIndexingEnabled'],
    localEmbeddingStatus,
    recoveryActions,
  }
}

export function normalizeWorkspaceKnowledgeReindex(payload: unknown): WorkspaceKnowledgeReindexResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge reindex request with an unexpected shape.')
  }
  const raw = payload as Record<string, unknown>
  const repairRaw = raw['repair']
  if (!repairRaw || typeof repairRaw !== 'object' || Array.isArray(repairRaw)) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge reindex request without repair counts.')
  }
  const repair = repairRaw as Record<string, unknown>
  const reindexedObjectCount = readNonNegativeInt(repair['reindexedObjectCount'])
  const failedObjectCount = readNonNegativeInt(repair['failedObjectCount'])
  if (reindexedObjectCount === null || failedObjectCount === null) {
    throw new AuroraApiError(502, 'server_error', 'AuroraCloud answered a knowledge reindex request with invalid repair counts.')
  }
  return {
    repair: { reindexedObjectCount, failedObjectCount },
    health: normalizeWorkspaceKnowledgeHealth(raw['health']),
  }
}

export function isKnowledgeHealthDegraded(status: WorkspaceKnowledgeHealthStatus): boolean {
  return DEGRADED_STATUSES.has(status)
}

export function adviceForRecoveryAction(
  action: WorkspaceKnowledgeRecoveryAction,
  health?: WorkspaceKnowledgeHealth,
): string {
  switch (action) {
    case 'none':
      if (health?.status === 'offline_unavailable') {
        return 'AuroraCloud knowledge health is temporarily unavailable; retry shortly.'
      }
      if (health?.status === 'unsupported') {
        return 'This workspace does not support server-side knowledge indexing.'
      }
      return 'No action needed; the workspace knowledge index is up to date.'
    case 'reindex':
      return 'Run wiki_reindex (requires write:objects and a non-viewer role) to index stale or unindexed objects. It repairs up to 25 objects per call and is safe to repeat until status is current.'
    case 'open_settings':
      if (health?.status === 'provider_missing') {
        return 'The configured embedding provider is unavailable. Ask a workspace owner or server operator to check embedding provider settings in Aurora.'
      }
      return 'Semantic knowledge indexing is turned off for this workspace. Ask a workspace owner to enable it in Aurora workspace settings.'
    case 'unlock_workspace':
      return 'This workspace has end-to-end encryption enabled, so AuroraCloud keeps plaintext out of the server search index. Unlock and search it inside the Aurora app instead.'
  }
}

export function buildKnowledgeHealthAdvice(health: WorkspaceKnowledgeHealth): KnowledgeHealthAdvice[] {
  const actions: WorkspaceKnowledgeRecoveryAction[] = health.recoveryActions.length > 0
    ? health.recoveryActions
    : ['none']
  return actions.map((action) => ({
    action,
    message: adviceForRecoveryAction(action, health),
  }))
}

export function summarizeKnowledgeHealth(health: WorkspaceKnowledgeHealth): string {
  switch (health.status) {
    case 'current':
      return `Knowledge index is current (${health.indexedObjectCount}/${health.eligibleObjectCount} eligible objects indexed).`
    case 'indexing':
      return `Knowledge index is catching up (${health.indexedObjectCount}/${health.eligibleObjectCount} eligible objects indexed).`
    case 'stale':
      return `Knowledge index is stale (${health.staleObjectCount} stale of ${health.eligibleObjectCount} eligible objects; ${health.indexedObjectCount} indexed).`
    case 'disabled':
      return 'Knowledge indexing is disabled in workspace settings.'
    case 'encrypted_locked':
      return 'Knowledge index is locked because this workspace uses end-to-end encryption.'
    case 'provider_missing':
      return 'Knowledge index embedding provider is configured but currently unavailable.'
    case 'offline_unavailable':
      return 'Knowledge index is currently unavailable.'
    case 'unsupported':
      return 'Knowledge indexing is unsupported for this workspace.'
  }
}

/**
 * Short advisory note for `wiki_search` / `wiki_recent` when results are empty
 * or sparse and the knowledge health endpoint reports a stale or unavailable
 * index. Returns null when the index is healthy or unsupported.
 */
export function buildStaleKnowledgeNote(health: WorkspaceKnowledgeHealth): string | null {
  if (!isKnowledgeHealthDegraded(health.status)) return null
  switch (health.status) {
    case 'stale':
      return `Knowledge index is stale (${health.staleObjectCount} stale object(s)); call wiki_health for details or wiki_reindex to refresh it.`
    case 'indexing':
      return `Knowledge index is still indexing (${health.indexedObjectCount}/${health.eligibleObjectCount} objects indexed); call wiki_health for details or wiki_reindex to catch up.`
    case 'disabled':
      return 'Knowledge indexing is disabled for this workspace; call wiki_health for details.'
    case 'encrypted_locked':
      return 'This workspace is end-to-end encrypted, so server-side knowledge search is locked; call wiki_health for details.'
    case 'provider_missing':
      return 'The knowledge embedding provider is unavailable; call wiki_health for details.'
    case 'offline_unavailable':
      return 'The workspace knowledge index is temporarily unavailable; call wiki_health for details.'
    default:
      return null
  }
}

export function formatKnowledgeHealthText(
  health: WorkspaceKnowledgeHealth,
  advice: readonly KnowledgeHealthAdvice[],
  summary: string,
): string {
  const lines = [
    summary,
    `- Status: ${health.status}`,
    `- Indexed: ${health.indexedObjectCount} / ${health.eligibleObjectCount} eligible (stale: ${health.staleObjectCount})`,
    `- Last indexed: ${health.lastIndexedAt ?? 'never'}`,
    `- Semantic indexing enabled: ${health.semanticIndexingEnabled ? 'yes' : 'no'} (local embeddings: ${health.localEmbeddingStatus})`,
  ]
  for (const item of advice) {
    lines.push(`- Recovery (${item.action}): ${item.message}`)
  }
  return lines.join('\n')
}

export function formatKnowledgeReindexText(result: {
  reindexed_count: number
  failed_count: number
  health: WorkspaceKnowledgeHealth
  advice: readonly KnowledgeHealthAdvice[]
  summary: string
}): string {
  const lines = [
    `Reindexed ${result.reindexed_count} object(s) (failed: ${result.failed_count}).`,
    formatKnowledgeHealthText(result.health, result.advice, result.summary),
  ]
  return lines.join('\n')
}
