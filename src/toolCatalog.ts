import {
  ARTIFACT_RUNTIME_LIBS,
  ARTIFACT_THEME_MODES,
  ARTIFACT_TIERS,
  KNOWLEDGE_HEALTH_RECOVERY_ACTIONS,
  KNOWLEDGE_HEALTH_STATUSES,
  PRESENTATION_LAYOUTS,
  PRESENTATION_THEMES,
} from './auroraContract.js'
import {
  DEFAULT_GET_OBJECT_MAX_CHARS,
  GET_OBJECT_FIELDS,
  MAX_GET_OBJECT_MAX_CHARS,
  MAX_GET_OBJECT_OFFSET,
} from './pagination.js'

type JsonSchema = {
  type?: string | string[]
  const?: string
  enum?: string[]
  description?: string
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  oneOf?: JsonSchema[]
  additionalProperties?: boolean | JsonSchema
}

export type JsonObjectSchema = JsonSchema & {
  type: 'object'
  properties: Record<string, JsonSchema>
  required?: string[]
  oneOf?: JsonObjectSchema[]
}

export type McpToolDefinition = {
  name: string
  title: string
  description: string
  inputSchema: JsonObjectSchema
  outputSchema: JsonObjectSchema
  annotations: {
    readOnlyHint: boolean
    destructiveHint: boolean
    idempotentHint: boolean
    openWorldHint: boolean
  }
}

export type McpCoveragePriority = 'high' | 'medium' | 'low'
export type McpCoverageStatus = 'covered' | 'partial' | 'gap'
export type McpToolEffect = 'read' | 'write'
export type McpWorkflowApprovalMode = 'none' | 'confirm_each_write' | 'approve_exact_plan' | 'later_explicit_consent'

export type McpToolCoverageAudit = {
  generatedAt: string
  areas: Array<{
    id: string
    label: string
    status: McpCoverageStatus
    implementedTools: string[]
    missingTools: Array<{
      name: string
      priority: McpCoveragePriority
      reason: string
    }>
  }>
}

export type McpWorkflowRecipe = {
  id: string
  title: string
  goal: string
  requiredScopes: string[]
  toolSteps: string[]
  approvalMode: McpWorkflowApprovalMode
  writeBoundary: { allowedTools: string[]; rule: string }
  stopConditions: string[]
  expectedResultTypes: string[]
  prompt: string
}

const TOOL_EFFECTS: Readonly<Record<string, McpToolEffect>> = {
  list_workspaces: 'read',
  search_objects: 'read',
  search: 'read',
  list_objects: 'read',
  list_recent: 'read',
  wiki_search: 'read',
  wiki_get_page: 'read',
  wiki_related: 'read',
  wiki_recent: 'read',
  wiki_health: 'read',
  wiki_reindex: 'write',
  list_backlinks: 'read',
  list_comments: 'read',
  list_saved_views: 'read',
  run_saved_view: 'read',
  get_object: 'read',
  list_workspace_members: 'read',
  list_task_lists: 'read',
  list_task_statuses: 'read',
  list_tasks: 'read',
  get_task: 'read',
  list_week_plan: 'read',
  schedule_task_block: 'write',
  read_canvas: 'read',
  create_canvas: 'write',
  get_artifact_capabilities: 'read',
  create_artifact: 'write',
  update_artifact: 'write',
  create_presentation: 'write',
  update_presentation: 'write',
  get_project_context: 'read',
  list_project_changes: 'read',
  get_mcp_tool_coverage: 'read',
  get_mcp_workflow_recipes: 'read',
  list_object_types: 'read',
  get_custom_database_recipes: 'read',
  plan_custom_database: 'read',
  apply_custom_database_plan: 'write',
  update_object_type: 'write',
  list_templates: 'read',
  create_template: 'write',
  create_from_template: 'write',
  analyze_obsidian_vault: 'read',
  get_obsidian_import_plan: 'read',
  import_obsidian_vault: 'write',
  get_obsidian_import_status: 'read',
  create_object: 'write',
  create_task: 'write',
  quick_add_task: 'write',
  create_tasks: 'write',
  update_task: 'write',
  update_object_title: 'write',
  update_object: 'write',
  set_content: 'write',
  append_block: 'write',
  append_to_daily_note: 'write',
  set_property: 'write',
  delete_object: 'write',
  restore_object: 'write',
}

const stringSchema: JsonSchema = { type: 'string' }
const nullableStringSchema: JsonSchema = { type: ['string', 'null'] }

function resultSchema(
  type: string,
  properties: Record<string, JsonSchema> = {},
  required: string[] = [],
): JsonObjectSchema {
  return {
    type: 'object',
    properties: { type: { const: type }, ...properties },
    required: ['type', ...required],
    additionalProperties: false,
  }
}

const SAFE_ERROR_SCHEMA = resultSchema('error', {
  code: {
    type: 'string',
    enum: ['invalid_input', 'authentication_failed', 'permission_denied', 'not_found', 'conflict', 'rate_limited', 'network_error', 'server_error'],
  },
  message: stringSchema,
  retryable: { type: 'boolean' },
  current_updated_at: stringSchema,
  saved_fields: { type: 'array', items: stringSchema },
  partly_saved_fields: { type: 'array', items: stringSchema },
}, ['code', 'message', 'retryable'])

const DRY_RUN_SCHEMA = resultSchema('dry_run', {
  id: stringSchema,
  title: {
    type: 'object',
    properties: { old: nullableStringSchema, new: stringSchema },
    required: ['old', 'new'],
    additionalProperties: false,
  },
  content: {
    type: 'object',
    properties: {
      old_blocks: { type: 'integer' },
      new_blocks: { type: 'integer' },
      old_chars: { type: 'integer' },
      new_chars: { type: 'integer' },
      first_changed_lines: {
        type: 'array',
        items: {
          type: 'object',
          properties: { line: { type: 'integer' }, old: nullableStringSchema, new: nullableStringSchema },
          required: ['line', 'old', 'new'],
          additionalProperties: false,
        },
      },
      replaced_formatting: { type: 'array', items: stringSchema },
    },
    required: ['old_blocks', 'new_blocks', 'old_chars', 'new_chars', 'first_changed_lines', 'replaced_formatting'],
    additionalProperties: false,
  },
}, ['id'])

const TASK_ROW_PROPERTIES: Record<string, JsonSchema> = {
  id: stringSchema,
  title: nullableStringSchema,
  status: nullableStringSchema,
  status_group: { oneOf: [{ type: 'string', enum: ['todo', 'inProgress', 'done'] }, { type: 'null' }] },
  due_date: nullableStringSchema,
  priority: nullableStringSchema,
  task_list: {
    type: ['object', 'null'],
    properties: { id: stringSchema, name: nullableStringSchema },
    required: ['id', 'name'],
    additionalProperties: false,
  },
  assignees: {
    type: 'array',
    items: {
      type: 'object',
      properties: { id: stringSchema, name: nullableStringSchema },
      required: ['id', 'name'],
      additionalProperties: false,
    },
  },
  labels: { type: 'array', items: stringSchema },
  recurring: { type: ['boolean', 'null'], description: 'Whether the task repeats; null when encryption hides it.' },
  updated_at: nullableStringSchema,
  encrypted_fields: { type: 'array', items: stringSchema },
}
const TASK_ROW_REQUIRED = ['id', 'title', 'status', 'status_group', 'due_date', 'priority', 'task_list', 'assignees', 'labels', 'recurring', 'updated_at']

const EXPECTED_UPDATED_AT_INPUT: JsonSchema = {
  type: 'string',
  description: 'Optional. The updated_at that get_object returned. If the object or its properties changed since, nothing is written and a conflict error is returned.',
}

const DRY_RUN_INPUT: JsonSchema = {
  type: 'boolean',
  description: 'Optional. When true, nothing is written; the result shows what would change.',
}

const CONTENT_FORMAT_INPUT: JsonSchema = {
  type: 'string',
  enum: ['text', 'markdown'],
  description: 'Optional. "text" (default, plain paragraphs) or "markdown" (converted to Aurora blocks; unsupported elements become plain paragraphs).',
}

const QUICK_ADD_PARSED_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    title: stringSchema,
    due_date: nullableStringSchema,
    priority: nullableStringSchema,
    status: nullableStringSchema,
    task_list: {
      type: ['object', 'null'],
      properties: { id: stringSchema, name: stringSchema },
      required: ['id', 'name'],
      additionalProperties: false,
    },
    assignees: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: stringSchema, name: nullableStringSchema },
        required: ['id', 'name'],
        additionalProperties: false,
      },
    },
    labels: { type: 'array', items: stringSchema },
    tokens: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['date', 'time', 'tag', 'assignee', 'priority', 'list', 'status'] },
          text: stringSchema,
          value: stringSchema,
        },
        required: ['kind', 'text', 'value'],
        additionalProperties: false,
      },
    },
  },
  required: ['title', 'due_date', 'priority', 'status', 'task_list', 'assignees', 'labels', 'tokens'],
  additionalProperties: false,
}

const TASK_BATCH_ITEM_RESULT_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    index: { type: 'integer', minimum: 0 },
    title: nullableStringSchema,
    status: { type: 'string', enum: ['created', 'error', 'skipped'] },
    id: nullableStringSchema,
    task_status: nullableStringSchema,
    task_list_name: nullableStringSchema,
    error: nullableStringSchema,
  },
  required: ['index', 'title', 'status', 'id', 'task_status', 'task_list_name', 'error'],
  additionalProperties: false,
}

const OBJECT_SUMMARY_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    title: nullableStringSchema,
    type: stringSchema,
    icon: nullableStringSchema,
  },
  required: ['id', 'title', 'type', 'icon'],
  additionalProperties: false,
}

const KNOWLEDGE_SOURCE_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    sourceId: stringSchema,
    workspaceId: stringSchema,
    objectId: stringSchema,
    kind: { type: 'string', enum: ['object', 'content_chunk', 'property', 'comment', 'attachment_metadata', 'relationship'] },
    title: nullableStringSchema,
    objectType: stringSchema,
    icon: nullableStringSchema,
    breadcrumb: { type: 'array', items: stringSchema },
    deepLink: stringSchema,
    snippet: nullableStringSchema,
    plainText: nullableStringSchema,
    blockId: nullableStringSchema,
    updatedAt: nullableStringSchema,
    score: { type: ['number', 'null'] },
    matchedFields: { type: 'array', items: { type: 'string', enum: ['title', 'content', 'properties', 'relationships'] } },
    availability: { type: 'string', enum: ['available', 'encrypted_locked', 'not_indexed', 'unsupported_type', 'permission_denied'] },
    relationships: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['parent', 'child', 'link', 'backlink', 'tag', 'task_project'] },
          objectId: stringSchema,
          title: nullableStringSchema,
        },
        required: ['type', 'objectId', 'title'],
        additionalProperties: false,
      },
    },
  },
  required: [
    'sourceId', 'workspaceId', 'objectId', 'kind', 'title', 'objectType', 'icon', 'breadcrumb',
    'deepLink', 'snippet', 'plainText', 'blockId', 'updatedAt', 'score', 'matchedFields',
    'availability', 'relationships',
  ],
  additionalProperties: false,
}

const WEEK_PLAN_TASK_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    title: nullableStringSchema,
    status: nullableStringSchema,
    due_date: nullableStringSchema,
    updated_at: nullableStringSchema,
    labels: { type: 'array', items: stringSchema },
    timeBlock: {
      type: 'object',
      properties: { isTimeBlock: { type: 'boolean' }, durationMinutes: { type: ['number', 'null'] } },
      required: ['isTimeBlock', 'durationMinutes'],
      additionalProperties: false,
    },
  },
  required: ['id', 'title', 'status', 'due_date', 'updated_at', 'labels', 'timeBlock'],
  additionalProperties: false,
}

