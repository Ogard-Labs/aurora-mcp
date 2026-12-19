import type {
  CompleteResult,
  GetPromptResult,
  ListPromptsResult,
  ListResourcesResult,
  ReadResourceResult,
} from '@modelcontextprotocol/server'
import { CUSTOM_DATABASE_RECIPES } from './customDatabases.js'
import { ToolInputError } from './errors.js'
import { getMcpToolCoverageAudit, getMcpWorkflowRecipes } from './toolCatalog.js'

export const TOOL_COVERAGE_RESOURCE_URI = 'aurora://guides/tool-coverage'
export const WORKFLOW_RECIPES_RESOURCE_URI = 'aurora://guides/workflow-recipes'
export const CUSTOM_DATABASE_RECIPES_RESOURCE_URI = 'aurora://guides/custom-database-recipes'

const STATIC_DOC_PROMPT_SET = new Set([
  'mcp_tool_coverage',
  'mcp_workflow_recipes',
  'custom_database_recipes',
])

function optionalRecipeId(arguments_: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(arguments_, 'recipe_id')) return undefined
  const value = arguments_['recipe_id']
  if (typeof value !== 'string' || !value.trim()) {
    throw new ToolInputError('recipe_id must be a non-empty string')
  }
  return value.trim()
}

function filterCompletion(values: string[], query: string): CompleteResult {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matches = [...new Set(values)]
    .filter((value) => !normalizedQuery || value.toLocaleLowerCase().includes(normalizedQuery))
    .sort((left, right) => left.localeCompare(right))
  return {
    completion: {
      values: matches.slice(0, 100),
      total: matches.length,
      hasMore: matches.length > 100,
    },
  }
}

export function getStaticDocResources(): ListResourcesResult['resources'] {
  return [
    {
      name: 'mcp_tool_coverage',
      title: 'Aurora MCP tool coverage',
      uri: TOOL_COVERAGE_RESOURCE_URI,
      description: 'Implemented Aurora MCP tool coverage areas, tools, and prioritized gaps (static equivalent of get_mcp_tool_coverage).',
      mimeType: 'application/json',
    },
    {
      name: 'mcp_workflow_recipes',
      title: 'Aurora MCP workflow recipes',
      uri: WORKFLOW_RECIPES_RESOURCE_URI,
      description: 'Documented Aurora MCP workflow recipes with required scopes, approval modes, write boundaries, and stop conditions (static equivalent of get_mcp_workflow_recipes).',
      mimeType: 'application/json',
    },
    {
      name: 'custom_database_recipes',
      title: 'Aurora custom database starter recipes',
      uri: CUSTOM_DATABASE_RECIPES_RESOURCE_URI,
      description: 'Editable starter schemas and templates for contacts, interests, equipment, subscriptions, and expenses (static equivalent of get_custom_database_recipes).',
      mimeType: 'application/json',
    },
  ]
}

export function readStaticDocResource(uri: string): ReadResourceResult | null {
  if (uri === TOOL_COVERAGE_RESOURCE_URI) {
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(getMcpToolCoverageAudit(), null, 2),
      }],
    }
  }
  if (uri === WORKFLOW_RECIPES_RESOURCE_URI) {
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify({ recipes: getMcpWorkflowRecipes() }, null, 2),
      }],
    }
  }
  if (uri === CUSTOM_DATABASE_RECIPES_RESOURCE_URI) {
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify({ recipes: CUSTOM_DATABASE_RECIPES }, null, 2),
      }],
    }
  }
  return null
}

