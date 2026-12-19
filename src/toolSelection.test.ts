import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { resetAuroraClientForTests } from './auroraClient.js'
import type { AuroraConnectionContext } from './contracts.js'
import { createAuroraMcpServer } from './server.js'
import { getToolDefinitions, getToolEffect, getToolEffects } from './toolCatalog.js'
import {
  DEFAULT_TOOL_SELECTION,
  TOOL_TOOLSETS,
  TOOLSET_NAMES,
  ToolConfigError,
  filterToolDefinitions,
  formatToolSelectionNote,
  getToolAccessError,
  getToolToolset,
  getToolsInToolset,
  isToolEnabled,
  resolveToolSelection,
  type ToolsetName,
} from './toolSelection.js'
import { executeToolCall } from './tools.js'

const clientContext: AuroraConnectionContext = {
  kind: 'client',
  workspaces: [{
    workspaceId: 'workspace-1',
    alias: 'aurora-test',
    name: 'Aurora Test',
    role: 'owner',
    scopes: ['read:objects', 'read:content', 'read:tasks', 'search', 'write:objects', 'write:content', 'write:tasks'],
    grantId: 'grant-1',
    expiresAt: null,
  }],
}

test('every registered tool belongs to a valid toolset and no unknown tools are mapped', () => {
  const catalogNames = getToolDefinitions().map((tool) => tool.name).sort()
  const effectNames = Object.keys(getToolEffects()).sort()
  const toolsetNames = Object.keys(TOOL_TOOLSETS).sort()
  const validGroups = new Set<string>(TOOLSET_NAMES)

  assert.deepEqual(toolsetNames, catalogNames)
  assert.deepEqual(toolsetNames, effectNames)
  for (const [toolName, group] of Object.entries(TOOL_TOOLSETS)) {
    assert.ok(validGroups.has(group), `${toolName} has unexpected toolset ${group}`)
    assert.equal(getToolToolset(toolName), group)
  }
  assert.deepEqual(
    getToolsInToolset('meta').sort(),
    ['get_custom_database_recipes', 'get_mcp_tool_coverage', 'get_mcp_workflow_recipes'],
  )
})

test('default tool selection preserves the full catalog including deprecated tools', () => {
  const allDefinitions = getToolDefinitions()
  for (const env of [
    {},
    { AURORA_MCP_TOOLSETS: '', AURORA_MCP_READ_ONLY: '' },
    { AURORA_MCP_TOOLSETS: '   ', AURORA_MCP_READ_ONLY: '   ' },
    { AURORA_MCP_TOOLSETS: 'all', AURORA_MCP_READ_ONLY: '0' },
    { AURORA_MCP_TOOLSETS: 'ALL', AURORA_MCP_READ_ONLY: 'false' },
    { AURORA_MCP_READ_ONLY: 'no' },
  ]) {
    const selection = resolveToolSelection(env)
    assert.equal(selection.isDefault, true)
    assert.equal(selection.readOnly, false)
    assert.equal(selection.toolsets.size, TOOLSET_NAMES.length)
    assert.equal(formatToolSelectionNote(selection), null)
    assert.deepEqual(
      filterToolDefinitions(allDefinitions, selection).map((tool) => tool.name),
      allDefinitions.map((tool) => tool.name),
    )
  }

  const search = allDefinitions.find((tool) => tool.name === 'search')
  const rename = allDefinitions.find((tool) => tool.name === 'update_object_title')
  assert.ok(search, 'deprecated search tool must remain in the default catalog')
  assert.ok(rename, 'deprecated update_object_title tool must remain in the default catalog')
  assert.match(search.description, /^Deprecated:/i)
  assert.match(search.description, /search_objects/)
  assert.match(rename.description, /^Deprecated:/i)
  assert.match(rename.description, /update_object/)
})

