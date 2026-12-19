import type { ToolErrorResult } from './contracts.js'
import { getToolEffect, type McpToolDefinition } from './toolCatalog.js'

export const TOOLSET_NAMES = [
  'core',
  'tasks',
  'planning',
  'knowledge',
  'projects',
  'databases',
  'templates',
  'obsidian',
  'artifacts',
  'meta',
] as const

export type ToolsetName = (typeof TOOLSET_NAMES)[number]

export type ToolSelection = {
  readonly toolsets: ReadonlySet<ToolsetName>
  readonly readOnly: boolean
  readonly isDefault: boolean
}

export class ToolConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolConfigError'
  }
}

const VALID_TOOLSET_SET: ReadonlySet<string> = new Set(TOOLSET_NAMES)
const SAFE_TOKEN_PATTERN = /^[a-z0-9_-]{1,32}$/

export const TOOL_TOOLSETS: Readonly<Record<string, ToolsetName>> = {
  // core: workspaces, members, object discovery/read/CRUD
  list_workspaces: 'core',
  list_workspace_members: 'core',
  search_objects: 'core',
  search: 'core',
  list_objects: 'core',
  list_recent: 'core',
  get_object: 'core',
  create_object: 'core',
  update_object: 'core',
  update_object_title: 'core',
  set_content: 'core',
  append_block: 'core',
  append_to_daily_note: 'core',
  set_property: 'core',
  delete_object: 'core',
  restore_object: 'core',

  // tasks: task lists, statuses, queries, creation and updates
  list_task_lists: 'tasks',
  list_task_statuses: 'tasks',
  list_tasks: 'tasks',
  get_task: 'tasks',
  create_task: 'tasks',
  quick_add_task: 'tasks',
  create_tasks: 'tasks',
  update_task: 'tasks',

  // planning: week planning and canvas boards
  list_week_plan: 'planning',
  schedule_task_block: 'planning',
  read_canvas: 'planning',
  create_canvas: 'planning',

  // knowledge: workspace wiki/knowledge sources
  wiki_search: 'knowledge',
  wiki_get_page: 'knowledge',
  wiki_related: 'knowledge',
  wiki_recent: 'knowledge',
  wiki_health: 'knowledge',
  wiki_reindex: 'knowledge',
  list_backlinks: 'knowledge',
  list_comments: 'knowledge',

  // projects: bounded project resume packets and change cursors
  get_project_context: 'projects',
  list_project_changes: 'projects',

  // databases: custom object types and additive schema plans
  list_object_types: 'databases',
  plan_custom_database: 'databases',
  apply_custom_database_plan: 'databases',
  update_object_type: 'databases',
  list_saved_views: 'databases',
  run_saved_view: 'databases',

  // templates: reusable object templates
  list_templates: 'templates',
  create_template: 'templates',
  create_from_template: 'templates',

  // obsidian: locally authorized read-only analysis and consent-gated import
  analyze_obsidian_vault: 'obsidian',
  get_obsidian_import_plan: 'obsidian',
  import_obsidian_vault: 'obsidian',
  get_obsidian_import_status: 'obsidian',

  // artifacts: ADR-46 visual artifacts and presentation decks
  get_artifact_capabilities: 'artifacts',
  create_artifact: 'artifacts',
  update_artifact: 'artifacts',
  create_presentation: 'artifacts',
  update_presentation: 'artifacts',

  // meta: static documentation tools (also served as aurora:// resources and prompts)
  get_mcp_tool_coverage: 'meta',
  get_mcp_workflow_recipes: 'meta',
  get_custom_database_recipes: 'meta',
}

export const DEFAULT_TOOL_SELECTION: ToolSelection = {
  toolsets: new Set<ToolsetName>(TOOLSET_NAMES),
  readOnly: false,
  isDefault: true,
}

export function getToolToolset(name: string): ToolsetName | undefined {
  return TOOL_TOOLSETS[name]
}

export function getToolsetsByTool(): Readonly<Record<string, ToolsetName>> {
  return { ...TOOL_TOOLSETS }
}

export function getToolsInToolset(toolset: ToolsetName): string[] {
  return Object.entries(TOOL_TOOLSETS)
    .filter(([, group]) => group === toolset)
    .map(([name]) => name)
}

function formatSafeToken(token: string): string {
  return SAFE_TOKEN_PATTERN.test(token) ? `"${token}"` : '(invalid value)'
}

function parseReadOnlyFlag(raw: string | undefined): boolean {
  if (raw === undefined) return false
  const normalized = raw.trim().toLowerCase()
  if (!normalized || normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true
  }
  throw new ToolConfigError('Invalid AURORA_MCP_READ_ONLY value. Use 1/true or 0/false.')
}