const WEEK_PLAN_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    type: { const: 'week_plan' },
    range: {
      type: 'object',
      properties: { start: stringSchema, end: stringSchema },
      required: ['start', 'end'],
      additionalProperties: false,
    },
    days: {
      type: 'array',
      items: {
        type: 'object',
        properties: { date: stringSchema, tasks: { type: 'array', items: WEEK_PLAN_TASK_SCHEMA } },
        required: ['date', 'tasks'],
        additionalProperties: false,
      },
    },
    unscheduled: { type: 'array', items: WEEK_PLAN_TASK_SCHEMA },
  },
  required: ['type', 'range', 'days', 'unscheduled'],
  additionalProperties: false,
}

const CANVAS_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    type: { const: 'canvas' },
    canvas: {
      type: 'object',
      properties: { id: stringSchema, title: nullableStringSchema },
      required: ['id', 'title'],
      additionalProperties: false,
    },
    cards: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: stringSchema,
          type: stringSchema,
          x: { type: ['number', 'null'] },
          y: { type: ['number', 'null'] },
          width: { type: ['number', 'null'] },
          height: { type: ['number', 'null'] },
          text: nullableStringSchema,
          color: nullableStringSchema,
          objectId: nullableStringSchema,
          objectTitle: nullableStringSchema,
        },
        required: ['id', 'type', 'x', 'y', 'width', 'height', 'text', 'color', 'objectId', 'objectTitle'],
        additionalProperties: false,
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: stringSchema,
          fromCard: nullableStringSchema,
          toCard: nullableStringSchema,
          fromSide: nullableStringSchema,
          toSide: nullableStringSchema,
          label: nullableStringSchema,
          color: nullableStringSchema,
          style: nullableStringSchema,
          arrow: nullableStringSchema,
          arrowMode: nullableStringSchema,
          strokeWidth: { type: ['number', 'null'] },
        },
        required: ['id', 'fromCard', 'toCard', 'fromSide', 'toSide', 'label', 'color', 'style', 'arrow', 'arrowMode', 'strokeWidth'],
        additionalProperties: false,
      },
    },
    frames: { type: 'array', items: { type: 'object' } },
    warnings: { type: 'array', items: stringSchema },
  },
  required: ['type', 'canvas', 'cards', 'edges', 'frames', 'warnings'],
  additionalProperties: false,
}

const COVERAGE_AUDIT_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    generatedAt: stringSchema,
    areas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: stringSchema,
          label: stringSchema,
          status: { type: 'string', enum: ['covered', 'partial', 'gap'] },
          implementedTools: { type: 'array', items: stringSchema },
          missingTools: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: stringSchema,
                priority: { type: 'string', enum: ['high', 'medium', 'low'] },
                reason: stringSchema,
              },
              required: ['name', 'priority', 'reason'],
              additionalProperties: false,
            },
          },
        },
        required: ['id', 'label', 'status', 'implementedTools', 'missingTools'],
        additionalProperties: false,
      },
    },
  },
  required: ['generatedAt', 'areas'],
  additionalProperties: false,
}

const WORKFLOW_RECIPE_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    title: stringSchema,
    goal: stringSchema,
    requiredScopes: { type: 'array', items: stringSchema },
    toolSteps: { type: 'array', items: stringSchema },
    approvalMode: { type: 'string', enum: ['none', 'confirm_each_write', 'approve_exact_plan', 'later_explicit_consent'] },
    writeBoundary: {
      type: 'object',
      properties: {
        allowedTools: { type: 'array', items: stringSchema },
        rule: stringSchema,
      },
      required: ['allowedTools', 'rule'],
      additionalProperties: false,
    },
    stopConditions: { type: 'array', items: stringSchema },
    expectedResultTypes: { type: 'array', items: stringSchema },
    prompt: stringSchema,
  },
  required: [
    'id', 'title', 'goal', 'requiredScopes', 'toolSteps', 'approvalMode',
    'writeBoundary', 'stopConditions', 'expectedResultTypes', 'prompt',
  ],
  additionalProperties: false,
}

const OBJECT_TYPE_FIELD_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    key: stringSchema,
    label: stringSchema,
    value_type: { type: 'string', enum: ['text', 'number', 'progress', 'date', 'boolean', 'relation', 'select', 'multi_select', 'url', 'email', 'phone', 'file', 'person', 'location', 'formula'] },
    required: { type: 'boolean' },
    storageType: stringSchema,
    sensitive: { type: 'boolean' },
    options: { type: 'array', items: stringSchema },
    targetType: stringSchema,
    formula: stringSchema,
  },
  required: ['key', 'label', 'value_type', 'required'],
  additionalProperties: false,
}

const OBJECT_TYPE_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    workspace_id: stringSchema,
    name: stringSchema,
    icon: nullableStringSchema,
    color: nullableStringSchema,
    schema: { type: 'array', items: OBJECT_TYPE_FIELD_SCHEMA },
    created_at: stringSchema,
    updated_at: stringSchema,
  },
  required: ['id', 'workspace_id', 'name', 'icon', 'color', 'schema', 'created_at'],
  additionalProperties: false,
}

const TEMPLATE_SUMMARY_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: { id: stringSchema, title: nullableStringSchema, type: stringSchema, icon: nullableStringSchema },
  required: ['id', 'title', 'type', 'icon'],
  additionalProperties: false,
}

const OBSIDIAN_CONSENT_PREVIEW_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    planId: stringSchema,
    planHash: stringSchema,
    vaultDisplayName: stringSchema,
    workspaceId: stringSchema,
    counts: {
      type: 'object',
      properties: {
        notes: { type: 'integer' }, templates: { type: 'integer' }, canvases: { type: 'integer' },
        attachments: { type: 'integer' }, customGroups: { type: 'integer' },
      },
      required: ['notes', 'templates', 'canvases', 'attachments', 'customGroups'],
      additionalProperties: false,
    },
    policies: {
      type: 'object',
      properties: {
        hierarchy: { type: 'string', enum: ['spaces', 'parents', 'flatten'] },
        collisions: { type: 'string', enum: ['rename', 'skip', 'fail'] },
        attachments: { type: 'string', enum: ['referenced', 'skip'] },
        unsupported: { type: 'string', enum: ['preserve', 'skip'] },
      },
      required: ['hierarchy', 'collisions', 'attachments', 'unsupported'],
      additionalProperties: false,
    },
    acceptedGroupCount: { type: 'integer' },
  },
  required: ['planId', 'planHash', 'vaultDisplayName', 'workspaceId', 'counts', 'policies', 'acceptedGroupCount'],
  additionalProperties: false,
}

const OBSIDIAN_IMPORT_BATCH_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['blocked', 'in_progress', 'partial', 'complete'] },
    planId: stringSchema,
    planHash: stringSchema,
    completed: { type: 'integer', minimum: 0 },
    failed: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 0 },
    nextCursor: { type: ['integer', 'null'] },
    warnings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { code: stringSchema, entryId: stringSchema },
        required: ['code'],
        additionalProperties: false,
      },
    },
  },
  required: ['status', 'planId', 'planHash', 'completed', 'failed', 'remaining', 'nextCursor', 'warnings'],
  additionalProperties: false,
}

const OBSIDIAN_IMPORT_STATUS_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['pending', 'in_progress', 'partial', 'complete', 'blocked'] },
    planId: stringSchema,
    planHash: stringSchema,
    completed: { type: 'integer', minimum: 0 },
    failed: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 0 },
    nextCursor: { type: ['integer', 'null'] },
    warningCodes: { type: 'array', items: stringSchema },
    updatedAt: nullableStringSchema,
    nextAction: stringSchema,
  },
  required: ['status', 'planId', 'planHash', 'completed', 'failed', 'remaining', 'nextCursor', 'warningCodes', 'updatedAt', 'nextAction'],
  additionalProperties: false,
}

const CUSTOM_DATABASE_PLAN_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    contractVersion: { type: 'integer' }, planId: stringSchema, planHash: stringSchema,
    workspaceId: stringSchema,
    source: { type: 'object', additionalProperties: true },
    name: stringSchema, icon: nullableStringSchema, color: nullableStringSchema,
    schema: { type: 'array', items: OBJECT_TYPE_FIELD_SCHEMA },
    template: { type: ['object', 'null'], additionalProperties: true },
    matches: { type: 'array', items: { type: 'object', additionalProperties: true } },
    assumptions: { type: 'array', items: stringSchema }, warnings: { type: 'array', items: stringSchema },
    operation: { type: 'object', additionalProperties: true }, requiresConfirmation: { type: 'boolean' },
    createdAt: stringSchema, expiresAt: stringSchema,
  },
  required: ['contractVersion', 'planId', 'planHash', 'workspaceId', 'source', 'name', 'icon', 'color', 'schema', 'template', 'matches', 'assumptions', 'warnings', 'operation', 'requiresConfirmation', 'createdAt', 'expiresAt'],
  additionalProperties: false,
}

const PROJECT_WORKSPACE_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: { id: stringSchema, name: stringSchema },
  required: ['id', 'name'],
  additionalProperties: false,
}

const PROJECT_IDENTITY_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: { id: stringSchema, workspaceId: stringSchema, title: stringSchema },
  required: ['id', 'workspaceId', 'title'],
  additionalProperties: false,
}

const PROJECT_AVAILABILITY_SCHEMA: JsonSchema = {
  type: 'string',
  enum: ['available', 'empty', 'encrypted_locked', 'permission_denied', 'not_found', 'unavailable', 'not_indexed', 'unsupported_type'],
}

const PROJECT_CHANGE_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: { id: stringSchema, type: stringSchema, title: nullableStringSchema, updatedAt: stringSchema },
  required: ['id', 'type', 'title', 'updatedAt'],
  additionalProperties: false,
}

const PROJECT_ACTIVITY_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: { id: stringSchema, title: nullableStringSchema, updatedAt: stringSchema },
  required: ['id', 'title', 'updatedAt'],
  additionalProperties: false,
}

const PROJECT_TASK_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: { id: stringSchema, title: stringSchema, status: nullableStringSchema, updatedAt: stringSchema },
  required: ['id', 'title', 'status', 'updatedAt'],
  additionalProperties: false,
}

const PROJECT_CITATION_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    sourceId: stringSchema,
    title: nullableStringSchema,
    deepLink: stringSchema,
    updatedAt: stringSchema,
    availability: PROJECT_AVAILABILITY_SCHEMA,
  },
  required: ['sourceId', 'title', 'deepLink', 'updatedAt', 'availability'],
  additionalProperties: false,
}