test('AURORA_MCP_TOOLSETS and AURORA_MCP_READ_ONLY parse valid configurations and fail closed on invalid values', () => {
  const trimmed = resolveToolSelection({
    AURORA_MCP_TOOLSETS: ' Core , projects , KNOWLEDGE, core ',
    AURORA_MCP_READ_ONLY: '1',
  })
  assert.equal(trimmed.readOnly, true)
  assert.equal(trimmed.isDefault, false)
  assert.deepEqual([...trimmed.toolsets].sort(), ['core', 'knowledge', 'projects'])

  for (const truthy of ['1', 'true', 'TRUE', ' yes ']) {
    assert.equal(resolveToolSelection({ AURORA_MCP_READ_ONLY: truthy }).readOnly, true)
  }

  for (const invalid of [
    { AURORA_MCP_TOOLSETS: ',' },
    { AURORA_MCP_TOOLSETS: 'core,' },
    { AURORA_MCP_TOOLSETS: 'core,,tasks' },
    { AURORA_MCP_TOOLSETS: 'nonexistent' },
    { AURORA_MCP_TOOLSETS: 'all,bogus' },
    { AURORA_MCP_READ_ONLY: '2' },
    { AURORA_MCP_READ_ONLY: 'maybe' },
  ]) {
    assert.throws(() => resolveToolSelection(invalid), ToolConfigError)
  }

  const secretLike = 'aur_mcp_client_secret_value_that_must_not_be_echoed_12345'
  assert.throws(
    () => resolveToolSelection({ AURORA_MCP_TOOLSETS: secretLike }),
    (error: unknown) => {
      assert.ok(error instanceof ToolConfigError)
      assert.doesNotMatch(error.message, new RegExp(secretLike))
      assert.match(error.message, /\(invalid value\)/)
      return true
    },
  )
})

test('AURORA_MCP_READ_ONLY hides every write tool and keeps every read tool', () => {
  const selection = resolveToolSelection({ AURORA_MCP_READ_ONLY: '1' })
  const allDefinitions = getToolDefinitions()
  const filtered = filterToolDefinitions(allDefinitions, selection)

  assert.ok(filtered.length > 0)
  assert.ok(filtered.length < allDefinitions.length)
  for (const tool of filtered) {
    assert.equal(getToolEffect(tool.name), 'read', `${tool.name} must be read-only`)
    assert.equal(tool.annotations.readOnlyHint, true, `${tool.name} readOnlyHint`)
    assert.equal(isToolEnabled(tool.name, selection), true)
    assert.equal(getToolAccessError(tool.name, selection), null)
  }
  for (const tool of allDefinitions) {
    if (getToolEffect(tool.name) === 'write') {
      assert.equal(isToolEnabled(tool.name, selection), false, `${tool.name} must be hidden`)
      assert.deepEqual(getToolAccessError(tool.name, selection), {
        type: 'error',
        code: 'permission_denied',
        message: `Tool "${tool.name}" is disabled because AURORA_MCP_READ_ONLY is enabled.`,
        retryable: false,
      })
    }
  }
  assert.equal(getToolAccessError('unknown_tool', selection)?.code, 'invalid_input')
  assert.equal(getToolAccessError('list_objects', DEFAULT_TOOL_SELECTION), null)
})

