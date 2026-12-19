/**
 * Every AuroraCloud data shape this server relies on, in one place (#49).
 *
 * Each value here is a copy of a value Aurora defines in Ogard-Labs/auroradocs.
 * Nothing at run time checks that the two still agree, so each entry in
 * `AURORA_CONTRACT` names the auroradocs file that defines it and the exact
 * source text that must still be there. `scripts/auroraDrift.mjs` reads a
 * checkout of auroradocs and fails, naming the entry and the file, when any
 * of that text is gone. `src/auroraContract.test.ts` checks, offline, that
 * each entry's source text still holds the value the code uses.
 *
 * When Aurora changes one of these, change the value here, the entry's
 * `source`, and the code that reads it, together.
 */

/** Task property keys (auroradocs `packages/core/src/lib/tasks.ts`). */
export const TASK_PROPERTY_KEYS = {
  status: 'status',
  priority: 'priority',
  dueDate: 'due_date',
  assignee: 'assignee',
  labels: 'labels',
  tags: 'tags',
  description: 'description',
  taskListId: 'task_list_id',
  recurrence: 'recurrence',
  recurrenceNext: 'recurrence_next',
} as const

/** Properties of a `task_list` object that the server reads. */
export const TASK_LIST_PROPERTY_KEYS = {
  listId: 'list_id',
  defaultStatus: 'default_status',
  position: 'position',
} as const

/** The hidden object type that holds a workspace's synced settings. */
export const WORKSPACE_CONFIG_OBJECT_TYPE = 'workspace_config'

/** The hidden object type that holds one task list. */
export const TASK_LIST_OBJECT_TYPE = 'task_list'

/** Object types Aurora hides from every listing, search and export. */
export const HIDDEN_SYSTEM_OBJECT_TYPE_LIST = [WORKSPACE_CONFIG_OBJECT_TYPE, TASK_LIST_OBJECT_TYPE] as const

/** The property of the workspace config object that holds the task statuses, and its format version. */
export const TASK_STATUS_CONFIG_PROPERTY_KEY = 'task_statuses'
export const TASK_STATUS_CONFIG_VERSION = 1

/** The status tasks were completed with before statuses had groups. */
export const LEGACY_DONE_TASK_STATUS = 'Done'

/** The built-in task statuses, in board order. */
export const BUILTIN_TASK_STATUS_LIST = [
  { id: 'Backlog', group: 'todo' },
  { id: 'Todo', group: 'todo' },
  { id: 'In Progress', group: 'inProgress' },
  { id: LEGACY_DONE_TASK_STATUS, group: 'done' },
] as const

/** Prefix of an end-to-end encrypted value. */
export const E2EE_MARKER = '__e2ee__'

/** Seeds of the two ids Aurora derives instead of drawing at random. */
export const WORKSPACE_CONFIG_ID_SEED = 'aurora:workspace-config:'
export const WORKSPACE_CONFIG_ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
export const WORKSPACE_CONFIG_ID_LENGTH = 15
export const RECURRENCE_SUCCESSOR_ID_SEED = 'task-recurrence:v1'
export const RECURRENCE_SUCCESSOR_ID_LENGTH = 15

/** AuroraCloud error `code` values that `src/errors.ts` turns into specific messages. */
export const EMAIL_VERIFICATION_REQUIRED_CODE = 'email_verification_required'
export const WRITE_REFUSED_CODE = 'write_refused'
export const MCP_GRANT_DENIED_CODE = 'mcp_grant_denied'
export const MCP_WORKSPACE_REQUIRED_CODE = 'mcp_workspace_required'

/** Workspace knowledge health states and recovery actions (auroradocs `apps/api/src/lib/knowledgeHealth.ts`, #54). */
export const KNOWLEDGE_HEALTH_STATUSES = [
  'current',
  'indexing',
  'stale',
  'disabled',
  'encrypted_locked',
  'provider_missing',
  'offline_unavailable',
  'unsupported',
] as const
export type WorkspaceKnowledgeHealthStatus = (typeof KNOWLEDGE_HEALTH_STATUSES)[number]

export const KNOWLEDGE_HEALTH_RECOVERY_ACTIONS = [
  'none',
  'reindex',
  'open_settings',
  'unlock_workspace',
] as const
export type WorkspaceKnowledgeRecoveryAction = (typeof KNOWLEDGE_HEALTH_RECOVERY_ACTIONS)[number]

/** Saved-view relative date tokens (auroradocs `packages/core/src/lib/relativeDates.ts`, #61). */
export const RELATIVE_DATE_TOKENS = [
  'today',
  'yesterday',
  'tomorrow',
  'thisWeek',
  'lastWeek',
  'nextWeek',
  'thisMonth',
  'lastMonth',
  'nextMonth',
  'thisYear',
  'past7Days',
  'next7Days',
  'past30Days',
  'next30Days',
] as const
export type RelativeDateToken = (typeof RELATIVE_DATE_TOKENS)[number]