const PROJECT_RESUME_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    ...PROJECT_IDENTITY_SCHEMA.properties,
    goal: nullableStringSchema,
    status: nullableStringSchema,
    priority: nullableStringSchema,
    owner: nullableStringSchema,
    progress: { type: ['number', 'null'], minimum: 0, maximum: 100 },
    startDate: nullableStringSchema,
    dueDate: nullableStringSchema,
    brief: {
      type: 'object',
      properties: { availability: PROJECT_AVAILABILITY_SCHEMA, text: nullableStringSchema },
      required: ['availability', 'text'],
      additionalProperties: false,
    },
    tasks: {
      type: 'object',
      properties: {
        availability: PROJECT_AVAILABILITY_SCHEMA,
        groups: {
          type: 'object',
          properties: {
            todo: { type: 'array', items: PROJECT_TASK_SCHEMA },
            in_progress: { type: 'array', items: PROJECT_TASK_SCHEMA },
            blocked: { type: 'array', items: PROJECT_TASK_SCHEMA },
            done: { type: 'array', items: PROJECT_TASK_SCHEMA },
          },
          required: ['todo', 'in_progress', 'blocked', 'done'],
          additionalProperties: false,
        },
      },
      required: ['availability', 'groups'],
      additionalProperties: false,
    },
    blockers: { type: 'array', items: stringSchema },
    risks: { type: 'array', items: stringSchema },
    unresolvedDecisions: { type: 'array', items: stringSchema },
    recentActivity: { type: 'array', items: PROJECT_ACTIVITY_SCHEMA },
    nextActions: { type: 'array', items: stringSchema },
    sources: { type: 'array', items: PROJECT_CITATION_SCHEMA },
  },
  required: [
    'id', 'workspaceId', 'title', 'goal', 'status', 'priority', 'owner', 'progress', 'startDate', 'dueDate',
    'brief', 'tasks', 'blockers', 'risks', 'unresolvedDecisions', 'recentActivity', 'nextActions', 'sources',
  ],
  additionalProperties: false,
}

const PAGINATED_OBJECTS_RESULT_SCHEMA = resultSchema('objects', {
  objects: { type: 'array', items: OBJECT_SUMMARY_SCHEMA },
  next_cursor: nullableStringSchema,
  remaining: { type: 'integer', minimum: 1 },
  note: stringSchema,
}, ['objects', 'next_cursor'])

const KNOWLEDGE_HEALTH_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: [...KNOWLEDGE_HEALTH_STATUSES] },
    indexedObjectCount: { type: 'integer', minimum: 0 },
    eligibleObjectCount: { type: 'integer', minimum: 0 },
    staleObjectCount: { type: 'integer', minimum: 0 },
    lastIndexedAt: nullableStringSchema,
    semanticIndexingEnabled: { type: 'boolean' },
    localEmbeddingStatus: { type: 'string', enum: ['not_configured', 'ready', 'unavailable'] },
    recoveryActions: { type: 'array', items: { type: 'string', enum: [...KNOWLEDGE_HEALTH_RECOVERY_ACTIONS] } },
  },
  required: [
    'status',
    'indexedObjectCount',
    'eligibleObjectCount',
    'staleObjectCount',
    'lastIndexedAt',
    'semanticIndexingEnabled',
    'localEmbeddingStatus',
    'recoveryActions',
  ],
  additionalProperties: false,
}

const KNOWLEDGE_HEALTH_ADVICE_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...KNOWLEDGE_HEALTH_RECOVERY_ACTIONS] },
    message: stringSchema,
  },
  required: ['action', 'message'],
  additionalProperties: false,
}

const BACKLINK_ITEM_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    source_id: stringSchema,
    title: nullableStringSchema,
    snippet: nullableStringSchema,
    deep_link: stringSchema,
    object_type: stringSchema,
    kind: { type: 'string', enum: ['link', 'relation'] },
    encrypted: { type: 'boolean' },
  },
  required: ['source_id', 'title', 'snippet', 'deep_link'],
  additionalProperties: false,
}

const COMMENT_ITEM_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    parent_id: nullableStringSchema,
    block_id: nullableStringSchema,
    anchor_text: nullableStringSchema,
    anchor_encrypted: { type: 'boolean' },
    author: {
      type: 'object',
      properties: {
        id: nullableStringSchema,
        name: nullableStringSchema,
        email: nullableStringSchema,
        is_guest: { type: 'boolean' },
      },
      required: ['id', 'name', 'email', 'is_guest'],
      additionalProperties: false,
    },
    body: nullableStringSchema,
    encrypted: { type: 'boolean' },
    truncated: { type: 'boolean' },
    resolved: { type: 'boolean' },
    resolved_at: nullableStringSchema,
    resolved_by: {
      type: ['object', 'null'],
      properties: { id: stringSchema, name: nullableStringSchema },
      required: ['id', 'name'],
      additionalProperties: false,
    },
    created_at: stringSchema,
    updated_at: stringSchema,
  },
  required: [
    'id',
    'parent_id',
    'block_id',
    'anchor_text',
    'author',
    'body',
    'encrypted',
    'resolved',
    'resolved_at',
    'resolved_by',
    'created_at',
    'updated_at',
  ],
  additionalProperties: false,
}

const SAVED_VIEW_SUMMARY_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    name: nullableStringSchema,
    source_kind: { type: 'string', enum: ['database', 'collection'] },
    owner_object_id: stringSchema,
    owner_title: nullableStringSchema,
    mode: nullableStringSchema,
    filter_count: { type: ['integer', 'null'], minimum: 0 },
    filter_logic: { oneOf: [{ type: 'string', enum: ['and', 'or'] }, { type: 'null' }] },
    sort_count: { type: ['integer', 'null'], minimum: 0 },
    group_by: nullableStringSchema,
    visible_properties: { type: 'array', items: stringSchema },
    encrypted: { type: 'boolean' },
  },
  required: [
    'id',
    'name',
    'source_kind',
    'owner_object_id',
    'owner_title',
    'mode',
    'filter_count',
    'filter_logic',
    'sort_count',
    'group_by',
    'visible_properties',
    'encrypted',
  ],
  additionalProperties: false,
}

const SAVED_VIEW_ROW_SCHEMA: JsonObjectSchema = {
  type: 'object',
  properties: {
    id: stringSchema,
    title: nullableStringSchema,
    type: stringSchema,
    icon: nullableStringSchema,
    updated_at: nullableStringSchema,
    properties: { type: 'object', additionalProperties: stringSchema },
    encrypted_fields: { type: 'array', items: stringSchema },
  },
  required: ['id', 'title', 'type', 'icon', 'updated_at', 'properties'],
  additionalProperties: false,
}

const CURSOR_INPUT: JsonSchema = {
  type: 'string',
  description: 'Opaque pagination cursor returned as next_cursor by the previous page of this exact query',
}