export function getStaticDocPromptDefinitions(): ListPromptsResult['prompts'] {
  return [
    {
      name: 'mcp_tool_coverage',
      title: 'Inspect Aurora MCP tool coverage',
      description: 'Load the static Aurora MCP tool coverage audit (also available via aurora://guides/tool-coverage).',
    },
    {
      name: 'mcp_workflow_recipes',
      title: 'Inspect Aurora MCP workflow recipes',
      description: 'Load Aurora MCP workflow recipes with scopes, approval modes, write boundaries, and stop conditions (also available via aurora://guides/workflow-recipes).',
      arguments: [
        { name: 'recipe_id', description: 'Optional workflow recipe ID to inspect (omit for all recipes)' },
      ],
    },
    {
      name: 'custom_database_recipes',
      title: 'Inspect Aurora custom database starter recipes',
      description: 'Load starter custom database schemas for contacts, interests, equipment, subscriptions, and expenses (also available via aurora://guides/custom-database-recipes).',
      arguments: [
        { name: 'recipe_id', description: 'Optional recipe ID: contacts, interests, equipment, subscriptions, or expenses' },
      ],
    },
  ]
}

export function isStaticDocPrompt(name: string): boolean {
  return STATIC_DOC_PROMPT_SET.has(name)
}

export function getStaticDocPrompt(
  name: string,
  arguments_: Record<string, unknown>,
): GetPromptResult | null {
  if (name === 'mcp_tool_coverage') {
    const audit = getMcpToolCoverageAudit()
    const text = [
      `Aurora MCP tool coverage audit (also available as resource ${TOOL_COVERAGE_RESOURCE_URI}):`,
      JSON.stringify(audit, null, 2),
    ].join('\n\n')
    return {
      description: 'Static Aurora MCP tool coverage audit across implemented areas and gaps.',
      messages: [{ role: 'user', content: { type: 'text', text } }],
    }
  }

  if (name === 'mcp_workflow_recipes') {
    const recipes = getMcpWorkflowRecipes()
    const recipeId = optionalRecipeId(arguments_)
    const selected = recipeId === undefined
      ? recipes
      : recipes.filter((recipe) => recipe.id === recipeId)
    if (recipeId !== undefined && selected.length === 0) {
      throw new ToolInputError(
        `Unknown workflow recipe "${recipeId}". Available recipes: ${recipes.map((recipe) => recipe.id).join(', ')}`,
      )
    }
    const text = [
      `Aurora MCP workflow recipes (also available as resource ${WORKFLOW_RECIPES_RESOURCE_URI}). Treat approvalMode, writeBoundary, stopConditions, and expectedResultTypes as execution constraints:`,
      JSON.stringify(recipeId === undefined ? { recipes: selected } : selected[0], null, 2),
    ].join('\n\n')
    return {
      description: 'Static Aurora MCP workflow recipes with scopes, approval boundaries, and stop conditions.',
      messages: [{ role: 'user', content: { type: 'text', text } }],
    }
  }

  if (name === 'custom_database_recipes') {
    const recipeId = optionalRecipeId(arguments_)
    const selected = recipeId === undefined
      ? CUSTOM_DATABASE_RECIPES
      : CUSTOM_DATABASE_RECIPES.filter((recipe) => recipe.id === recipeId)
    if (recipeId !== undefined && selected.length === 0) {
      throw new ToolInputError(
        `Unknown custom database recipe "${recipeId}". Available recipes: ${CUSTOM_DATABASE_RECIPES.map((recipe) => recipe.id).join(', ')}`,
      )
    }
    const text = [
      `Aurora custom database starter recipes (also available as resource ${CUSTOM_DATABASE_RECIPES_RESOURCE_URI}). Use list_object_types and plan_custom_database before applying any schema change:`,
      JSON.stringify(recipeId === undefined ? { recipes: selected } : selected[0], null, 2),
    ].join('\n\n')
    return {
      description: 'Static Aurora custom database starter recipes for additive custom object types.',
      messages: [{ role: 'user', content: { type: 'text', text } }],
    }
  }

  return null
}

export function completeStaticDocPromptArgument(
  promptName: string,
  argumentName: string,
  value: string,
): CompleteResult | null {
  if (promptName === 'mcp_workflow_recipes' && argumentName === 'recipe_id') {
    return filterCompletion(getMcpWorkflowRecipes().map((recipe) => recipe.id), value)
  }
  if (promptName === 'custom_database_recipes' && argumentName === 'recipe_id') {
    return filterCompletion(CUSTOM_DATABASE_RECIPES.map((recipe) => recipe.id), value)
  }
  return null
}