/** Saved-view filter operators (auroradocs `packages/core/src/lib/savedViewQuery.ts`, #61). */
export const SAVED_VIEW_FILTER_OPERATORS = [
  'contains',
  'doesNotContain',
  'equals',
  'doesNotEqual',
  'startsWith',
  'endsWith',
  'isEmpty',
  'isNotEmpty',
  'relationEquals',
  'relationContains',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
] as const
export type SavedViewFilterOperator = (typeof SAVED_VIEW_FILTER_OPERATORS)[number]

/** ADR-46 structured artifact, presentation, and asset URI contract (auroradocs `apps/api/src/lib/structuredContentValidation.ts`). */
export const ARTIFACT_TIERS = ['static-design', 'running-design'] as const
export type ArtifactTier = (typeof ARTIFACT_TIERS)[number]

export const ARTIFACT_THEME_MODES = ['aurora', 'fixed'] as const
export type ArtifactThemeMode = (typeof ARTIFACT_THEME_MODES)[number]

export const ARTIFACT_RUNTIME_LIBS = ['charts'] as const
export type ArtifactRuntimeLib = (typeof ARTIFACT_RUNTIME_LIBS)[number]

export const ARTIFACT_THEME_TOKENS = [
  '--content-bg',
  '--surface',
  '--hover',
  '--border',
  '--text-1',
  '--text-2',
  '--text-3',
  '--accent',
  '--accent-ink',
  '--accent-text',
  '--accent-quiet-solid',
  '--danger',
  '--danger-ink',
  '--success',
  '--success-ink',
  '--warning',
  '--warning-ink',
  '--cat-blue',
  '--cat-green',
  '--cat-orange',
  '--cat-purple',
  '--cat-magenta',
  '--cat-teal',
  '--cat-red',
] as const

export const PRESENTATION_LAYOUTS = [
  'title',
  'title-bullets',
  'title-body',
  'two-columns',
  'image',
  'quote',
  'section',
  'chart',
  'table',
  'diagram',
  'kpi-grid',
  'timeline',
  'split-image',
  'custom-html',
] as const
export type PresentationLayout = (typeof PRESENTATION_LAYOUTS)[number]

export const PRESENTATION_THEMES = ['aurora', 'midnight', 'paper', 'sunset'] as const
export type PresentationTheme = (typeof PRESENTATION_THEMES)[number]

export const MAX_ARTIFACT_FRAMES = 20
export const MAX_ARTIFACT_HTML_CHARS = 180_000
export const MAX_ARTIFACT_CSS_CHARS = 120_000
export const MAX_ARTIFACT_SCRIPT_CHARS = 120_000
export const MAX_ARTIFACT_SAVED_STATE_BYTES = 64_000
export const MAX_PRESENTATION_SLIDES = 100
export const MAX_PRESENTATION_CUSTOM_HTML_CHARS = 64_000
export const MAX_PRESENTATION_CUSTOM_CSS_CHARS = 32_000
export const AURORA_ASSET_URI_SCHEME = 'aurora-asset://'

/** Daily note identity (auroradocs `packages/core/src/lib/dailyNotes.ts`). */
export const DAILY_NOTE_OBJECT_TYPE = 'daily'
export const DAILY_NOTE_COMPAT_OBJECT_TYPES = ['daily', 'note'] as const
export const DAILY_NOTE_ICON = '📅'

/** AuroraCloud OAuth 2.1 prefixes and canonical scopes (auroradocs `apps/api/src/lib/mcpOAuth.ts` & `mcpTokens.ts`, #60). */
export const MCP_OAUTH_REQUEST_PREFIX = 'aur_oauth_req_'
export const MCP_OAUTH_CODE_PREFIX = 'aur_oauth_code_'
export const MCP_OAUTH_ACCESS_TOKEN_PREFIX = 'aur_oauth_mcp_'
export const MCP_OAUTH_REFRESH_TOKEN_PREFIX = 'aur_oauth_rt_'
export const MCP_OAUTH_EXCHANGE_TOKEN_PREFIX = 'aur_mcp_client_ox1.'
export const MCP_OAUTH_RESOURCE_SECRET_PREFIX = 'aur_mcp_rs_'
export const CANONICAL_MCP_SCOPES = [
  'read:objects',
  'read:content',
  'write:objects',
  'write:content',
  'read:tasks',
  'write:tasks',
  'search',
] as const

/** AuroraCloud routes the server calls outside the collections API. */
export const AURORA_ROUTES = {
  apiHealth: '/health',
  mcpWorkspaces: '/api/mcp/workspaces',
  mcpObjectSearch: '/api/mcp/workspaces/:workspaceId/objects/search',
  mcpObjectBacklinks: '/api/mcp/workspaces/:workspaceId/objects/:objectId/backlinks',
  importCapabilities: '/api/mcp/workspaces/:workspaceId/import-capabilities',
  knowledgeHealth: '/api/knowledge/workspaces/:workspaceId/health',
  knowledgeReindex: '/api/knowledge/workspaces/:workspaceId/reindex',
  knowledgeSearch: '/api/knowledge/workspaces/:workspaceId/search',
  knowledgeObject: '/api/knowledge/workspaces/:workspaceId/objects/:objectId',
  knowledgeRelated: '/api/knowledge/workspaces/:workspaceId/related/:objectId',
  knowledgeRecent: '/api/knowledge/workspaces/:workspaceId/recent',
  projectContext: '/api/mcp/workspaces/:workspaceId/projects/context',
  projectChanges: '/api/mcp/workspaces/:workspaceId/projects/:projectId/changes',
  objectAttachments: '/api/mcp/workspaces/:workspaceId/objects/:objectId/attachments',
  oauthAuthorizationServerMetadata: '/.well-known/oauth-authorization-server',
  oauthMcpExchange: '/oauth/mcp/exchange',
  authMe: '/auth/me',
  authLogin: '/auth/login',
  workspaceMembers: '/workspaces/:workspaceId/members',
} as const