const RESULT_SCHEMAS: Readonly<Record<string, JsonObjectSchema[]>> = {
  list_workspaces: [resultSchema('workspaces', {
    workspaces: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          workspaceId: stringSchema,
          alias: stringSchema,
          name: stringSchema,
          role: stringSchema,
          scopes: { type: 'array', items: stringSchema },
          grantId: stringSchema,
          expiresAt: nullableStringSchema,
        },
        required: ['workspaceId', 'alias', 'name', 'role', 'scopes', 'grantId', 'expiresAt'],
        additionalProperties: false,
      },
    },
  }, ['workspaces'])],
  search_objects: [PAGINATED_OBJECTS_RESULT_SCHEMA],
  search: [PAGINATED_OBJECTS_RESULT_SCHEMA],
  list_objects: [PAGINATED_OBJECTS_RESULT_SCHEMA],
  list_recent: [PAGINATED_OBJECTS_RESULT_SCHEMA],
  wiki_search: [resultSchema('knowledge_sources', {
    sources: { type: 'array', items: KNOWLEDGE_SOURCE_SCHEMA },
    next_cursor: nullableStringSchema,
    remaining: { type: 'integer', minimum: 1 },
    note: stringSchema,
  }, ['sources', 'next_cursor'])],
  wiki_get_page: [resultSchema('knowledge_sources', { sources: { type: 'array', items: KNOWLEDGE_SOURCE_SCHEMA } }, ['sources'])],
  wiki_related: [resultSchema('knowledge_sources', { sources: { type: 'array', items: KNOWLEDGE_SOURCE_SCHEMA } }, ['sources'])],
  wiki_recent: [resultSchema('knowledge_sources', {
    sources: { type: 'array', items: KNOWLEDGE_SOURCE_SCHEMA },
    note: stringSchema,
  }, ['sources'])],
  wiki_health: [resultSchema('knowledge_health', {
    health: KNOWLEDGE_HEALTH_SCHEMA,
    advice: { type: 'array', items: KNOWLEDGE_HEALTH_ADVICE_SCHEMA },
    summary: stringSchema,
  }, ['health', 'advice', 'summary'])],
  wiki_reindex: [resultSchema('knowledge_reindex', {
    reindexed_count: { type: 'integer', minimum: 0 },
    failed_count: { type: 'integer', minimum: 0 },
    health: KNOWLEDGE_HEALTH_SCHEMA,
    advice: { type: 'array', items: KNOWLEDGE_HEALTH_ADVICE_SCHEMA },
    summary: stringSchema,
  }, ['reindexed_count', 'failed_count', 'health', 'advice', 'summary'])],
  list_backlinks: [resultSchema('backlinks', {
    target: {
      type: 'object',
      properties: { id: stringSchema, title: nullableStringSchema, type: stringSchema },
      required: ['id', 'title', 'type'],
      additionalProperties: false,
    },
    availability: { type: 'string', enum: ['available', 'encrypted_locked', 'not_indexed', 'unsupported_type', 'permission_denied'] },
    backlinks: { type: 'array', items: BACKLINK_ITEM_SCHEMA },
    next_cursor: nullableStringSchema,
    total: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 1 },
    note: stringSchema,
  }, ['target', 'availability', 'backlinks', 'next_cursor', 'total'])],
  list_comments: [resultSchema('comments', {
    object: {
      type: 'object',
      properties: { id: stringSchema, title: nullableStringSchema, type: stringSchema },
      required: ['id', 'title', 'type'],
      additionalProperties: false,
    },
    comments: { type: 'array', items: COMMENT_ITEM_SCHEMA },
    next_cursor: nullableStringSchema,
    total: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 1 },
    note: stringSchema,
  }, ['object', 'comments', 'next_cursor', 'total'])],
  list_saved_views: [resultSchema('saved_views', {
    views: { type: 'array', items: SAVED_VIEW_SUMMARY_SCHEMA },
    next_cursor: nullableStringSchema,
    total: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 1 },
    note: stringSchema,
  }, ['views', 'next_cursor', 'total'])],
  run_saved_view: [resultSchema('saved_view_rows', {
    view: SAVED_VIEW_SUMMARY_SCHEMA,
    availability: { type: 'string', enum: ['available', 'encrypted_locked'] },
    rows: { type: 'array', items: SAVED_VIEW_ROW_SCHEMA },
    next_cursor: nullableStringSchema,
    total: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 1 },
    unevaluated_filters: { type: 'array', items: stringSchema },
    note: stringSchema,
  }, ['view', 'availability', 'rows', 'next_cursor', 'total'])],
  get_object: [resultSchema('object', {
    object: OBJECT_SUMMARY_SCHEMA,
    updated_at: stringSchema,
    availability: { type: 'string', enum: ['available', 'empty', 'encrypted_locked', 'permission_denied', 'not_found', 'unavailable'] },
    content: nullableStringSchema,
    total_chars: { type: 'integer', minimum: 0 },
    truncated: { type: 'boolean' },
    offset: { type: 'integer', minimum: 0 },
    next_offset: { type: ['integer', 'null'], minimum: 0 },
    section: stringSchema,
    fields: { type: 'array', items: { type: 'string', enum: [...GET_OBJECT_FIELDS] } },
    properties: { type: 'object', additionalProperties: stringSchema },
    computed_properties: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: {
          label: stringSchema,
          status: { const: 'unavailable' },
          code: { const: 'local_evaluation_required' },
        },
        required: ['label', 'status', 'code'],
        additionalProperties: false,
      },
    },
    computed_properties_status: { type: 'string', enum: ['complete', 'unavailable'] },
  }, [
    'object',
    'updated_at',
  ])],
  list_workspace_members: [resultSchema('members', {
    members: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: stringSchema, name: nullableStringSchema, email: stringSchema, role: stringSchema },
        required: ['id', 'name', 'email', 'role'],
        additionalProperties: false,
      },
    },
  }, ['members'])],
  list_task_lists: [resultSchema('task_lists', {
    task_lists: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: stringSchema, name: stringSchema },
        required: ['id', 'name'],
        additionalProperties: false,
      },
    },
    encrypted_lists: { type: 'integer', minimum: 1 },
    note: stringSchema,
  }, ['task_lists'])],
  list_task_statuses: [resultSchema('task_statuses', {
    statuses: { type: 'array', items: stringSchema },
    status_definitions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: stringSchema, group: { type: 'string', enum: ['todo', 'inProgress', 'done'] } },
        required: ['id', 'group'],
        additionalProperties: false,
      },
    },
    source: { type: 'string', enum: ['workspace', 'builtin', 'encrypted', 'unsupported'] },
    note: stringSchema,
  }, ['statuses', 'status_definitions', 'source'])],
  list_tasks: [resultSchema('tasks', {
    tasks: {
      type: 'array',
      items: { type: 'object', properties: TASK_ROW_PROPERTIES, required: TASK_ROW_REQUIRED, additionalProperties: false },
    },
    next_cursor: nullableStringSchema,
    total: { type: 'integer', minimum: 0 },
    remaining: { type: 'integer', minimum: 1 },
    note: stringSchema,
  }, ['tasks', 'next_cursor', 'total'])],
  get_task: [resultSchema('task', {
    task: {
      type: 'object',
      properties: {
        ...TASK_ROW_PROPERTIES,
        description: nullableStringSchema,
        recurrence: nullableStringSchema,
        next_occurrence: {
          type: ['object', 'null'],
          properties: { id: stringSchema, due_date: nullableStringSchema },
          required: ['id', 'due_date'],
          additionalProperties: false,
        },
      },
      required: [...TASK_ROW_REQUIRED, 'description', 'recurrence', 'next_occurrence'],
      additionalProperties: false,
    },
  }, ['task'])],
  list_week_plan: [resultSchema('week_plan', { plan: WEEK_PLAN_SCHEMA }, ['plan'])],
  schedule_task_block: [resultSchema('scheduled_task_block', {
    id: stringSchema,
    title: nullableStringSchema,
    due_date: stringSchema,
    mode: stringSchema,
  }, ['id', 'title', 'due_date', 'mode'])],
  read_canvas: [resultSchema('canvas', { canvas: CANVAS_SCHEMA }, ['canvas'])],
  create_canvas: [resultSchema('canvas_created', {
    id: stringSchema,
    title: stringSchema,
    card_ids: { type: 'array', items: stringSchema },
    edge_ids: { type: 'array', items: stringSchema },
    frame_ids: { type: 'array', items: stringSchema },
  }, ['id', 'title', 'card_ids', 'edge_ids', 'frame_ids'])],
  get_artifact_capabilities: [resultSchema('artifact_capabilities', {
    workspaceId: stringSchema,
    supported: { type: 'boolean' },
    e2eeBlocked: { type: 'boolean' },
    tiers: { type: 'array', items: stringSchema },
    themeModes: { type: 'array', items: stringSchema },
    runtimeLibs: { type: 'array', items: stringSchema },
    maxFrames: { type: 'integer', minimum: 1 },
    themeTokens: { type: 'array', items: stringSchema },
    presentationLayouts: { type: 'array', items: stringSchema },
    presentationThemes: { type: 'array', items: stringSchema },
    assetUriScheme: stringSchema,
    scopes: { type: 'array', items: stringSchema },
  }, [
    'workspaceId', 'supported', 'e2eeBlocked', 'tiers', 'themeModes', 'runtimeLibs',
    'maxFrames', 'themeTokens', 'presentationLayouts', 'presentationThemes', 'assetUriScheme', 'scopes',
  ])],
  create_artifact: [resultSchema('artifact_created', {
    id: stringSchema,
    title: stringSchema,
    tier: { type: 'string', enum: [...ARTIFACT_TIERS] },
    kind: stringSchema,
    themeMode: { type: 'string', enum: [...ARTIFACT_THEME_MODES] },
    frame_ids: { type: 'array', items: stringSchema },
  }, ['id', 'title', 'tier', 'kind', 'themeMode', 'frame_ids'])],
  update_artifact: [
    resultSchema('artifact_updated', {
      id: stringSchema,
      title: stringSchema,
      tier: { type: 'string', enum: [...ARTIFACT_TIERS] },
      frame_ids: { type: 'array', items: stringSchema },
      changed_fields: { type: 'array', items: stringSchema },
    }, ['id', 'title', 'tier', 'frame_ids', 'changed_fields']),
    resultSchema('no_op', { message: stringSchema }, ['message']),
  ],
  create_presentation: [resultSchema('presentation_created', {
    id: stringSchema,
    title: stringSchema,
    theme: { type: 'string', enum: [...PRESENTATION_THEMES] },
    slide_ids: { type: 'array', items: stringSchema },
  }, ['id', 'title', 'theme', 'slide_ids'])],
  update_presentation: [resultSchema('presentation_updated', {
    id: stringSchema,
    title: stringSchema,
    theme: { type: 'string', enum: [...PRESENTATION_THEMES] },
    slide_ids: { type: 'array', items: stringSchema },
    applied: { type: 'array', items: stringSchema },
  }, ['id', 'title', 'theme', 'slide_ids', 'applied'])],
  get_mcp_tool_coverage: [resultSchema('mcp_tool_coverage', { audit: COVERAGE_AUDIT_SCHEMA }, ['audit'])],
  get_mcp_workflow_recipes: [resultSchema('mcp_workflow_recipes', { recipes: { type: 'array', items: WORKFLOW_RECIPE_SCHEMA } }, ['recipes'])],
  list_object_types: [resultSchema('object_types', { object_types: { type: 'array', items: OBJECT_TYPE_SCHEMA } }, ['object_types'])],
  get_custom_database_recipes: [resultSchema('custom_database_recipes', { recipes: { type: 'array', items: { type: 'object', additionalProperties: true } } }, ['recipes'])],
  plan_custom_database: [resultSchema('custom_database_plan', { plan: CUSTOM_DATABASE_PLAN_SCHEMA, summary: stringSchema }, ['plan', 'summary'])],
  apply_custom_database_plan: [resultSchema('custom_database_applied', {
    outcome: { type: 'string', enum: ['created', 'updated', 'reused'] },
    object_type: OBJECT_TYPE_SCHEMA, template_id: nullableStringSchema, plan_id: stringSchema, plan_hash: stringSchema,
  }, ['outcome', 'object_type', 'template_id', 'plan_id', 'plan_hash'])],
  update_object_type: [resultSchema('object_type_updated', { object_type: OBJECT_TYPE_SCHEMA }, ['object_type'])],
  list_templates: [resultSchema('templates', { templates: { type: 'array', items: TEMPLATE_SUMMARY_SCHEMA } }, ['templates'])],
  create_template: [resultSchema('template_created', { template: TEMPLATE_SUMMARY_SCHEMA }, ['template'])],
  create_from_template: [resultSchema('template_instantiated', { template_id: stringSchema, object_id: stringSchema }, ['template_id', 'object_id'])],
  analyze_obsidian_vault: [resultSchema('obsidian_import_plan', { plan: { type: 'object', additionalProperties: true } }, ['plan'])],
  get_obsidian_import_plan: [resultSchema('obsidian_import_plan_page', { page: { type: 'object', additionalProperties: true } }, ['page'])],
  import_obsidian_vault: [
    resultSchema('obsidian_import_confirmation_required', {
      plan_id: stringSchema,
      plan_hash: stringSchema,
      preview: OBSIDIAN_CONSENT_PREVIEW_SCHEMA,
    }, ['plan_id', 'plan_hash', 'preview']),
    resultSchema('obsidian_import_batch', {
      result: OBSIDIAN_IMPORT_BATCH_SCHEMA,
    }, ['result']),
    resultSchema('no_op', { message: stringSchema }, ['message']),
  ],
  get_obsidian_import_status: [resultSchema('obsidian_import_status', {
    status: OBSIDIAN_IMPORT_STATUS_SCHEMA,
  }, ['status'])],
  get_project_context: [
    resultSchema('project_context', {
      status: { const: 'ok' },
      workspace: PROJECT_WORKSPACE_SCHEMA,
      project: PROJECT_RESUME_SCHEMA,
      asOf: stringSchema,
      cursor: nullableStringSchema,
    }, ['status', 'workspace', 'project', 'asOf', 'cursor']),
    resultSchema('project_context', {
      status: { const: 'ambiguous' },
      workspace: PROJECT_WORKSPACE_SCHEMA,
      candidates: { type: 'array', items: PROJECT_IDENTITY_SCHEMA },
      asOf: stringSchema,
    }, ['status', 'workspace', 'candidates', 'asOf']),
    resultSchema('project_context', {
      status: { const: 'not_found' },
      workspace: PROJECT_WORKSPACE_SCHEMA,
      asOf: stringSchema,
    }, ['status', 'workspace', 'asOf']),
  ],
  list_project_changes: [
    resultSchema('project_changes', {
      status: { const: 'ok' },
      workspace: PROJECT_WORKSPACE_SCHEMA,
      project: PROJECT_IDENTITY_SCHEMA,
      asOf: stringSchema,
      items: { type: 'array', items: PROJECT_CHANGE_SCHEMA },
      nextCursor: nullableStringSchema,
      hasMore: { type: 'boolean' },
    }, ['status', 'workspace', 'project', 'asOf', 'items', 'nextCursor', 'hasMore']),
    resultSchema('project_changes', {
      status: { const: 'not_found' },
      workspace: PROJECT_WORKSPACE_SCHEMA,
      asOf: stringSchema,
    }, ['status', 'workspace', 'asOf']),
  ],
  create_object: [resultSchema('created', { id: stringSchema, title: stringSchema }, ['id', 'title'])],
  create_task: [resultSchema('task_created', {
    id: stringSchema,
    title: stringSchema,
    status: nullableStringSchema,
    task_list_name: nullableStringSchema,
  }, ['id', 'title', 'status', 'task_list_name'])],
  quick_add_task: [
    resultSchema('task_quick_added', {
      id: stringSchema,
      title: stringSchema,
      status: nullableStringSchema,
      task_list_name: nullableStringSchema,
      parsed: QUICK_ADD_PARSED_SCHEMA,
      note: stringSchema,
    }, ['id', 'title', 'status', 'task_list_name', 'parsed']),
    resultSchema('quick_add_preview', {
      parsed: QUICK_ADD_PARSED_SCHEMA,
      note: stringSchema,
    }, ['parsed']),
  ],
  create_tasks: [resultSchema('tasks_created', {
    written: { type: 'boolean' },
    created_count: { type: 'integer', minimum: 0 },
    error_count: { type: 'integer', minimum: 0 },
    results: { type: 'array', items: TASK_BATCH_ITEM_RESULT_SCHEMA },
  }, ['written', 'created_count', 'error_count', 'results'])],
  update_task: [resultSchema('task_updated', {
    id: stringSchema,
    title: stringSchema,
    changed_fields: { type: 'array', items: stringSchema },
    next_occurrence: {
      type: 'object',
      properties: { id: stringSchema, due_date: stringSchema, created: { type: 'boolean' } },
      required: ['id', 'due_date', 'created'],
      additionalProperties: false,
    },
    note: stringSchema,
  }, ['id', 'title', 'changed_fields'])],
  update_object_title: [resultSchema('updated', { id: stringSchema, title: stringSchema }, ['id', 'title'])],
  update_object: [
    resultSchema('object_updated', { id: stringSchema, changed_fields: { type: 'array', items: stringSchema } }, ['id', 'changed_fields']),
    resultSchema('no_op', { message: stringSchema }, ['message']),
    DRY_RUN_SCHEMA,
  ],
  set_content: [resultSchema('content_set', { id: stringSchema }, ['id']), DRY_RUN_SCHEMA],
  append_block: [resultSchema('content_appended', { id: stringSchema }, ['id'])],
  append_to_daily_note: [resultSchema('daily_note_appended', {
    id: stringSchema,
    date: stringSchema,
    object_type: stringSchema,
    created: { type: 'boolean' },
  }, ['id', 'date', 'object_type', 'created'])],
  set_property: [resultSchema('property_set', {
    objectId: stringSchema,
    key: stringSchema,
    value: stringSchema,
  }, ['objectId', 'key', 'value'])],
  delete_object: [resultSchema('deleted', { id: stringSchema }, ['id'])],
  restore_object: [resultSchema('restored', { id: stringSchema, changed: { type: 'boolean' } }, ['id', 'changed'])],
}