function parseToolsets(raw: string | undefined): ReadonlySet<ToolsetName> {
  if (raw === undefined || !raw.trim()) {
    return new Set<ToolsetName>(TOOLSET_NAMES)
  }

  const parts = raw.split(',')
  const selected = new Set<ToolsetName>()
  let includeAll = false
  const validList = TOOLSET_NAMES.join(', ')

  for (const part of parts) {
    const token = part.trim().toLowerCase()
    if (!token) {
      throw new ToolConfigError(
        `Invalid AURORA_MCP_TOOLSETS: empty toolset entry. Valid toolsets: ${validList}.`,
      )
    }
    if (token === 'all') {
      includeAll = true
      continue
    }
    if (!VALID_TOOLSET_SET.has(token)) {
      throw new ToolConfigError(
        `Unknown toolset ${formatSafeToken(token)} in AURORA_MCP_TOOLSETS. Valid toolsets: ${validList}.`,
      )
    }
    selected.add(token as ToolsetName)
  }

  if (includeAll) {
    return new Set<ToolsetName>(TOOLSET_NAMES)
  }
  return selected
}

export function resolveToolSelection(
  env: Record<string, string | undefined> = process.env,
): ToolSelection {
  const toolsets = parseToolsets(env['AURORA_MCP_TOOLSETS'])
  const readOnly = parseReadOnlyFlag(env['AURORA_MCP_READ_ONLY'])
  const isDefault = !readOnly && toolsets.size === TOOLSET_NAMES.length
  return { toolsets, readOnly, isDefault }
}

export function isToolEnabled(name: string, selection: ToolSelection): boolean {
  const toolset = TOOL_TOOLSETS[name]
  const effect = getToolEffect(name)
  if (!toolset || !effect) return false
  if (!selection.toolsets.has(toolset)) return false
  if (selection.readOnly && effect !== 'read') return false
  return true
}

export function filterToolDefinitions(
  definitions: readonly McpToolDefinition[],
  selection: ToolSelection,
): McpToolDefinition[] {
  return definitions.filter((tool) => isToolEnabled(tool.name, selection))
}

export function getToolAccessError(
  name: string,
  selection: ToolSelection,
): ToolErrorResult | null {
  const toolset = TOOL_TOOLSETS[name]
  const effect = getToolEffect(name)
  if (!Object.hasOwn(TOOL_TOOLSETS, name) && !effect) {
    return { type: 'error', code: 'invalid_input', message: `Unknown tool: ${name}`, retryable: false }
  }

  const blockedByReadOnly = selection.readOnly && effect !== 'read'
  const blockedByToolset = toolset === undefined || !selection.toolsets.has(toolset)
  if (!blockedByReadOnly && !blockedByToolset) return null

  let message: string
  if (blockedByReadOnly && blockedByToolset) {
    message = toolset === undefined
      ? `Tool "${name}" is disabled because AURORA_MCP_READ_ONLY is enabled and it is not assigned to an enabled toolset.`
      : `Tool "${name}" is disabled because AURORA_MCP_READ_ONLY is enabled and its toolset (${toolset}) is not enabled in AURORA_MCP_TOOLSETS.`
  } else if (blockedByReadOnly) {
    message = `Tool "${name}" is disabled because AURORA_MCP_READ_ONLY is enabled.`
  } else {
    message = toolset === undefined
      ? `Tool "${name}" is disabled because it is not assigned to an enabled toolset.`
      : `Tool "${name}" is disabled because its toolset (${toolset}) is not enabled in AURORA_MCP_TOOLSETS.`
  }

  return {
    type: 'error',
    code: 'permission_denied',
    message,
    retryable: false,
  }
}

export function formatToolSelectionNote(selection: ToolSelection): string | null {
  if (selection.isDefault) return null
  const enabledToolsets = TOOLSET_NAMES.filter((name) => selection.toolsets.has(name)).join(', ')
  if (selection.readOnly && selection.toolsets.size < TOOLSET_NAMES.length) {
    return `Active tool filter: AURORA_MCP_READ_ONLY is enabled (all write tools are hidden and refused) and AURORA_MCP_TOOLSETS is restricted to: ${enabledToolsets}.`
  }
  if (selection.readOnly) {
    return 'Active tool filter: AURORA_MCP_READ_ONLY is enabled; all write tools are hidden and refused.'
  }
  return `Active tool filter: AURORA_MCP_TOOLSETS is restricted to: ${enabledToolsets}.`
}