/** The prefix AuroraCloud mounts its MCP routes under, besides `/mcp`. */
const MCP_PREFIX = '/api/mcp'

/** Fills an `AURORA_ROUTES` path's `:name` segments with `params`, as given (callers encode them). */
export function auroraRoute(name: keyof typeof AURORA_ROUTES, params: Record<string, string> = {}): string {
  return AURORA_ROUTES[name].replace(/:([A-Za-z]+)/g, (segment, key: string) => {
    const value = params[key]
    if (value === undefined) throw new Error(`auroraRoute(${name}) needs ${key}`)
    return value
  })
}

export type AuroraContractEntry = {
  /** A stable name for the entry, shown when it drifts. */
  id: string
  /** What the server relies on, in a few words. */
  what: string
  /** The value the server uses, as a string, which `source` must contain. */
  value: string
  /** The auroradocs file that defines it, relative to the repository root. */
  file: string
  /** Source text that must appear in `file`, compared with runs of whitespace collapsed. */
  source: string
  /** Where this server uses the value. */
  usedBy: string[]
  /** `source` is a whole statement: nothing but `;` or a line comment may follow it on its line. */
  lineEnd?: boolean
}

const TASKS_FILE = 'packages/core/src/lib/tasks.ts'
const taskKey = (constant: string, value: string): AuroraContractEntry => ({
  id: `task-key-${value}`,
  what: `task property key \`${value}\``,
  value,
  file: TASKS_FILE,
  source: `const ${constant} = '${value}'`,
  usedBy: ['src/auroraClient.ts', 'src/taskRecurrence.ts'],
  lineEnd: true,
})