const NON_IDEMPOTENT_TOOLS = new Set([
  'schedule_task_block', 'create_object', 'create_task', 'quick_add_task', 'create_tasks', 'append_block', 'append_to_daily_note',
  'create_template', 'create_from_template', 'import_obsidian_vault',
  'create_artifact', 'create_presentation', 'update_presentation', 'create_canvas',
])
/**
 * Tools that may replace or remove what is already there (#51). Clients use
 * `destructiveHint` to decide when to ask the person first. `delete_object` is a
 * reversible soft delete, but it still takes the object out of view, so it stays
 * here (docs/tools.md). Additive-only tools (`update_object_type`,
 * `apply_custom_database_plan`, `import_obsidian_vault`, creates, appends and
 * restores) are not destructive.
 */
const DESTRUCTIVE_TOOLS = new Set([
  'delete_object', 'set_content', 'update_object', 'update_object_title', 'set_property', 'update_task', 'schedule_task_block',
  // A reused template or object ID rewrites its content and properties; a type update can rename it or clear its icon or colour.
  'create_template', 'create_from_template', 'update_object_type', 'apply_custom_database_plan',
  'update_artifact', 'update_presentation',
])
const WORKSPACE_SELECTOR_FREE_TOOLS = new Set(['list_workspaces', 'get_mcp_tool_coverage', 'get_mcp_workflow_recipes', 'get_custom_database_recipes'])

type McpToolDeclaration = Omit<McpToolDefinition, 'title' | 'outputSchema' | 'annotations'>