test('executeToolCall refuses disabled tools before workspace validation or network access', async () => {
  const previousApiUrl = process.env['AURORA_API_URL']
  let requestCount = 0
  const api = createServer((_request, response) => {
    requestCount += 1
    response.statusCode = 500
    response.end(JSON.stringify({ error: 'must not be called' }))
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  const address = api.address() as AddressInfo

  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${address.port}`
    resetAuroraClientForTests()

    const selection = resolveToolSelection({
      AURORA_MCP_TOOLSETS: 'projects,knowledge',
      AURORA_MCP_READ_ONLY: '1',
    })

    assert.deepEqual(
      await executeToolCall('create_object', { type: 'page', title: 'Blocked' }, clientContext, { toolSelection: selection }),
      {
        type: 'error',
        code: 'permission_denied',
        message: 'Tool "create_object" is disabled because AURORA_MCP_READ_ONLY is enabled and its toolset (core) is not enabled in AURORA_MCP_TOOLSETS.',
        retryable: false,
      },
    )
    assert.deepEqual(
      await executeToolCall('list_workspaces', {}, clientContext, { toolSelection: selection }),
      {
        type: 'error',
        code: 'permission_denied',
        message: 'Tool "list_workspaces" is disabled because its toolset (core) is not enabled in AURORA_MCP_TOOLSETS.',
        retryable: false,
      },
    )
    assert.deepEqual(
      await executeToolCall('get_mcp_tool_coverage', {}, clientContext, { toolSelection: selection }),
      {
        type: 'error',
        code: 'permission_denied',
        message: 'Tool "get_mcp_tool_coverage" is disabled because its toolset (meta) is not enabled in AURORA_MCP_TOOLSETS.',
        retryable: false,
      },
    )
    assert.equal(requestCount, 0)
  } finally {
    if (previousApiUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousApiUrl
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => api.close((err) => err ? reject(err) : resolve()))
  }
})

test('MCP server enforces toolsets and read-only mode on tools/list and tools/call while keeping static doc surfaces', async () => {
  const server = createAuroraMcpServer(clientContext, {
    env: {
      AURORA_MCP_TOOLSETS: 'projects,knowledge',
      AURORA_MCP_READ_ONLY: '1',
    },
  })
  const client = new Client({ name: 'tool-selection-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)

    const instructions = client.getInstructions() ?? ''
    assert.match(instructions, /AURORA_MCP_READ_ONLY/)
    assert.match(instructions, /knowledge, projects/)

    const listed = await client.listTools()
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      ['get_project_context', 'list_backlinks', 'list_comments', 'list_project_changes', 'wiki_get_page', 'wiki_health', 'wiki_recent', 'wiki_related', 'wiki_search'],
    )

    const blockedWrite = await client.callTool({
      name: 'create_object',
      arguments: { workspace_id: 'workspace-1', type: 'page', title: 'Blocked' },
    })
    assert.equal(blockedWrite.isError, true)
    assert.deepEqual(blockedWrite.structuredContent, {
      type: 'error',
      code: 'permission_denied',
      message: 'Tool "create_object" is disabled because AURORA_MCP_READ_ONLY is enabled and its toolset (core) is not enabled in AURORA_MCP_TOOLSETS.',
      retryable: false,
    })

    const blockedRead = await client.callTool({
      name: 'list_objects',
      arguments: { workspace_id: 'workspace-1' },
    })
    assert.equal(blockedRead.isError, true)
    assert.deepEqual(blockedRead.structuredContent, {
      type: 'error',
      code: 'permission_denied',
      message: 'Tool "list_objects" is disabled because its toolset (core) is not enabled in AURORA_MCP_TOOLSETS.',
      retryable: false,
    })

    const unknownTool = await client.callTool({ name: 'does_not_exist', arguments: {} })
    assert.equal(unknownTool.isError, true)
    assert.deepEqual(unknownTool.structuredContent, {
      type: 'error',
      code: 'invalid_input',
      message: 'Unknown tool: does_not_exist',
      retryable: false,
    })

    // Static reference resources and prompts remain accessible even with meta excluded.
    const coverageResource = await client.readResource({ uri: 'aurora://guides/tool-coverage' })
    const coverageContent = coverageResource.contents[0]
    assert.ok(coverageContent && 'text' in coverageContent)
    assert.ok(Array.isArray(JSON.parse(coverageContent.text).areas))

    const recipesPrompt = await client.getPrompt({ name: 'mcp_workflow_recipes', arguments: { recipe_id: 'weekly_summary' } })
    assert.equal(recipesPrompt.messages[0]?.content.type, 'text')
    assert.match(
      recipesPrompt.messages[0]?.content.type === 'text' ? recipesPrompt.messages[0].content.text : '',
      /weekly_summary/,
    )
  } finally {
    await client.close().catch(() => undefined)
    await server.close().catch(() => undefined)
  }
})

test('docs/tools.md toolset table matches src/toolSelection.ts authoritatively', async () => {
  const toolsDoc = await readFile(new URL('../docs/tools.md', import.meta.url), 'utf8')
  const sectionStart = toolsDoc.indexOf('## Toolsets and read-only mode')
  assert.ok(sectionStart !== -1, 'docs/tools.md must contain ## Toolsets and read-only mode')
  const sectionRest = toolsDoc.slice(sectionStart)
  const nextHeading = sectionRest.indexOf('\n## ', 1)
  const section = nextHeading === -1 ? sectionRest : sectionRest.slice(0, nextHeading)

  const tableRows = section
    .split('\n')
    .filter((line) => /^\|\s*`[a-z]+`\s*\|/.test(line))

  const documented = new Map<string, string[]>()
  for (const row of tableRows) {
    const cells = row.split('|').slice(1, -1).map((cell) => cell.trim())
    assert.equal(cells.length, 3, `unexpected toolset table row: ${row}`)
    const groupMatch = /^`([a-z]+)`$/.exec(cells[0]!)
    assert.ok(groupMatch?.[1], `invalid toolset cell: ${cells[0]}`)
    const tools = [...cells[2]!.matchAll(/`([a-z0-9_]+)`/g)].map((match) => match[1]!)
    documented.set(groupMatch[1], tools)
  }

  assert.deepEqual([...documented.keys()], [...TOOLSET_NAMES])
  for (const toolset of TOOLSET_NAMES) {
    assert.deepEqual(
      [...(documented.get(toolset) ?? [])].sort(),
      getToolsInToolset(toolset as ToolsetName).sort(),
      `docs/tools.md toolset "${toolset}" drifted from src/toolSelection.ts`,
    )
  }
})