export const AURORA_CONTRACT: readonly AuroraContractEntry[] = [
  taskKey('STATUS_KEY', TASK_PROPERTY_KEYS.status),
  taskKey('PRIORITY_KEY', TASK_PROPERTY_KEYS.priority),
  taskKey('DUE_DATE_KEY', TASK_PROPERTY_KEYS.dueDate),
  taskKey('ASSIGNEE_KEY', TASK_PROPERTY_KEYS.assignee),
  taskKey('LABELS_KEY', TASK_PROPERTY_KEYS.labels),
  taskKey('TAGS_KEY', TASK_PROPERTY_KEYS.tags),
  taskKey('DESCRIPTION_KEY', TASK_PROPERTY_KEYS.description),
  taskKey('TASK_LIST_KEY', TASK_PROPERTY_KEYS.taskListId),
  taskKey('RECURRENCE_KEY', TASK_PROPERTY_KEYS.recurrence),
  taskKey('RECURRENCE_NEXT_KEY', TASK_PROPERTY_KEYS.recurrenceNext),
  {
    id: 'hidden-object-types-core',
    what: 'hidden system object types (app)',
    value: HIDDEN_SYSTEM_OBJECT_TYPE_LIST[1],
    file: 'packages/core/src/lib/workspaceConfigObject.ts',
    source: "const HIDDEN_SYSTEM_OBJECT_TYPES: ReadonlySet<string> = new Set([WORKSPACE_CONFIG_OBJECT_TYPE, 'task_list'])",
    usedBy: ['src/objectTypes.ts'],
    lineEnd: true,
  },
  {
    id: 'hidden-object-types-api',
    what: 'hidden system object types (AuroraCloud)',
    value: HIDDEN_SYSTEM_OBJECT_TYPE_LIST.map((type) => `'${type}'`).join(', '),
    file: 'apps/api/src/lib/hiddenObjects.ts',
    source: "const HIDDEN_SYSTEM_OBJECT_TYPES: ReadonlySet<string> = new Set(['workspace_config', 'task_list'])",
    usedBy: ['src/objectTypes.ts'],
    lineEnd: true,
  },
  {
    id: 'workspace-config-type',
    what: 'workspace config object type',
    value: WORKSPACE_CONFIG_OBJECT_TYPE,
    file: 'packages/core/src/lib/workspaceConfigObject.ts',
    source: `export const WORKSPACE_CONFIG_OBJECT_TYPE = '${WORKSPACE_CONFIG_OBJECT_TYPE}'`,
    usedBy: ['src/objectTypes.ts', 'src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'workspace-config-id-alphabet',
    what: 'workspace config object id alphabet and length',
    value: WORKSPACE_CONFIG_ID_CHARS,
    file: 'packages/core/src/lib/workspaceConfigObject.ts',
    source: `const ID_CHARS = '${WORKSPACE_CONFIG_ID_CHARS}' const ID_LENGTH = ${WORKSPACE_CONFIG_ID_LENGTH}`,
    usedBy: ['src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'workspace-config-id',
    what: 'workspace config object id formula',
    value: WORKSPACE_CONFIG_ID_SEED,
    file: 'packages/core/src/lib/workspaceConfigObject.ts',
    // From the signature to the closing brace, so a change to how digest bytes become characters is drift too.
    source: 'export function workspaceConfigObjectId(workspaceId: string): string {'
      + ` const digest = sha256(new TextEncoder().encode(\`${WORKSPACE_CONFIG_ID_SEED}\${workspaceId}\`))`
      + " let id = '' for (let index = 0; index < ID_LENGTH; index += 1) {"
      + ' id += ID_CHARS[(digest[index] as number) % ID_CHARS.length] } return id }',
    usedBy: ['src/taskStatuses.ts'],
  },
  {
    id: 'task-status-config-key',
    what: 'task status config property key',
    value: TASK_STATUS_CONFIG_PROPERTY_KEY,
    file: 'packages/core/src/lib/taskStatusConfig.ts',
    source: `export const TASK_STATUS_CONFIG_PROPERTY_KEY = '${TASK_STATUS_CONFIG_PROPERTY_KEY}'`,
    usedBy: ['src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'task-status-config-version',
    what: 'task status config format version',
    value: String(TASK_STATUS_CONFIG_VERSION),
    file: 'packages/core/src/lib/taskStatusConfig.ts',
    source: `export const TASK_STATUS_CONFIG_VERSION = ${TASK_STATUS_CONFIG_VERSION}`,
    usedBy: ['src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'legacy-done-status',
    what: 'status tasks were completed with before groups',
    value: LEGACY_DONE_TASK_STATUS,
    file: 'packages/core/src/lib/taskStatusGroups.ts',
    source: `export const LEGACY_DONE_TASK_STATUS = '${LEGACY_DONE_TASK_STATUS}'`,
    usedBy: ['src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'builtin-task-status-list',
    what: 'built-in task status list',
    value: BUILTIN_TASK_STATUS_LIST.slice(0, 3).map((status) => `{ id: '${status.id}', group: '${status.group}' },`).join(' '),
    file: 'packages/core/src/lib/taskStatusGroups.ts',
    source: 'export const LEGACY_TASK_STATUS_DEFINITIONS: readonly TaskStatusDefinition[] = ['
      + ` ${BUILTIN_TASK_STATUS_LIST.slice(0, 3).map((status) => `{ id: '${status.id}', group: '${status.group}' },`).join(' ')}`
      + " { id: LEGACY_DONE_TASK_STATUS, group: 'done' }, ]",
    usedBy: ['src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'e2ee-marker',
    what: 'encrypted value marker',
    value: E2EE_MARKER,
    file: 'packages/core/src/lib/crypto.ts',
    source: `export const E2EE_MARKER = '${E2EE_MARKER}'`,
    usedBy: ['src/taskStatuses.ts'],
    lineEnd: true,
  },
  {
    id: 'recurrence-successor-id',
    what: 'recurrence successor id formula',
    value: RECURRENCE_SUCCESSOR_ID_SEED,
    file: TASKS_FILE,
    source: `return (await sha256(\`${RECURRENCE_SUCCESSOR_ID_SEED}\\n\${sourceTaskId}\\n\${occurrenceDate}\`)).slice(0, ${RECURRENCE_SUCCESSOR_ID_LENGTH})`,
    usedBy: ['src/taskRecurrence.ts'],
    lineEnd: true,
  },
  {
    id: 'error-email-verification-required',
    what: 'error code for an unconfirmed email',
    value: EMAIL_VERIFICATION_REQUIRED_CODE,
    file: 'apps/api/src/lib/auth.ts',
    source: `export const EMAIL_VERIFICATION_REQUIRED_CODE = '${EMAIL_VERIFICATION_REQUIRED_CODE}'`,
    usedBy: ['src/errors.ts'],
    lineEnd: true,
  },
  {
    id: 'error-write-refused',
    what: 'error code for a write the role may not make',
    value: WRITE_REFUSED_CODE,
    file: 'apps/api/src/routes/collectionAccess.ts',
    source: `export const WRITE_REFUSED_CODE = '${WRITE_REFUSED_CODE}'`,
    usedBy: ['src/errors.ts'],
    lineEnd: true,
  },
  {
    id: 'error-mcp-grant-denied',
    what: 'error code for a denied MCP workspace grant or scope',
    value: MCP_GRANT_DENIED_CODE,
    file: 'apps/api/src/lib/requireMcpScope.ts',
    source: `code: '${MCP_GRANT_DENIED_CODE}'`,
    usedBy: ['src/errors.ts'],
  },
  {
    id: 'error-mcp-workspace-required',
    what: 'error code when an MCP client request omits its explicit workspace',
    value: MCP_WORKSPACE_REQUIRED_CODE,
    file: 'apps/api/src/lib/requireMcpScope.ts',
    source: `code: '${MCP_WORKSPACE_REQUIRED_CODE}'`,
    usedBy: ['src/errors.ts', 'src/auroraClient.ts'],
  },
  {
    id: 'route-mcp-workspaces',
    what: 'MCP workspace list route',
    value: AURORA_ROUTES.mcpWorkspaces,
    file: 'apps/api/src/routes/mcp.ts',
    source: `for (const path of ['/mcp/workspaces', '${AURORA_ROUTES.mcpWorkspaces}'])`,
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'route-api-health',
    what: 'API health route',
    value: AURORA_ROUTES.apiHealth,
    file: 'apps/api/src/routes/health.ts',
    source: `app.get('${AURORA_ROUTES.apiHealth}', async (_request, reply) => {`,
    usedBy: ['src/doctor.ts'],
  },
  {
    id: 'route-import-capabilities',
    what: 'import capabilities route',
    value: AURORA_ROUTES.importCapabilities,
    file: 'apps/api/src/routes/mcpAttachments.ts',
    source: `'${AURORA_ROUTES.importCapabilities}'`,
    usedBy: ['src/auroraClient.ts'],
  },
  ...(['knowledgeHealth', 'knowledgeReindex', 'knowledgeSearch', 'knowledgeObject', 'knowledgeRelated', 'knowledgeRecent'] as const).map((name): AuroraContractEntry => ({
    id: `route-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    what: `knowledge route ${AURORA_ROUTES[name]}`,
    value: AURORA_ROUTES[name],
    file: 'apps/api/src/routes/knowledge.ts',
    source: `'${AURORA_ROUTES[name]}'] as const`,
    usedBy: name === 'knowledgeHealth' ? ['src/auroraClient.ts', 'src/doctor.ts'] : ['src/auroraClient.ts'],
  })),
  {
    id: 'knowledge-health-statuses',
    what: 'workspace knowledge health status enum',
    value: KNOWLEDGE_HEALTH_STATUSES.map((status) => `'${status}',`).join(' '),
    file: 'apps/api/src/lib/knowledgeHealth.ts',
    source: `export const KNOWLEDGE_HEALTH_STATUSES = [ ${KNOWLEDGE_HEALTH_STATUSES.map((status) => `'${status}',`).join(' ')} ] as const`,
    usedBy: ['src/wikiHealth.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'knowledge-health-recovery-actions',
    what: 'workspace knowledge health recovery action enum',
    value: KNOWLEDGE_HEALTH_RECOVERY_ACTIONS.map((action) => `'${action}',`).join(' '),
    file: 'apps/api/src/lib/knowledgeHealth.ts',
    source: `export const KNOWLEDGE_HEALTH_RECOVERY_ACTIONS = [ ${KNOWLEDGE_HEALTH_RECOVERY_ACTIONS.map((action) => `'${action}',`).join(' ')} ] as const`,
    usedBy: ['src/wikiHealth.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'knowledge-response-items',
    what: 'knowledge responses list their sources in `items` with optional pagination fields',
    value: 'items',
    file: 'apps/api/src/lib/knowledge.ts',
    source: 'type WorkspaceKnowledgeResponse = { workspaceId: string query: string | null limit: number offset?: number total?: number hasMore?: boolean items: WorkspaceKnowledgeSource[] }',
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'knowledge-search-options',
    what: 'knowledge search pagination options (offset, updatedBefore, type)',
    value: 'updatedBefore',
    file: 'apps/api/src/lib/knowledge.ts',
    source: 'export type WorkspaceKnowledgeSearchOptions = { offset?: number updatedBefore?: string | null type?: string | null }',
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'route-mcp-prefix',
    what: `MCP routes mounted under ${MCP_PREFIX}`,
    value: MCP_PREFIX,
    file: 'apps/api/src/routes/mcp.ts',
    source: `for (const prefix of ['/mcp', '${MCP_PREFIX}'] as const)`,
    usedBy: ['src/projectContext.ts', 'src/auroraClient.ts'],
  },
  ...(['projectContext', 'projectChanges', 'mcpObjectSearch', 'mcpObjectBacklinks'] as const).map((name): AuroraContractEntry => ({
    id: `route-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    what: `MCP route ${AURORA_ROUTES[name]}`,
    // Mounted under each MCP prefix; the prefix has its own entry.
    value: AURORA_ROUTES[name].slice(MCP_PREFIX.length),
    file: 'apps/api/src/routes/mcp.ts',
    source: `\`\${prefix}${AURORA_ROUTES[name].slice(MCP_PREFIX.length)}\``,
    usedBy: name.startsWith('project') ? ['src/projectContext.ts'] : ['src/auroraClient.ts'],
  })),
  {
    id: 'route-oauth-authorization-server-metadata',
    what: 'OAuth 2.1 RFC 8414 authorization server metadata route',
    value: AURORA_ROUTES.oauthAuthorizationServerMetadata,
    file: 'apps/api/src/routes/mcpOAuth.ts',
    source: `oauthApp.get('${AURORA_ROUTES.oauthAuthorizationServerMetadata}',`,
    usedBy: ['src/remoteHttpAuth.ts', 'docs/remote-http.md'],
  },
  {
    id: 'route-oauth-mcp-exchange',
    what: 'OAuth 2.1 direct resource-server token exchange route',
    value: AURORA_ROUTES.oauthMcpExchange,
    file: 'apps/api/src/routes/mcpOAuth.ts',
    source: `oauthApp.post('${AURORA_ROUTES.oauthMcpExchange}',`,
    usedBy: ['src/remoteHttpConfig.ts', 'src/remoteHttpAuth.ts'],
  },
  {
    id: 'oauth-request-prefix',
    what: 'OAuth authorization request prefix',
    value: MCP_OAUTH_REQUEST_PREFIX,
    file: 'apps/api/src/lib/mcpOAuth.ts',
    source: `export const MCP_OAUTH_REQUEST_PREFIX = '${MCP_OAUTH_REQUEST_PREFIX}'`,
    usedBy: ['src/diagnostics.ts'],
    lineEnd: true,
  },
  {
    id: 'oauth-code-prefix',
    what: 'OAuth authorization code prefix',
    value: MCP_OAUTH_CODE_PREFIX,
    file: 'apps/api/src/lib/mcpOAuth.ts',
    source: `export const MCP_OAUTH_CODE_PREFIX = '${MCP_OAUTH_CODE_PREFIX}'`,
    usedBy: ['src/diagnostics.ts'],
    lineEnd: true,
  },
  {
    id: 'oauth-access-token-prefix',
    what: 'OAuth access token prefix',
    value: MCP_OAUTH_ACCESS_TOKEN_PREFIX,
    file: 'apps/api/src/lib/mcpOAuth.ts',
    source: `export const MCP_OAUTH_ACCESS_TOKEN_PREFIX = '${MCP_OAUTH_ACCESS_TOKEN_PREFIX}'`,
    usedBy: ['src/diagnostics.ts', 'src/doctor.ts'],
    lineEnd: true,
  },
  {
    id: 'oauth-refresh-token-prefix',
    what: 'OAuth refresh token prefix',
    value: MCP_OAUTH_REFRESH_TOKEN_PREFIX,
    file: 'apps/api/src/lib/mcpOAuth.ts',
    source: `export const MCP_OAUTH_REFRESH_TOKEN_PREFIX = '${MCP_OAUTH_REFRESH_TOKEN_PREFIX}'`,
    usedBy: ['src/diagnostics.ts', 'src/doctor.ts'],
    lineEnd: true,
  },
  {
    id: 'oauth-exchange-token-prefix',
    what: 'OAuth exchanged API credential prefix',
    value: MCP_OAUTH_EXCHANGE_TOKEN_PREFIX,
    file: 'apps/api/src/lib/mcpOAuth.ts',
    source: `export const MCP_OAUTH_EXCHANGE_TOKEN_PREFIX = '${MCP_OAUTH_EXCHANGE_TOKEN_PREFIX}'`,
    usedBy: ['src/remoteHttpAuth.ts'],
    lineEnd: true,
  },
  {
    id: 'oauth-resource-secret-prefix',
    what: 'OAuth resource server secret prefix',
    value: MCP_OAUTH_RESOURCE_SECRET_PREFIX,
    file: 'apps/api/src/lib/mcpOAuth.ts',
    source: `export const MCP_OAUTH_RESOURCE_SECRET_PREFIX = '${MCP_OAUTH_RESOURCE_SECRET_PREFIX}'`,
    usedBy: ['src/diagnostics.ts', 'src/doctor.ts'],
    lineEnd: true,
  },
  {
    id: 'canonical-mcp-scopes',
    what: 'canonical MCP OAuth grant scopes',
    value: CANONICAL_MCP_SCOPES.map((scope) => `'${scope}',`).join(' '),
    file: 'apps/api/src/lib/mcpTokens.ts',
    source: `export const MCP_SCOPES: readonly McpScope[] = [ ${CANONICAL_MCP_SCOPES.map((scope) => `'${scope}',`).join(' ')} ]`,
    usedBy: ['src/remoteHttpConfig.ts'],
    lineEnd: true,
  },
  {
    id: 'route-object-attachments',
    what: 'attachment upload route',
    value: AURORA_ROUTES.objectAttachments,
    file: 'apps/api/src/routes/mcpAttachments.ts',
    source: `'${AURORA_ROUTES.objectAttachments}', ] as const`,
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'route-auth-me',
    what: 'signed-in user route',
    value: AURORA_ROUTES.authMe,
    file: 'apps/api/src/routes/auth.ts',
    source: `app.get('${AURORA_ROUTES.authMe}', async (request, reply) => {`,
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'route-auth-login',
    what: 'password sign-in route',
    value: AURORA_ROUTES.authLogin,
    file: 'apps/api/src/routes/auth.ts',
    source: `app.post<{ Body: AuthRequestBody }>('${AURORA_ROUTES.authLogin}', async (request, reply) => {`,
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'task-list-key-list_id',
    what: 'task list property key `list_id`',
    value: TASK_LIST_PROPERTY_KEYS.listId,
    file: 'packages/core/src/lib/taskListObjects.ts',
    source: `export const TASK_LIST_ID_KEY = '${TASK_LIST_PROPERTY_KEYS.listId}'`,
    usedBy: ['src/auroraClient.ts'],
    lineEnd: true,
  },
  ...(['defaultStatus', 'position'] as const).map((name): AuroraContractEntry => ({
    id: `task-list-key-${TASK_LIST_PROPERTY_KEYS[name]}`,
    what: `task list property key \`${TASK_LIST_PROPERTY_KEYS[name]}\``,
    value: TASK_LIST_PROPERTY_KEYS[name],
    file: 'packages/core/src/lib/taskListObjects.ts',
    source: `${name}: '${TASK_LIST_PROPERTY_KEYS[name]}',`,
    usedBy: ['src/auroraClient.ts'],
  })),
  {
    id: 'route-workspace-members',
    what: 'workspace member list route',
    value: AURORA_ROUTES.workspaceMembers,
    file: 'apps/api/src/routes/workspaces.ts',
    source: `app.get<{ Params: { workspaceId: string } }>( '${AURORA_ROUTES.workspaceMembers}',`,
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'artifact-tiers',
    what: 'supported artifact tiers',
    value: ARTIFACT_TIERS.map((tier) => `'${tier}'`).join(', '),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const ARTIFACT_TIERS = [${ARTIFACT_TIERS.map((tier) => `'${tier}'`).join(', ')}] as const`,
    usedBy: ['src/visualAuthoring.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'artifact-theme-modes',
    what: 'supported artifact theme modes',
    value: ARTIFACT_THEME_MODES.map((mode) => `'${mode}'`).join(', '),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const ARTIFACT_THEME_MODES = [${ARTIFACT_THEME_MODES.map((mode) => `'${mode}'`).join(', ')}] as const`,
    usedBy: ['src/visualAuthoring.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'artifact-runtime-libs',
    what: 'supported artifact runtime libraries',
    value: ARTIFACT_RUNTIME_LIBS.map((lib) => `'${lib}'`).join(', '),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const ARTIFACT_RUNTIME_LIBS = [${ARTIFACT_RUNTIME_LIBS.map((lib) => `'${lib}'`).join(', ')}] as const`,
    usedBy: ['src/visualAuthoring.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'artifact-theme-tokens',
    what: 'Aurora CSS custom properties injected into themeMode: aurora artifacts',
    value: ARTIFACT_THEME_TOKENS.map((token) => `'${token}',`).join(' '),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const ARTIFACT_THEME_TOKENS = [ ${ARTIFACT_THEME_TOKENS.map((token) => `'${token}',`).join(' ')} ] as const`,
    usedBy: ['src/mcpSurfaces.ts', 'src/visualAuthoring.ts'],
    lineEnd: true,
  },
  {
    id: 'artifact-max-frames',
    what: 'maximum frames per artifact',
    value: String(MAX_ARTIFACT_FRAMES),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const MAX_ARTIFACT_FRAMES = ${MAX_ARTIFACT_FRAMES}`,
    usedBy: ['src/visualAuthoring.ts'],
    lineEnd: true,
  },
  {
    id: 'presentation-layouts',
    what: 'supported presentation slide layouts',
    value: PRESENTATION_LAYOUTS.map((layout) => `'${layout}',`).join(' '),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const PRESENTATION_LAYOUTS = [ ${PRESENTATION_LAYOUTS.map((layout) => `'${layout}',`).join(' ')} ] as const`,
    usedBy: ['src/visualAuthoring.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'presentation-themes',
    what: 'supported presentation themes',
    value: PRESENTATION_THEMES.map((theme) => `'${theme}'`).join(', '),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const PRESENTATION_THEMES = [${PRESENTATION_THEMES.map((theme) => `'${theme}'`).join(', ')}] as const`,
    usedBy: ['src/visualAuthoring.ts', 'src/toolCatalog.ts'],
    lineEnd: true,
  },
  {
    id: 'presentation-max-slides',
    what: 'maximum slides per presentation',
    value: String(MAX_PRESENTATION_SLIDES),
    file: 'apps/api/src/lib/structuredContentValidation.ts',
    source: `export const MAX_PRESENTATION_SLIDES = ${MAX_PRESENTATION_SLIDES}`,
    usedBy: ['src/visualAuthoring.ts'],
    lineEnd: true,
  },
  {
    id: 'artifact-asset-uri-scheme',
    what: 'first-party asset URI scheme advertised by import-capabilities',
    value: AURORA_ASSET_URI_SCHEME,
    file: 'apps/api/src/routes/mcpAttachments.ts',
    source: `assetUriScheme: '${AURORA_ASSET_URI_SCHEME}',`,
    usedBy: ['src/auroraClient.ts', 'src/mcpSurfaces.ts'],
  },
  {
    id: 'daily-note-date-regex',
    what: 'daily note title date format',
    value: '/^\\d{4}-\\d{2}-\\d{2}$/',
    file: 'packages/core/src/lib/dailyNotes.ts',
    source: 'const DAILY_RE = /^\\d{4}-\\d{2}-\\d{2}$/',
    usedBy: ['src/dailyNotes.ts'],
    lineEnd: true,
  },
  {
    id: 'daily-note-create',
    what: 'daily note object type and icon',
    value: `type: '${DAILY_NOTE_OBJECT_TYPE}', title: dateKey, icon: '${DAILY_NOTE_ICON}'`,
    file: 'packages/core/src/lib/dailyNotes.ts',
    source: `const obj = await createObject({ workspaceId, type: '${DAILY_NOTE_OBJECT_TYPE}', title: dateKey, icon: '${DAILY_NOTE_ICON}' })`,
    usedBy: ['src/dailyNotes.ts', 'src/auroraClient.ts'],
    lineEnd: true,
  },
  {
    id: 'daily-note-types',
    what: 'daily note lookup object types',
    value: `(type === '${DAILY_NOTE_COMPAT_OBJECT_TYPES[0]}' || type === '${DAILY_NOTE_COMPAT_OBJECT_TYPES[1]}')`,
    file: 'packages/core/src/lib/dailyNotes.ts',
    source: `return title === dateKey && !isDeleted && (type === '${DAILY_NOTE_COMPAT_OBJECT_TYPES[0]}' || type === '${DAILY_NOTE_COMPAT_OBJECT_TYPES[1]}')`,
    usedBy: ['src/dailyNotes.ts', 'src/auroraClient.ts'],
    lineEnd: true,
  },
  {
    id: 'comments-collection-scope',
    what: 'comments collection reads use content.read scope',
    value: 'comments',
    file: 'apps/api/src/lib/mcpTokens.ts',
    source: "case 'comments': case 'ydoc_states': return kind === 'read' ? 'content.read' : 'content.write'",
    usedBy: ['src/auroraClient.ts'],
  },
  {
    id: 'comment-record-shape',
    what: 'serialized comment record fields',
    value: 'resolved_at',
    file: 'apps/api/src/routes/collectionSerializers.ts',
    source: "export function serializeCommentRecord(record: DbCommentRecord): Record<string, unknown> { return { id: record.id, object_id: record.object_id, workspace_id: record.workspace_id, block_id: record.block_id ?? null, parent_id: record.parent_id ?? null, user_id: record.user_id, body: record.body, mention_user_ids: Array.isArray(record.mention_user_ids) ? record.mention_user_ids : [], is_deleted: record.is_deleted, resolved_at: record.resolved_at ?? null, resolved_by: record.resolved_by ?? null, guest_name: record.guest_name ?? null, created: record.created_at, updated: record.updated_at, created_at: record.created_at, updated_at: record.updated_at, collectionName: 'comments', } }",
    usedBy: ['src/auroraClient.ts', 'src/readContext.ts'],
  },
  {
    id: 'backlink-node-types',
    what: 'objectLink and pageEmbed node link attributes',
    value: 'objectLink',
    file: 'apps/api/src/lib/search.ts',
    source: "if (record.type === 'objectLink' && typeof record.attrs?.id === 'string') { ids.add(record.attrs.id) } if (record.type === 'pageEmbed' && typeof record.attrs?.objectId === 'string') { ids.add(record.attrs.objectId) }",
    usedBy: ['src/readContext.ts'],
  },
  {
    id: 'saved-view-relative-date-tokens',
    what: 'relative date filter tokens',
    value: RELATIVE_DATE_TOKENS.map((token) => `'${token}',`).join(' '),
    file: 'packages/core/src/lib/relativeDates.ts',
    source: `export const RELATIVE_DATE_TOKENS = [ ${RELATIVE_DATE_TOKENS.map((token) => `'${token}',`).join(' ')} ] as const`,
    usedBy: ['src/readContext.ts'],
    lineEnd: true,
  },
  {
    id: 'saved-view-filter-operators',
    what: 'saved view filter operator set',
    value: SAVED_VIEW_FILTER_OPERATORS.map((operator) => `'${operator}',`).join(' '),
    file: 'packages/core/src/lib/savedViewQuery.ts',
    source: `const OPERATORS = new Set<AuroraSavedViewFilterOperator>([ ${SAVED_VIEW_FILTER_OPERATORS.map((operator) => `'${operator}',`).join(' ')} ])`,
    usedBy: ['src/readContext.ts'],
    lineEnd: true,
  },
  {
    id: 'saved-view-collection-id',
    what: 'default collection saved view id format',
    value: 'collection:',
    file: 'packages/core/src/lib/savedViews.ts',
    source: 'id: `collection:${options.collectionId}:default`,',
    usedBy: ['src/readContext.ts'],
  },
  {
    id: 'saved-view-database-id',
    what: 'fallback database saved view id format',
    value: 'database:',
    file: 'packages/core/src/lib/savedViews.ts',
    source: "const viewId = stringOrNull(view.id) ?? `database:${options.databaseId}:${index === 0 ? 'default' : index + 1}`",
    usedBy: ['src/readContext.ts'],
    lineEnd: true,
  },
]