const TOOL_DEFINITIONS: McpToolDeclaration[] = [
  {
    name: 'list_workspaces',
    description: 'List only the Aurora workspaces granted to this MCP credential.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'search_objects',
    description: 'Search for objects (pages, notes, tasks, etc.) in the workspace by title keyword. Supports cursor pagination via next_cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword to search for in object titles' },
        type: { type: 'string', description: 'Optional object type filter (page, note, task, etc.)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results to return (default 10, max 50)' },
        cursor: CURSOR_INPUT,
      },
      required: ['query'],
    },
  },
  {
    name: 'search',
    description: 'Deprecated: alias for search_objects, scheduled for removal in the next minor release. Use search_objects instead. Search workspace objects by title keyword. Supports cursor pagination via next_cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword to search for in object titles' },
        type: { type: 'string', description: 'Optional object type filter (page, note, task, etc.)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results to return (default 10, max 50)' },
        cursor: CURSOR_INPUT,
      },
      required: ['query'],
    },
  },
  {
    name: 'list_objects',
    description: 'List objects in the workspace, optionally filtered by type. Supports stable cursor pagination via next_cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Optional object type to filter by' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results to return (default 20)' },
        cursor: CURSOR_INPUT,
      },
    },
  },
  {
    name: 'list_recent',
    description: 'List the most recently updated objects in the workspace. Supports stable cursor pagination via next_cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Optional object type to filter by' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results to return (default 20)' },
        cursor: CURSOR_INPUT,
      },
    },
  },
  {
    name: 'wiki_search',
    description: 'Search workspace knowledge and return citation-ready sources. Supports cursor pagination via next_cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to run against workspace knowledge' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results to return (default 20, max 50)' },
        cursor: CURSOR_INPUT,
      },
      required: ['query'],
    },
  },
  {
    name: 'wiki_get_page',
    description: 'Read one object as a wiki source and optionally include full text.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        includeFullText: { type: 'boolean', description: 'Include the full readable text payload when available' },
      },
      required: ['id'],
    },
  },
  {
    name: 'wiki_related',
    description: 'Find related workspace sources for an object.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum results to return (default 6, max 10)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'wiki_recent',
    description: 'List recently updated readable workspace sources.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum results to return (default 6, max 10)' },
      },
    },
  },
  {
    name: 'wiki_health',
    description: 'Inspect workspace knowledge-index health (status, indexed/eligible/stale counts, embedding state) and plain-language recovery advice.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wiki_reindex',
    description: 'Repair stale or unindexed workspace knowledge documents (up to 25 per call) and return the reindexed count with refreshed health. Safe to repeat.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_backlinks',
    description: 'List readable workspace objects that link to a target object, with a short snippet around each link. Supports cursor pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Target object ID to find backlinks for' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum backlinks per page (default 20, max 50)' },
        cursor: CURSOR_INPUT,
        max_snippet_chars: { type: 'integer', minimum: 20, maximum: 500, description: 'Maximum characters per backlink snippet (default 120, max 500)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_comments',
    description: 'List comments on an object with author, timestamps, resolution state, and anchored block text. Encrypted comment bodies are flagged and never shown. Supports cursor pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Object ID whose comments to list' },
        include_resolved: { type: 'boolean', description: 'Include resolved comment threads (default true)' },
        block_id: { type: 'string', description: 'Optional block ID to filter comments anchored to one block' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum comments per page (default 20, max 50)' },
        cursor: CURSOR_INPUT,
        max_body_chars: { type: 'integer', minimum: 50, maximum: 10000, description: 'Maximum characters per comment body (default 2000, max 10000)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_saved_views',
    description: 'List saved views configured on database and collection objects in the workspace. Encrypted view configs are flagged, not exposed. Supports cursor pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        source_kind: { type: 'string', enum: ['database', 'collection'], description: 'Optional filter: database or collection' },
        owner_object_id: { type: 'string', description: 'Optional database or collection object ID to inspect' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum saved views per page (default 20, max 50)' },
        cursor: CURSOR_INPUT,
      },
    },
  },
  {
    name: 'run_saved_view',
    description: 'Execute a saved database or collection view query (filters, relative dates, sorts) and return bounded matching rows with cursor pagination. Encrypted values are flagged, not shown.',
    inputSchema: {
      type: 'object',
      properties: {
        view_id: { type: 'string', description: 'Saved view ID returned by list_saved_views' },
        owner_object_id: { type: 'string', description: 'Optional database or collection object ID (selects its default view if view_id and name are omitted)' },
        name: { type: 'string', description: 'Optional saved view name (case-insensitive)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum rows per page (default 20, max 50)' },
        cursor: CURSOR_INPUT,
        max_value_chars: { type: 'integer', minimum: 20, maximum: 10000, description: 'Maximum characters per property value (default 500, max 10000)' },
      },
    },
  },
  {
    name: 'get_object',
    description: 'Get metadata, properties, and/or bounded content of a specific object by ID. Supports max_chars, offset, section heading selection, and field filtering. Use format: "markdown" to preserve supported formatting.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        format: { type: 'string', enum: ['text', 'markdown'], description: 'Output format for content: "text" (default, plain text) or "markdown".' },
        max_chars: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_GET_OBJECT_MAX_CHARS,
          description: `Maximum content characters to return (default ${DEFAULT_GET_OBJECT_MAX_CHARS}, max ${MAX_GET_OBJECT_MAX_CHARS})`,
        },
        offset: {
          type: 'integer',
          minimum: 0,
          maximum: MAX_GET_OBJECT_OFFSET,
          description: 'Character offset into the content (or selected section) to resume reading from (default 0)',
        },
        section: {
          type: 'string',
          description: 'Optional heading title to extract just that section before applying offset and max_chars',
        },
        fields: {
          type: 'array',
          items: { type: 'string', enum: [...GET_OBJECT_FIELDS] },
          minItems: 1,
          description: 'Optional subset of fields to fetch and return: metadata, properties, content (default: all three)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_workspace_members',
    description: 'List workspace members with their roles.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_task_lists',
    description: 'List the task lists in the workspace (id and name). Lists whose names are end-to-end encrypted are counted but cannot be named.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_task_statuses',
    description: "List the workspace's task statuses in board order, each with its group (todo, inProgress or done). A task is complete when its status is in the done group. Falls back to Aurora's built-ins (Backlog, Todo, In Progress, Done) when the workspace's own statuses cannot be read.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_tasks',
    description: "List tasks with their status, due date, priority, task list, assignees and labels in one call. Completed tasks (a status in the done group) are left out unless include_completed is true or the filter asks for a done status. Searches the 500 most recently updated tasks. End-to-end encrypted values are not shown and are named in encrypted_fields.",
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Only tasks with this status (from list_task_statuses).' },
        status_group: { type: 'string', enum: ['todo', 'inProgress', 'done'], description: 'Only tasks whose status is in this group.' },
        task_list: { type: 'string', description: 'Only tasks in this task list (name or id). A name two lists share is refused; a list whose name is encrypted is matched by its exact id only.' },
        assignee: { type: 'string', description: 'Only tasks assigned to this member (id, name or email), or "me". A name two members share is refused; pass the email or id. "me" needs a user session: with an MCP client credential, pass your own name, email or id.' },
        label: { type: 'string', description: 'Only tasks with this label (case-insensitive).' },
        due_before: { type: 'string', description: 'Only tasks due on or before this date (YYYY-MM-DD).' },
        due_after: { type: 'string', description: 'Only tasks due on or after this date (YYYY-MM-DD).' },
        overdue: { type: 'boolean', description: 'true: only incomplete tasks due before today. false: leave those out.' },
        has_due_date: { type: 'boolean', description: 'true: only tasks with a due date. false: only tasks without one.' },
        recurring: { type: 'boolean', description: 'true: only repeating tasks, a completed one included. false: only one-off tasks. A task whose recurrence is hidden by encryption matches neither.' },
        include_completed: { type: 'boolean', description: 'Include completed tasks. Defaults to false.' },
        sort: { type: 'string', enum: ['due_date', 'updated_at', 'priority'], description: 'due_date (soonest first, default), updated_at (newest first) or priority (Urgent first).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Tasks per page. Defaults to 25, max 100.' },
        cursor: { type: 'string', description: 'next_cursor from the previous page of the same query.' },
      },
    },
  },
  {
    name: 'get_task',
    description: 'Get one task with all its fields: status and its group, due date, priority, task list, assignees with names, labels, description, recurrence rule and the date of its next occurrence.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The task object ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_week_plan',
    description: 'Return the Aurora Week Planning view for a Monday-start week, including scheduled and optionally unscheduled tasks. Tasks are capped at the 500 most recently updated.',
    inputSchema: {
      type: 'object',
      properties: {
        anchor_date: { type: 'string', description: 'Date inside the requested week, formatted YYYY-MM-DD. Defaults to today.' },
        include_unscheduled: { type: 'boolean', description: 'Include incomplete tasks without a due date. Defaults to true.' },
        unscheduled_limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum unscheduled tasks to return. Defaults to 12, max 50.' },
      },
    },
  },
  {
    name: 'schedule_task_block',
    description: 'Schedule an existing task into Week Planning or create a task-backed time block.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: 'schedule_existing_task or create_time_block' },
        task_id: { type: 'string', description: 'Existing task object ID when mode is schedule_existing_task' },
        title: { type: 'string', description: 'Time-block title when mode is create_time_block' },
        date: { type: 'string', description: 'Target date formatted YYYY-MM-DD' },
        start_time: { type: 'string', description: 'Optional start time formatted HH:mm' },
        duration_minutes: { type: 'number', description: 'Time-block duration in minutes. Defaults to 30.' },
      },
      required: ['mode', 'date'],
    },
  },
  {
    name: 'read_canvas',
    description: 'Read a Canvas object structure, including cards/nodes and edges/links, without modifying the canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Canvas object ID' },
        include_text: { type: 'boolean', description: 'Include card text when available. Defaults to true.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_mcp_tool_coverage',
    description: 'Return Aurora MCP tool coverage areas, implemented tools, and prioritized gaps.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_mcp_workflow_recipes',
    description: 'Return documented agent workflow recipes and the MCP tools/scopes they use.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_project_context',
    description: 'Resume planning work with a bounded project packet containing tasks, blockers, next actions, and citations.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'Exact project object ID; cannot be combined with query' },
        query: { type: 'string', description: 'Project title query; cannot be combined with project_id' },
        activity_days: { type: 'integer', minimum: 1, maximum: 90, description: 'Recent activity window in days (default 14)' },
        task_limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum project tasks (default 20)' },
        source_limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Maximum citation sources (default 10)' },
      },
      oneOf: [
        { type: 'object', properties: { project_id: stringSchema }, required: ['project_id'] },
        { type: 'object', properties: { query: stringSchema }, required: ['query'] },
      ],
    },
  },
  {
    name: 'list_project_changes',
    description: 'List bounded project changes after an opaque cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'Exact project object ID' },
        cursor: { type: 'string', description: 'Opaque cursor returned by project context or a previous change page' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum changes to return (default 50)' },
      },
      required: ['project_id', 'cursor'],
    },
  },
  {
    name: 'list_object_types',
    description: 'List existing custom object types and bounded schemas in a granted workspace. Use before planning a custom database.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_custom_database_recipes',
    description: 'List editable starter recipes for contacts, interests, equipment, subscriptions, and expenses. This is local and read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'plan_custom_database',
    description: 'Create a read-only, expiring custom-database plan after checking existing types. Prefer a recipe when it fits; otherwise provide a name and schema.',
    inputSchema: {
      type: 'object',
      properties: {
        recipe_id: { type: 'string', enum: ['contacts', 'interests', 'equipment', 'subscriptions', 'expenses'], description: 'Optional starter recipe' },
        name: { type: 'string', description: 'Object type name; defaults to the selected recipe name' },
        icon: { type: ['string', 'null'], description: 'Optional icon override or null' },
        color: { type: ['string', 'null'], description: 'Optional color override or null' },
        schema: { type: 'array', items: OBJECT_TYPE_FIELD_SCHEMA, description: 'Free-form or edited recipe schema, maximum 64 fields' },
        template: { type: ['object', 'null'], additionalProperties: true, description: 'Optional starter template with title, body, icon, and defaults' },
        assumptions: { type: 'array', items: stringSchema, description: 'Bounded assumptions to show for approval' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'apply_custom_database_plan',
    description: 'Apply the exact current custom-database plan after user approval. Requires the plan ID and hash returned by plan_custom_database.',
    inputSchema: {
      type: 'object',
      properties: { plan_id: stringSchema, plan_hash: stringSchema },
      required: ['plan_id', 'plan_hash'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_object_type',
    description: 'Apply an additive-only update to a custom object type. Existing fields, value types, requiredness, storage, sensitivity, relation targets, and select options cannot be removed or tightened.',
    inputSchema: {
      type: 'object',
      properties: {
        id: stringSchema,
        name: stringSchema,
        icon: { type: ['string', 'null'] },
        color: { type: ['string', 'null'] },
        schema: { type: 'array', items: OBJECT_TYPE_FIELD_SCHEMA },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_templates',
    description: 'List reusable templates in a granted workspace, optionally filtered by object type.',
    inputSchema: {
      type: 'object', properties: { type: stringSchema }, additionalProperties: false,
    },
  },
  {
    name: 'create_template',
    description: 'Create a reusable template with optional body content and schema-declared property defaults.',
    inputSchema: {
      type: 'object',
      properties: {
        object_id: { type: 'string', description: 'Optional planned 15-character object ID for idempotent workflows' },
        type: stringSchema, title: stringSchema, icon: { type: ['string', 'null'] }, body: stringSchema,
        defaults: {
          type: 'array',
          items: {
            type: 'object',
            properties: { key: stringSchema, value_type: stringSchema, value: {} },
            required: ['key', 'value_type', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['type', 'title'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_from_template',
    description: 'Create a normal object from a workspace template, copying validated content and schema-declared default properties.',
    inputSchema: {
      type: 'object',
      properties: {
        template_id: stringSchema,
        object_id: { type: 'string', description: 'Optional planned 15-character object ID for resume-safe workflows' },
      },
      required: ['template_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'analyze_obsidian_vault',
    description: 'Read the single locally authorized Obsidian vault, infer a reviewable destination plan, and perform zero AuroraCloud writes. Raw note bodies are not returned.',
    inputSchema: {
      type: 'object',
      properties: {
        hierarchy_policy: { type: 'string', enum: ['spaces', 'parents', 'flatten'] },
        collision_policy: { type: 'string', enum: ['rename', 'skip', 'fail'] },
        attachment_policy: { type: 'string', enum: ['referenced', 'skip'] },
        unsupported_policy: { type: 'string', enum: ['preserve', 'skip'] },
        adjustments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              group_id: stringSchema,
              action: { type: 'string', enum: ['accept', 'rename', 'reject', 'merge', 'split'] },
              name: stringSchema,
              merge_with_group_id: stringSchema,
              split_by: { type: 'string', enum: ['folder', 'explicit_type', 'property_signature'] },
            },
            required: ['group_id', 'action'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_obsidian_import_plan',
    description: 'Read a bounded page of an existing Obsidian import plan without rescanning or writing.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: stringSchema,
        section: { type: 'string', enum: ['groups', 'entries', 'warnings'] },
        page: { type: 'integer', minimum: 1, maximum: 10000 },
        per_page: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['plan_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'import_obsidian_vault',
    description: 'After the user reviews an exact Obsidian plan, request explicit consent and import one additive, resumable batch. The source vault is never modified.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: stringSchema,
        plan_hash: stringSchema,
        confirmed: { type: 'boolean', description: 'Compatibility confirmation for clients without MCP form elicitation; only set true after a later explicit user acceptance.' },
        batch_size: { type: 'integer', minimum: 1, maximum: 100, description: 'Entries to process in this call (default 50, maximum 100).' },
      },
      required: ['plan_id', 'plan_hash'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_obsidian_import_status',
    description: 'Read content-free progress and warning codes for an in-process Obsidian import plan.',
    inputSchema: {
      type: 'object',
      properties: { plan_id: stringSchema },
      required: ['plan_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_artifact_capabilities',
    description: 'Read a workspace\'s ADR-46 artifact, presentation, theme-token, and E2EE authoring capabilities without making any writes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'create_artifact',
    description: 'Create an Aurora artifact object (static-design infographic/poster/card with zero scripts, or running-design zero-egress interactive tool). Read aurora://guides/artifacts or get_artifact_capabilities first. Refused on E2EE workspaces.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title for the artifact object' },
        tier: { type: 'string', enum: [...ARTIFACT_TIERS], description: 'static-design (default, zero scripts) or running-design (interactive sandbox with window.aurora)' },
        kind: { type: 'string', description: 'Freeform artifact kind (e.g. infographic, poster, dashboard, calculator, tracker)' },
        theme_mode: { type: 'string', enum: [...ARTIFACT_THEME_MODES], description: 'aurora (default, inherits host theme tokens) or fixed (custom palette)' },
        css: { type: 'string', description: 'Shared CSS stylesheet across frames (no external @import or remote URLs)' },
        frames: {
          type: 'array',
          description: 'One or more HTML frames (1-20)',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              title: stringSchema,
              html: stringSchema,
              viewport: {
                type: 'object',
                properties: { width: { type: 'number' }, height: { type: 'number' } },
                required: ['width', 'height'],
                additionalProperties: false,
              },
            },
            required: ['html'],
            additionalProperties: false,
          },
        },
        script: { type: 'string', description: 'JavaScript for running-design artifacts only (uses window.aurora.state/saveState/data/onData and optional window.AuroraCharts)' },
        runtime_libs: { type: 'array', items: { type: 'string', enum: [...ARTIFACT_RUNTIME_LIBS] }, description: 'Host-bundled offline libraries (e.g. ["charts"])' },
        data_bindings: { type: 'object', additionalProperties: true, description: 'Optional read-only local query bindings evaluated by the Aurora host' },
        saved_state: { type: 'object', additionalProperties: true, description: 'Optional initial plain-object state (max 64 KiB)' },
        asset_ids: { type: 'array', items: stringSchema, description: 'Optional list of aurora-asset:// IDs referenced by the artifact' },
      },
      required: ['title', 'frames'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_artifact',
    description: 'Atomically patch an existing Aurora artifact\'s title, tier, styles, script, frames (replace, upsert_frames, or remove_frame_ids), runtime libraries, bindings, or state. Supports expected_updated_at revision guard.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The artifact object ID' },
        title: { type: 'string', description: 'Optional new title' },
        tier: { type: 'string', enum: [...ARTIFACT_TIERS] },
        kind: stringSchema,
        theme_mode: { type: 'string', enum: [...ARTIFACT_THEME_MODES] },
        css: stringSchema,
        script: { type: ['string', 'null'], description: 'New script for running-design, or null/empty string to clear' },
        frames: {
          type: 'array',
          description: 'Replace the full frames array (1-20 frames)',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              title: stringSchema,
              html: stringSchema,
              viewport: {
                type: 'object',
                properties: { width: { type: 'number' }, height: { type: 'number' } },
                required: ['width', 'height'],
                additionalProperties: false,
              },
            },
            required: ['html'],
            additionalProperties: false,
          },
        },
        upsert_frames: {
          type: 'array',
          description: 'Update frames matching id in-place or append new frames',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              title: stringSchema,
              html: stringSchema,
              viewport: {
                type: 'object',
                properties: { width: { type: 'number' }, height: { type: 'number' } },
                required: ['width', 'height'],
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
        },
        remove_frame_ids: { type: 'array', items: stringSchema, description: 'Frame IDs to remove (at least one frame must remain)' },
        runtime_libs: { type: 'array', items: { type: 'string', enum: [...ARTIFACT_RUNTIME_LIBS] } },
        data_bindings: { type: ['object', 'null'], additionalProperties: true },
        saved_state: { type: ['object', 'null'], additionalProperties: true },
        asset_ids: { type: ['array', 'null'], items: stringSchema },
        expected_updated_at: EXPECTED_UPDATED_AT_INPUT,
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_presentation',
    description: 'Create an Aurora presentation deck supporting all 14 visual-craft slide layouts (title, title-bullets, title-body, two-columns, image, quote, section, chart, table, diagram, kpi-grid, timeline, split-image, custom-html) and 4 themes. Refused on E2EE workspaces.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title for the presentation object' },
        theme: { type: 'string', enum: [...PRESENTATION_THEMES], description: 'Presentation theme (default: aurora)' },
        autoplay: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
            seconds_per_slide: { type: 'integer', minimum: 2, maximum: 300 },
            loop: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        slides: {
          type: 'array',
          description: 'Ordered slide definitions (1-100 slides)',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              layout: { type: 'string', enum: [...PRESENTATION_LAYOUTS] },
              title: stringSchema,
              subtitle: stringSchema,
              body: stringSchema,
              bullets: { type: 'array', items: stringSchema },
              left: { type: 'object', additionalProperties: true },
              right: { type: 'object', additionalProperties: true },
              image: { type: 'object', additionalProperties: true },
              chart: { type: 'object', additionalProperties: true },
              table: { type: 'object', additionalProperties: true },
              diagram: { type: 'object', additionalProperties: true },
              kpis: { type: 'array', items: { type: 'object', additionalProperties: true } },
              timeline: { type: 'array', items: { type: 'object', additionalProperties: true } },
              customHtml: { type: 'object', additionalProperties: true },
              notes: stringSchema,
            },
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'slides'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_presentation',
    description: 'Apply atomic per-slide or theme operations (set_theme, set_autoplay, add_slide, update_slide, remove_slide, move_slide) to an existing Aurora presentation. Supports expected_updated_at revision guard.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The presentation object ID' },
        title: { type: 'string', description: 'Optional new deck title' },
        operations: {
          type: 'array',
          description: 'Atomic batch of operations; fails completely if any operation is invalid',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['set_theme', 'set_autoplay', 'add_slide', 'update_slide', 'remove_slide', 'move_slide'] },
              theme: { type: 'string', enum: [...PRESENTATION_THEMES] },
              enabled: { type: 'boolean' },
              seconds_per_slide: { type: 'integer', minimum: 2, maximum: 300 },
              loop: { type: 'boolean' },
              slide_id: stringSchema,
              position: { type: 'integer', minimum: 0, maximum: 100 },
              slide: { type: 'object', additionalProperties: true },
            },
            required: ['op'],
            additionalProperties: false,
          },
        },
        expected_updated_at: EXPECTED_UPDATED_AT_INPUT,
      },
      required: ['id', 'operations'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_canvas',
    description: 'Create an Aurora canvas board with cards (text, object, image), connecting edges, and grouping frames. Omitting card x/y coordinates applies a clean automatic grid layout; frames referencing cardIds auto-fit around those cards.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title for the canvas board' },
        cards: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              type: { type: 'string', enum: ['text', 'object', 'image'] },
              x: { type: 'number' },
              y: { type: 'number' },
              w: { type: 'number' },
              h: { type: 'number' },
              text: stringSchema,
              color: stringSchema,
              objectId: stringSchema,
              objectTitle: stringSchema,
              src: stringSchema,
            },
            additionalProperties: false,
          },
        },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              fromCard: stringSchema,
              toCard: stringSchema,
              fromSide: stringSchema,
              toSide: stringSchema,
              label: stringSchema,
              color: stringSchema,
              style: stringSchema,
              arrowMode: stringSchema,
              strokeWidth: { type: 'number' },
            },
            required: ['fromCard', 'toCard'],
            additionalProperties: false,
          },
        },
        frames: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: stringSchema,
              title: stringSchema,
              x: { type: 'number' },
              y: { type: 'number' },
              w: { type: 'number' },
              h: { type: 'number' },
              color: stringSchema,
              cardIds: { type: 'array', items: stringSchema },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_object',
    description: 'Create a new non-task object (page, note, bookmark, etc.) in the workspace. Use create_task for tasks. Internal types (task_list, workspace_config) and retired Research Studio types (research_*) are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Object type: page, note, bookmark, etc.' },
        title: { type: 'string', description: 'Title for the new object' },
      },
      required: ['type', 'title'],
    },
  },
  {
    name: 'create_task',
    description: 'Create a new task in the workspace with full task fields. Assignees can be names, emails, or user IDs. Task list can be a name or ID.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title' },
        status: { type: 'string', description: 'Task status from list_task_statuses (e.g. Todo, In Progress, Done). Unknown statuses are rejected.' },
        priority: { type: 'string', description: 'Priority: Low, Medium, High, or Urgent' },
        due_date: { type: 'string', description: 'Due date in ISO 8601 (e.g. 2026-04-15 or 2026-04-15T22:00)' },
        assignees: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }], description: 'Assignee names, emails, or user IDs (array or comma-separated). A name two members share is refused; pass the email or id.' },
        task_list: { type: 'string', description: 'Task list name or ID. A name two lists share is refused; pass the id.' },
        labels: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }], description: 'Labels/tags (array or comma-separated)' },
        description: { type: 'string', description: 'Task description' },
      },
      required: ['title'],
    },
  },
  {
    name: 'quick_add_task',
    description: 'Create a task from a one-line quick-add string using Aurora\'s grammar (dates, times, #tags, @assignee, !priority, /list, *status) in English or Norwegian. Resolves lists, assignees, and statuses like create_task. Pass dry_run: true to inspect parsed fields without creating a task.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'One-line quick-add text, e.g. "Call the plumber tomorrow 3pm #leak @kari !2 /Home *in progress"' },
        time_zone: { type: 'string', description: 'Optional IANA time zone (e.g. "Europe/Oslo", "America/New_York") for resolving relative dates and times.' },
        language: { type: 'string', enum: ['en', 'nb'], description: 'Language for date/time words: "en" (default) or "nb" (Norwegian Bokmål).' },
        dry_run: { type: 'boolean', description: 'Optional. When true, parses the input and returns resolved fields without writing.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'create_tasks',
    description: 'Create up to 25 tasks in one call. Prevalidates every item before writing anything: if any item is invalid, nothing is written and every item is reported in results.',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 25,
          description: 'Ordered list of 1 to 25 task definitions to create.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Task title' },
              status: { type: 'string', description: 'Task status from list_task_statuses. Unknown statuses are rejected.' },
              priority: { type: 'string', description: 'Priority: Low, Medium, High, or Urgent' },
              due_date: { type: 'string', description: 'Due date in ISO 8601 (e.g. 2026-04-15 or 2026-04-15T22:00)' },
              assignees: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }], description: 'Assignee names, emails, or user IDs (array or comma-separated).' },
              task_list: { type: 'string', description: 'Task list name or ID.' },
              labels: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }], description: 'Labels/tags (array or comma-separated).' },
              description: { type: 'string', description: 'Task description.' },
            },
            required: ['title'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'update_task',
    description: 'Update an existing task. Only provided fields are changed. Empty strings/arrays clear optional fields. Completing a recurring task creates its next occurrence and reports it in next_occurrence.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The task object ID' },
        title: { type: 'string', description: 'New task title' },
        status: { type: 'string', description: 'Task status from list_task_statuses. Moving a recurring task into a done status creates its next occurrence, as Aurora does.' },
        priority: { type: 'string', description: 'Priority: Low, Medium, High, Urgent, or empty to clear' },
        due_date: { type: 'string', description: 'Due date (ISO 8601) or empty to clear' },
        assignees: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }], description: 'Assignees (names/emails/IDs) or empty to clear. A name two members share is refused; pass the email or id.' },
        task_list: { type: 'string', description: 'Task list name/ID or empty to clear. A name two lists share is refused; pass the id.' },
        labels: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }], description: 'Labels or empty to clear' },
        description: { type: 'string', description: 'Task description or empty to clear' },
        expected_updated_at: EXPECTED_UPDATED_AT_INPUT,
      },
      required: ['id'],
    },
  },
  {
    name: 'update_object_title',
    description: 'Deprecated: scheduled for removal in the next minor release. Use update_object instead. Update the title of an existing object.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        title: { type: 'string', description: 'The new title' },
      },
      required: ['id', 'title'],
    },
  },
  {
    name: 'update_object',
    description: 'Update an existing object title and/or replace its content (plain text by default, or Markdown with format: "markdown").',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        title: { type: 'string', description: 'Optional new title' },
        text: { type: 'string', description: 'Optional text or Markdown content to replace the existing content' },
        content: { type: 'string', description: 'Alias for text' },
        format: CONTENT_FORMAT_INPUT,
        expected_updated_at: EXPECTED_UPDATED_AT_INPUT,
        dry_run: DRY_RUN_INPUT,
      },
      required: ['id'],
    },
  },
  {
    name: 'set_content',
    description: 'Set the content of an object from plain text (default) or Markdown (format: "markdown").',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        text: { type: 'string', description: 'Plain text (newlines become paragraphs) or Markdown when format is "markdown"' },
        format: CONTENT_FORMAT_INPUT,
        expected_updated_at: EXPECTED_UPDATED_AT_INPUT,
        dry_run: DRY_RUN_INPUT,
      },
      required: ['id'],
    },
  },
  {
    name: 'append_block',
    description: 'Append plain text (default) or Markdown blocks (format: "markdown") to the end of an object without replacing existing blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID' },
        text: { type: 'string', description: 'Plain text (newlines become paragraphs) or Markdown when format is "markdown"' },
        content: { type: 'string', description: 'Alias for text' },
        format: CONTENT_FORMAT_INPUT,
      },
      required: ['id', 'text'],
    },
  },
  {
    name: 'append_to_daily_note',
    description: 'Find or create the daily note for a date (default today in time_zone) using Aurora\'s daily-note identity (YYYY-MM-DD title, type "daily" or legacy "note") and append paragraphs or Markdown blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to append to the daily note (newlines become paragraphs, or structured blocks when format is "markdown").' },
        date: { type: 'string', description: 'Optional date formatted YYYY-MM-DD. Defaults to today in time_zone (or the server local time zone).' },
        time_zone: { type: 'string', description: 'Optional IANA time zone (e.g. "Europe/Oslo") used when date is omitted.' },
        format: CONTENT_FORMAT_INPUT,
      },
      required: ['text'],
    },
  },
  {
    name: 'set_property',
    description: 'Set a generic property value on an object. For task-specific fields, use create_task or update_task instead.',
    inputSchema: {
      type: 'object',
      properties: {
        object_id: { type: 'string', description: 'The object ID' },
        key: { type: 'string', description: 'Property key/name' },
        value_type: { type: 'string', description: 'Value type: text, date, number, boolean' },
        value: { type: 'string', description: 'The value to set' },
        expected_updated_at: EXPECTED_UPDATED_AT_INPUT,
      },
      required: ['object_id', 'key', 'value_type', 'value'],
    },
  },
  {
    name: 'delete_object',
    description: 'Soft-delete an object (moves to trash). This is reversible.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The object ID to delete' },
      },
      required: ['id'],
    },
  },
  {
    name: 'restore_object',
    description: 'Restore one soft-deleted object from trash. Returns changed=false when the object is already active.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The soft-deleted object ID to restore' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
]

export function getToolDefinitions(): McpToolDefinition[] {
  return TOOL_DEFINITIONS.map((tool) => ({
    ...tool,
    title: tool.name.split('_').map((word) => word[0]?.toUpperCase() + word.slice(1)).join(' '),
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        ...(WORKSPACE_SELECTOR_FREE_TOOLS.has(tool.name) ? {} : {
          workspace_id: { type: 'string', description: 'Granted workspace ID to use for this operation' },
          workspace_alias: { type: 'string', description: 'Granted workspace alias to use for this operation' },
        }),
      },
      required: tool.inputSchema.required ? [...tool.inputSchema.required] : undefined,
    },
    outputSchema: structuredClone({
      type: 'object' as const,
      properties: {},
      oneOf: [...(RESULT_SCHEMAS[tool.name] ?? []), SAFE_ERROR_SCHEMA],
    }),
    annotations: {
      readOnlyHint: TOOL_EFFECTS[tool.name] === 'read',
      destructiveHint: DESTRUCTIVE_TOOLS.has(tool.name),
      idempotentHint: !NON_IDEMPOTENT_TOOLS.has(tool.name),
      // Every tool works on the person's own workspace or local vault, never the open web.
      openWorldHint: false,
    },
  }))
}

export function getToolEffect(name: string): McpToolEffect | undefined {
  return TOOL_EFFECTS[name]
}

export function getToolEffects(): Readonly<Record<string, McpToolEffect>> {
  return { ...TOOL_EFFECTS }
}

export function getMcpToolCoverageAudit(): McpToolCoverageAudit {
  return {
    generatedAt: new Date().toISOString(),
    areas: [
      {
        id: 'knowledge',
        label: 'Knowledge search and source lookup',
        status: 'covered',
        implementedTools: [
          'wiki_search',
          'wiki_get_page',
          'wiki_related',
          'wiki_recent',
          'wiki_health',
          'wiki_reindex',
          'list_backlinks',
          'list_comments',
          'list_saved_views',
          'run_saved_view',
          'get_object',
        ],
        missingTools: [],
      },
      {
        id: 'tasks',
        label: 'Task triage and planning',
        status: 'covered',
        implementedTools: ['list_task_lists', 'list_task_statuses', 'list_tasks', 'get_task', 'create_task', 'quick_add_task', 'create_tasks', 'update_task'],
        missingTools: [],
      },
      {
        id: 'objects',
        label: 'Object CRUD',
        status: 'covered',
        implementedTools: ['search_objects', 'list_objects', 'list_recent', 'create_object', 'update_object', 'append_block', 'append_to_daily_note', 'delete_object', 'restore_object'],
        missingTools: [],
      },
      {
        id: 'calendar',
        label: 'Calendar and week planning',
        status: 'covered',
        implementedTools: ['list_week_plan', 'schedule_task_block'],
        missingTools: [],
      },
      {
        id: 'canvas',
        label: 'Canvas and visual planning',
        status: 'covered',
        implementedTools: ['read_canvas', 'create_canvas'],
        missingTools: [],
      },
      {
        id: 'artifacts_and_presentations',
        label: 'Visual artifacts and slide decks (ADR-46)',
        status: 'covered',
        implementedTools: ['get_artifact_capabilities', 'create_artifact', 'update_artifact', 'create_presentation', 'update_presentation'],
        missingTools: [],
      },
      {
        id: 'custom_databases',
        label: 'Custom object types and reusable templates',
        status: 'covered',
        implementedTools: ['list_object_types', 'get_custom_database_recipes', 'plan_custom_database', 'apply_custom_database_plan', 'update_object_type', 'list_templates', 'create_template', 'create_from_template'],
        missingTools: [],
      },
      {
        id: 'obsidian_import',
        label: 'Consent-gated local Obsidian analysis and import',
        status: 'covered',
        implementedTools: ['analyze_obsidian_vault', 'get_obsidian_import_plan', 'import_obsidian_vault', 'get_obsidian_import_status'],
        missingTools: [],
      },
    ],
  }
}

export function getMcpWorkflowRecipes(): McpWorkflowRecipe[] {
  return [
    {
      id: 'weekly_summary',
      title: 'Weekly summary',
      goal: 'Summarize recent workspace changes and outstanding work for a weekly review.',
      requiredScopes: ['search', 'read:objects', 'read:content', 'read:tasks'],
      toolSteps: ['wiki_recent', 'wiki_search', 'list_task_statuses', 'list_objects'],
      approvalMode: 'none',
      writeBoundary: { allowedTools: [], rule: 'Read-only workflow; never call a write tool.' },
      stopConditions: ['Stop when required read data is unavailable or a read returns an error; report the unavailable section.'],
      expectedResultTypes: ['knowledge_sources', 'task_statuses', 'objects'],
      prompt: 'Review recent sources, search for this week or active project terms, then summarize completed work, open decisions, and next actions with citations.',
    },
    {
      id: 'task_triage',
      title: 'Task triage',
      goal: 'Review unsorted or stale tasks and propose status, priority, list, or assignee updates.',
      requiredScopes: ['read:objects', 'read:tasks', 'write:tasks', 'write:objects'],
      toolSteps: ['list_task_lists', 'list_task_statuses', 'list_objects', 'get_object', 'update_task'],
      approvalMode: 'confirm_each_write',
      writeBoundary: { allowedTools: ['update_task'], rule: 'Apply only the exact task fields the user confirms.' },
      stopConditions: ['Stop on an ambiguous task, user decline, permission denial, or any failed prerequisite read.'],
      expectedResultTypes: ['task_lists', 'task_statuses', 'objects', 'object', 'task_updated'],
      prompt: 'List task objects, inspect unclear items, then update only fields the user explicitly confirms or that match the agreed triage rule.',
    },
    {
      id: 'research_synthesis',
      title: 'Research synthesis',
      goal: 'Find relevant project sources and produce a citation-backed synthesis.',
      requiredScopes: ['search', 'read:objects', 'read:content'],
      toolSteps: ['wiki_search', 'wiki_get_page', 'wiki_related'],
      approvalMode: 'none',
      writeBoundary: { allowedTools: [], rule: 'Read-only workflow; never call a write tool.' },
      stopConditions: ['Stop when sources are unavailable or insufficient; report uncertainty instead of inventing an answer.'],
      expectedResultTypes: ['knowledge_sources'],
      prompt: 'Search for the topic, read the top sources, follow related items, then answer with citations and a separate uncertainty list.',
    },
    {
      id: 'source_lookup',
      title: 'Source lookup',
      goal: 'Locate the source object behind a claim, task, or project reference.',
      requiredScopes: ['search', 'read:objects'],
      toolSteps: ['search_objects', 'wiki_search', 'wiki_get_page'],
      approvalMode: 'none',
      writeBoundary: { allowedTools: [], rule: 'Read-only workflow; never call a write tool.' },
      stopConditions: ['Stop when no unambiguous source is found; return candidates and uncertainty.'],
      expectedResultTypes: ['objects', 'knowledge_sources'],
      prompt: 'Search by title and content terms, return the best matching object IDs/deep links, and explain which matched fields support each result.',
    },
    {
      id: 'custom_database_design',
      title: 'Custom database design',
      goal: 'Design or safely extend a special-use object type and reusable template after explicit approval.',
      requiredScopes: ['read:objects', 'write:objects', 'write:content'],
      toolSteps: ['get_custom_database_recipes', 'list_object_types', 'plan_custom_database', 'apply_custom_database_plan', 'list_templates'],
      approvalMode: 'approve_exact_plan',
      writeBoundary: { allowedTools: ['apply_custom_database_plan'], rule: 'Apply only the exact unexpired plan ID and hash the user approved.' },
      stopConditions: ['Stop before apply on missing approval, plan drift, expiry, destructive schema change, permission denial, or failed prerequisite.'],
      expectedResultTypes: ['custom_database_recipes', 'object_types', 'custom_database_plan', 'custom_database_applied', 'templates'],
      prompt: 'Start from the closest recipe, inspect existing object types, propose an additive plan, show its assumptions and exact hash, then apply it only after the user accepts that plan.',
    },
    {
      id: 'template_instantiation',
      title: 'Template instantiation',
      goal: 'Resolve one reusable template and create an object with its approved defaults and content.',
      requiredScopes: ['read:objects', 'write:objects', 'write:content'],
      toolSteps: ['list_templates', 'create_from_template'],
      approvalMode: 'confirm_each_write',
      writeBoundary: { allowedTools: ['create_from_template'], rule: 'Create one object only from the exact template and optional planned object ID the user approves.' },
      stopConditions: ['Stop on a missing or ambiguous template, changed planned identity, user decline, permission denial, or failed prerequisite read.'],
      expectedResultTypes: ['templates', 'template_instantiated'],
      prompt: 'List templates, resolve the requested selector unambiguously, show the exact template and optional planned object ID, then create one object only after explicit user approval.',
    },
    {
      id: 'obsidian_import',
      title: 'Obsidian vault import',
      goal: 'Analyze one locally authorized vault, review its mapping, obtain explicit later consent, and resume bounded additive import batches.',
      requiredScopes: ['read:objects', 'write:objects', 'write:content'],
      toolSteps: ['analyze_obsidian_vault', 'get_obsidian_import_plan', 'import_obsidian_vault', 'get_obsidian_import_status'],
      approvalMode: 'later_explicit_consent',
      writeBoundary: { allowedTools: ['import_obsidian_vault'], rule: 'Import only after a later explicit acceptance of the exact plan ID and hash; serialize bounded batches.' },
      stopConditions: ['Stop on decline, cancellation, stale or expired plan, source drift, missing scope, viewer role, E2EE, quota, storage failure, or blocked status.'],
      expectedResultTypes: ['obsidian_import_plan', 'obsidian_import_plan_page', 'obsidian_import_confirmation_required', 'obsidian_import_batch', 'obsidian_import_status', 'no_op'],
      prompt: 'Analyze first without writes, present the exact plan and wait for a later acceptance, then import bounded batches with the exact plan ID/hash until status is complete or blocked. Never modify the source vault.',
    },
    {
      id: 'visual_artifact_authoring',
      title: 'Visual artifact authoring',
      goal: 'Create or refine a zero-egress Aurora static-design or running-design artifact using host theme tokens and validated frames.',
      requiredScopes: ['read:objects', 'write:objects', 'write:content'],
      toolSteps: ['get_artifact_capabilities', 'create_artifact', 'update_artifact'],
      approvalMode: 'confirm_each_write',
      writeBoundary: { allowedTools: ['create_artifact', 'update_artifact'], rule: 'Inspect capabilities first, respect E2EE blocks, and wait for explicit user approval before creating or updating an artifact.' },
      stopConditions: ['Stop when e2eeBlocked is true, write scopes are missing, user declines, or server validation fails.'],
      expectedResultTypes: ['artifact_capabilities', 'artifact_created', 'artifact_updated', 'no_op'],
      prompt: 'Read aurora://guides/artifacts and call get_artifact_capabilities first. Propose the artifact tier, layout, and frames, wait for explicit approval, then call create_artifact or update_artifact with zero external network URLs.',
    },
    {
      id: 'visual_presentation_authoring',
      title: 'Visual presentation authoring',
      goal: 'Create or refine a multi-layout Aurora slide deck using varied visual-craft layouts and themes.',
      requiredScopes: ['read:objects', 'write:objects', 'write:content'],
      toolSteps: ['get_artifact_capabilities', 'create_presentation', 'update_presentation'],
      approvalMode: 'confirm_each_write',
      writeBoundary: { allowedTools: ['create_presentation', 'update_presentation'], rule: 'Inspect capabilities and workspace sources first, respect E2EE blocks, and wait for explicit user approval before writing slides.' },
      stopConditions: ['Stop when e2eeBlocked is true, write scopes are missing, user declines, or any operation fails validation.'],
      expectedResultTypes: ['artifact_capabilities', 'presentation_created', 'presentation_updated'],
      prompt: 'Call get_artifact_capabilities, gather relevant workspace sources if requested, propose an outline using varied layouts across the 14 slide types, wait for explicit approval, then call create_presentation or update_presentation.',
    },
  ]
}
