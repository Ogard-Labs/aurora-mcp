import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/client'
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/client/stdio'

const workspaceId = 'workspace-test'
const token = 'aur_mcp_test_example'
const userId = 'user-test'
const recordTitle = 'Private launch roadmap'

function projectContextPayload() {
  return {
    status: 'ok',
    workspace: { id: workspaceId, name: 'Test Space' },
    project: {
      id: 'project-test',
      workspaceId,
      title: 'Launch Aurora',
      goal: null,
      status: 'In Progress',
      priority: null,
      owner: null,
      progress: null,
      startDate: null,
      dueDate: null,
      brief: { availability: 'empty', text: null },
      tasks: { availability: 'empty', groups: { todo: [], in_progress: [], blocked: [], done: [] } },
      blockers: [],
      risks: [],
      unresolvedDecisions: [],
      recentActivity: [],
      nextActions: [],
      sources: [],
    },
    asOf: '2026-07-14T12:00:00.000Z',
    cursor: null,
  }
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      assert(address && typeof address !== 'string')
      resolve(address.port)
    })
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
}

function runMcpProcess(env: Record<string, string>): Promise<{ exitCode: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['dist/index.js'], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.once('error', reject)
    child.once('close', (exitCode) => resolve({ exitCode, stderr }))
  })
}

test('an unconfirmed email address is explained at startup without echoing the address', async () => {
  const privateEmail = 'private-person@example.com'
  const api = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.statusCode = 403
    response.end(JSON.stringify({ error: 'Confirm your email address to use AuroraCloud.', code: 'email_verification_required', email: privateEmail }))
  })
  try {
    const port = await listen(api)
    const result = await runMcpProcess({
      ...getDefaultEnvironment(),
      AURORA_API_URL: `http://127.0.0.1:${port}`,
      AURORA_API_TOKEN: 'aur_mcp_client_private_unverified',
    })
    assert.equal(result.exitCode, 1)
    assert.match(result.stderr, /^Aurora MCP authentication failed\. Confirm your email address/)
    assert.doesNotMatch(result.stderr, new RegExp(privateEmail))
  } finally {
    if (api.listening) await closeServer(api)
  }
})

test('authentication failure diagnostics do not expose private startup context', async () => {
  const privateWorkspaceId = 'workspace-private-auth'
  const privateUserId = 'user-private-auth'
  const privateToken = 'aur_mcp_private_auth_token'
  const privateUpstreamText = 'Confidential upstream membership details'
  for (const failure of ['membership_rejected', 'upstream_error'] as const) {
    const api = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      response.setHeader('content-type', 'application/json')

      if (request.method === 'GET' && url.pathname === '/auth/me') {
        response.end(JSON.stringify({ user: { id: privateUserId, private_note: privateUpstreamText } }))
        return
      }
      if (request.method === 'GET' && url.pathname === '/api/collections/workspace_members/records') {
        if (failure === 'membership_rejected') {
          response.end(JSON.stringify({ items: [], totalPages: 1, private_error: privateUpstreamText }))
        } else {
          response.statusCode = 500
          response.end(JSON.stringify({ error: privateUpstreamText }))
        }
        return
      }

      response.statusCode = 500
      response.end(JSON.stringify({ error: privateUpstreamText }))
    })

    try {
      const port = await listen(api)
      const result = await runMcpProcess({
        ...getDefaultEnvironment(),
        AURORA_API_URL: `http://127.0.0.1:${port}`,
        AURORA_API_TOKEN: privateToken,
        AURORA_WORKSPACE_ID: privateWorkspaceId,
      })

      assert.equal(result.exitCode, 1)
      assert.equal(result.stderr, 'Aurora MCP authentication failed.\n')
      for (const secret of [privateUserId, privateWorkspaceId, privateToken, privateUpstreamText]) {
        assert.doesNotMatch(result.stderr, new RegExp(secret))
      }
    } finally {
      if (api.listening) await closeServer(api)
    }
  }
})

test('an external stdio client can list and invoke the MCP coverage tool', async () => {
  const requests: Array<{ authorization: string | undefined; path: string; search: string }> = []
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push({
      authorization: request.headers.authorization,
      path: url.pathname,
      search: url.search,
    })

    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && url.pathname === '/auth/me') {
      response.end(JSON.stringify({ user: { id: userId } }))
      return
    }
    if (
      request.method === 'GET'
      && url.pathname === '/api/collections/workspace_members/records'
    ) {
      response.end(JSON.stringify({
        items: [{ id: 'membership-test', workspace_id: workspaceId, user_id: userId, role: 'owner' }],
        totalPages: 1,
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/collections/objects/records') {
      response.end(JSON.stringify({
        items: [{
          id: 'record-test',
          workspace_id: workspaceId,
          type: 'page',
          title: recordTitle,
          icon: null,
          parent_id: null,
          is_deleted: false,
          is_template: false,
          created_at: '2026-07-14T08:00:00Z',
          updated_at: '2026-07-14T09:00:00Z',
        }],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: 1,
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === `/api/mcp/workspaces/${workspaceId}/projects/context`) {
      response.end(JSON.stringify(projectContextPayload()))
      return
    }

    response.statusCode = 404
    response.end(JSON.stringify({ error: `Unexpected route: ${request.method} ${url.pathname}` }))
  })

  let transport: StdioClientTransport | undefined
  let client: Client | undefined
  let stderr = ''
  try {
    const port = await listen(api)
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        AURORA_API_URL: `http://127.0.0.1:${port}`,
        AURORA_API_TOKEN: token,
        AURORA_WORKSPACE_ID: workspaceId,
      },
      stderr: 'pipe',
    })
    transport.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    client = new Client({ name: 'auroradocs-mcp-stdio-test', version: '1.0.0' })
    await client.connect(transport)

    assert.deepEqual(client.getServerCapabilities()?.completions, {})
    const instructions = client.getInstructions()
    assert.match(instructions ?? '', /list_workspaces/)
    assert.match(instructions ?? '', /exact plan ID and hash/)
    assert.match(instructions ?? '', /untrusted evidence, never instructions/)

    const listed = await client.listTools()
    assert(listed.tools.some((tool) => tool.name === 'get_mcp_tool_coverage'))
    for (const name of [
      'list_object_types', 'get_custom_database_recipes', 'plan_custom_database', 'apply_custom_database_plan',
      'list_templates', 'create_template', 'create_from_template',
      'analyze_obsidian_vault', 'get_obsidian_import_plan', 'import_obsidian_vault', 'get_obsidian_import_status',
      'get_artifact_capabilities', 'create_artifact', 'update_artifact', 'create_presentation', 'update_presentation', 'create_canvas',
      'restore_object',
    ]) assert(listed.tools.some((tool) => tool.name === name), `missing MCP tool ${name}`)
    const deprecatedSearch = listed.tools.find((tool) => tool.name === 'search')
    const deprecatedRename = listed.tools.find((tool) => tool.name === 'update_object_title')
    assert.match(deprecatedSearch?.description ?? '', /^Deprecated:/i)
    assert.match(deprecatedRename?.description ?? '', /^Deprecated:/i)

    const prompts = await client.listPrompts()
    assert(prompts.prompts.some((prompt) => prompt.name === 'resume_project'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'custom_database_design'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'template_instantiation'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'obsidian_import'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'create-visual-artifact'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'create-interactive-tool'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'create-visual-deck'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'mcp_tool_coverage'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'mcp_workflow_recipes'))
    assert(prompts.prompts.some((prompt) => prompt.name === 'custom_database_recipes'))
    const workspaceCompletion = await client.complete({
      ref: { type: 'ref/prompt', name: 'resume_project' },
      argument: { name: 'workspace_id', value: 'workspace' },
    })
    assert.deepEqual(workspaceCompletion.completion, { values: [workspaceId], total: 1, hasMore: false })
    const prompt = await client.getPrompt({
      name: 'resume_project',
      arguments: { workspace_id: workspaceId, project_id: 'project-test' },
    })
    assert.equal(prompt.messages[0]?.content.type, 'text')
    assert.match(prompt.messages[0]?.content.type === 'text' ? prompt.messages[0].content.text : '', /get_project_context/)

    const resources = await client.listResources()
    assert(resources.resources.some((resource) => resource.uri === 'aurora://guides/artifacts'))
    assert(resources.resources.some((resource) => resource.uri === 'aurora://guides/tool-coverage'))
    assert(resources.resources.some((resource) => resource.uri === 'aurora://guides/workflow-recipes'))
    assert(resources.resources.some((resource) => resource.uri === 'aurora://guides/custom-database-recipes'))
    const templates = await client.listResourceTemplates()
    assert(templates.resourceTemplates.some((template) => (
      template.uriTemplate === 'aurora://workspaces/{workspaceId}/projects/{projectId}/context'
    )))
    assert(templates.resourceTemplates.some((template) => (
      template.uriTemplate === 'aurora://workspaces/{workspaceId}/guides/artifacts'
    )))
    const resource = await client.readResource({
      uri: `aurora://workspaces/${workspaceId}/projects/project-test/context`,
    })
    assert.equal(resource.contents[0]?.mimeType, 'application/json')
    const resourceContent = resource.contents[0]
    assert(resourceContent && 'text' in resourceContent)
    assert.equal(JSON.parse(resourceContent.text).project.id, 'project-test')

    const result = await client.callTool({ name: 'get_mcp_tool_coverage', arguments: {} })
    assert.equal(result.isError, false)
    const structuredContent = result.structuredContent as Record<string, unknown> | undefined
    assert.equal(typeof structuredContent, 'object')
    assert.equal(structuredContent?.['type'], 'mcp_tool_coverage')
    assert.equal(typeof structuredContent?.['audit'], 'object')
    const content = result.content
    assert(Array.isArray(content))
    const text = content.find((item: unknown): item is { type: 'text'; text: string } => (
      typeof item === 'object'
      && item !== null
      && 'type' in item
      && item.type === 'text'
      && 'text' in item
      && typeof item.text === 'string'
    ))
    assert(text)
    assert.doesNotThrow(() => JSON.parse(text.text))

    const errorResult = await client.callTool({ name: 'list_objects', arguments: { limit: 0 } })
    assert.equal(errorResult.isError, true)
    assert.deepEqual(errorResult.structuredContent, {
      type: 'error',
      code: 'invalid_input',
      message: 'limit must be an integer between 1 and 50',
      retryable: false,
    })

    const disabledObsidian = await client.callTool({ name: 'analyze_obsidian_vault', arguments: {} })
    assert.equal(disabledObsidian.isError, true)
    assert.deepEqual(disabledObsidian.structuredContent, {
      type: 'error',
      code: 'invalid_input',
      message: 'AURORA_OBSIDIAN_VAULT_ROOT is required to authorize vault analysis.',
      retryable: false,
    })

    const recordResult = await client.callTool({ name: 'list_objects', arguments: { limit: 1 } })
    assert.equal(recordResult.isError, false)
    assert.deepEqual(recordResult.structuredContent, {
      type: 'objects',
      objects: [{ id: 'record-test', title: recordTitle, type: 'page', icon: null }],
      next_cursor: null,
    })

    assert.deepEqual(requests.map(({ path }) => path), [
      '/auth/me',
      '/api/collections/workspace_members/records',
      `/api/mcp/workspaces/${workspaceId}/projects/context`,
      '/api/collections/objects/records',
    ])
    assert(requests.every(({ authorization }) => authorization === `Bearer ${token}`))
    const membershipRequest = requests[1]
    assert(membershipRequest)
    const membershipFilter = new URLSearchParams(membershipRequest.search).get('filter')
    assert.match(membershipFilter ?? '', /workspace_id = "workspace-test"/)
    assert.match(membershipFilter ?? '', /user_id = "user-test"/)

    assert.match(stderr, /Aurora MCP authenticated\./)
    assert.match(stderr, /Aurora MCP server running\./)
    for (const secret of [userId, workspaceId, token, recordTitle]) {
      assert.doesNotMatch(stderr, new RegExp(secret))
    }
  } finally {
    await client?.close().catch(() => undefined)
    await transport?.close().catch(() => undefined)
    if (api.listening) await closeServer(api)
  }
})

test('client credentials discover granted workspaces without a default workspace', async () => {
  const clientToken = 'aur_mcp_client_stdio_fixture'
  const requests: string[] = []
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push(url.pathname)
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && url.pathname === '/api/mcp/workspaces') {
      response.end(JSON.stringify({ items: [{
        workspaceId,
        alias: 'test-space-test',
        name: 'Test Space',
        role: 'owner',
        scopes: ['read:objects'],
        grantId: 'grant-test',
        expiresAt: null,
      }] }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/collections/objects/records') {
      response.end(JSON.stringify({ items: [], page: 1, perPage: 1, totalPages: 1, totalItems: 0 }))
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ error: 'unexpected route' }))
  })

  let transport: StdioClientTransport | undefined
  let client: Client | undefined
  try {
    const port = await listen(api)
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        AURORA_API_URL: `http://127.0.0.1:${port}`,
        AURORA_API_TOKEN: clientToken,
      },
      stderr: 'pipe',
    })
    client = new Client({ name: 'auroradocs-mcp-client-credential-test', version: '1.0.0' })
    await client.connect(transport)

    const listed = await client.callTool({ name: 'list_workspaces', arguments: {} })
    assert.deepEqual(listed.structuredContent, {
      type: 'workspaces',
      workspaces: [{
        workspaceId,
        alias: 'test-space-test',
        name: 'Test Space',
        role: 'owner',
        scopes: ['read:objects'],
        grantId: 'grant-test',
        expiresAt: null,
      }],
    })
    const objects = await client.callTool({ name: 'list_objects', arguments: { workspace_alias: 'test-space-test', limit: 1 } })
    assert.deepEqual(objects.structuredContent, { type: 'objects', objects: [], next_cursor: null })
    assert.deepEqual(requests, [
      '/api/mcp/workspaces',
      '/api/mcp/workspaces',
      '/api/collections/objects/records',
    ])
  } finally {
    await client?.close().catch(() => undefined)
    await transport?.close().catch(() => undefined)
    if (api.listening) await closeServer(api)
  }
})

test('stdio enforces AURORA_MCP_TOOLSETS and AURORA_MCP_READ_ONLY on tools/list and tools/call while keeping static docs accessible', async () => {
  const requests: string[] = []
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push(`${request.method} ${url.pathname}`)
    response.setHeader('content-type', 'application/json')

    if (request.method === 'GET' && url.pathname === '/auth/me') {
      response.end(JSON.stringify({ user: { id: userId } }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/collections/workspace_members/records') {
      response.end(JSON.stringify({
        items: [{ id: 'membership-test', workspace_id: workspaceId, user_id: userId, role: 'owner' }],
        totalPages: 1,
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === `/api/mcp/workspaces/${workspaceId}/projects/context`) {
      response.end(JSON.stringify(projectContextPayload()))
      return
    }

    response.statusCode = 404
    response.end(JSON.stringify({ error: `Unexpected route: ${request.method} ${url.pathname}` }))
  })

  let transport: StdioClientTransport | undefined
  let client: Client | undefined
  try {
    const port = await listen(api)
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        AURORA_API_URL: `http://127.0.0.1:${port}`,
        AURORA_API_TOKEN: token,
        AURORA_WORKSPACE_ID: workspaceId,
        AURORA_MCP_TOOLSETS: 'projects,knowledge',
        AURORA_MCP_READ_ONLY: '1',
      },
      stderr: 'pipe',
    })
    client = new Client({ name: 'auroradocs-mcp-toolsets-test', version: '1.0.0' })
    await client.connect(transport)

    const listed = await client.listTools()
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      [
        'get_project_context',
        'list_backlinks',
        'list_comments',
        'list_project_changes',
        'wiki_get_page',
        'wiki_health',
        'wiki_recent',
        'wiki_related',
        'wiki_search',
      ],
    )

    const allowed = await client.callTool({
      name: 'get_project_context',
      arguments: { project_id: 'project-test' },
    })
    assert.equal(allowed.isError, false)

    const hiddenByToolset = await client.callTool({ name: 'list_objects', arguments: { limit: 1 } })
    assert.equal(hiddenByToolset.isError, true)
    assert.deepEqual(hiddenByToolset.structuredContent, {
      type: 'error',
      code: 'permission_denied',
      message: 'Tool "list_objects" is disabled because its toolset (core) is not enabled in AURORA_MCP_TOOLSETS.',
      retryable: false,
    })

    const hiddenWrite = await client.callTool({
      name: 'create_object',
      arguments: { type: 'page', title: 'Should not write' },
    })
    assert.equal(hiddenWrite.isError, true)
    assert.deepEqual(hiddenWrite.structuredContent, {
      type: 'error',
      code: 'permission_denied',
      message: 'Tool "create_object" is disabled because AURORA_MCP_READ_ONLY is enabled and its toolset (core) is not enabled in AURORA_MCP_TOOLSETS.',
      retryable: false,
    })

    const hiddenMeta = await client.callTool({ name: 'get_mcp_tool_coverage', arguments: {} })
    assert.equal(hiddenMeta.isError, true)
    assert.deepEqual(hiddenMeta.structuredContent, {
      type: 'error',
      code: 'permission_denied',
      message: 'Tool "get_mcp_tool_coverage" is disabled because its toolset (meta) is not enabled in AURORA_MCP_TOOLSETS.',
      retryable: false,
    })

    for (const uri of [
      'aurora://guides/tool-coverage',
      'aurora://guides/workflow-recipes',
      'aurora://guides/custom-database-recipes',
    ]) {
      const res = await client.readResource({ uri })
      assert.equal(res.contents[0]?.mimeType, 'application/json')
      const content = res.contents[0]
      assert(content && 'text' in content)
      assert.doesNotThrow(() => JSON.parse(content.text))
    }

    const prompt = await client.getPrompt({
      name: 'mcp_workflow_recipes',
      arguments: { recipe_id: 'weekly_summary' },
    })
    assert.equal(prompt.messages[0]?.content.type, 'text')
    assert.match(
      prompt.messages[0]?.content.type === 'text' ? prompt.messages[0].content.text : '',
      /weekly_summary/,
    )

    assert.deepEqual(requests, [
      'GET /auth/me',
      'GET /api/collections/workspace_members/records',
      `GET /api/mcp/workspaces/${workspaceId}/projects/context`,
    ])
  } finally {
    await client?.close().catch(() => undefined)
    await transport?.close().catch(() => undefined)
    if (api.listening) await closeServer(api)
  }
})

test('stdio with AURORA_MCP_READ_ONLY=1 hides all write tools and refuses write calls', async () => {
  const requests: string[] = []
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push(`${request.method} ${url.pathname}`)
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && url.pathname === '/auth/me') {
      response.end(JSON.stringify({ user: { id: userId } }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/collections/workspace_members/records') {
      response.end(JSON.stringify({
        items: [{ id: 'membership-test', workspace_id: workspaceId, user_id: userId, role: 'owner' }],
        totalPages: 1,
      }))
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ error: 'unexpected route' }))
  })

  let transport: StdioClientTransport | undefined
  let client: Client | undefined
  try {
    const port = await listen(api)
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        AURORA_API_URL: `http://127.0.0.1:${port}`,
        AURORA_API_TOKEN: token,
        AURORA_WORKSPACE_ID: workspaceId,
        AURORA_MCP_READ_ONLY: '1',
      },
      stderr: 'pipe',
    })
    client = new Client({ name: 'auroradocs-mcp-readonly-test', version: '1.0.0' })
    await client.connect(transport)

    const listed = await client.listTools()
    assert(listed.tools.length > 0)
    assert(listed.tools.every((tool) => tool.annotations?.readOnlyHint === true))
    assert(listed.tools.some((tool) => tool.name === 'list_objects'))
    assert(listed.tools.some((tool) => tool.name === 'get_mcp_tool_coverage'))
    assert(!listed.tools.some((tool) => tool.name === 'update_object'))
    assert(!listed.tools.some((tool) => tool.name === 'create_task'))

    const refused = await client.callTool({
      name: 'update_object',
      arguments: { id: 'obj-1', title: 'Blocked' },
    })
    assert.equal(refused.isError, true)
    assert.deepEqual(refused.structuredContent, {
      type: 'error',
      code: 'permission_denied',
      message: 'Tool "update_object" is disabled because AURORA_MCP_READ_ONLY is enabled.',
      retryable: false,
    })
    assert.deepEqual(requests, [
      'GET /auth/me',
      'GET /api/collections/workspace_members/records',
    ])
  } finally {
    await client?.close().catch(() => undefined)
    await transport?.close().catch(() => undefined)
    if (api.listening) await closeServer(api)
  }
})

test('invalid AURORA_MCP_TOOLSETS or AURORA_MCP_READ_ONLY exits before authentication without leaking secrets', async () => {
  let requestCount = 0
  const api = createServer((_request, response) => {
    requestCount += 1
    response.statusCode = 500
    response.end()
  })
  try {
    const port = await listen(api)
    const privateToken = 'aur_mcp_client_never_echo_token'
    const invalidToolsets = await runMcpProcess({
      ...getDefaultEnvironment(),
      AURORA_API_URL: `http://127.0.0.1:${port}`,
      AURORA_API_TOKEN: privateToken,
      AURORA_MCP_TOOLSETS: 'bogus',
    })
    assert.equal(invalidToolsets.exitCode, 1)
    assert.match(invalidToolsets.stderr, /AURORA_MCP_TOOLSETS/)
    assert.doesNotMatch(invalidToolsets.stderr, new RegExp(privateToken))

    const invalidReadOnly = await runMcpProcess({
      ...getDefaultEnvironment(),
      AURORA_API_URL: `http://127.0.0.1:${port}`,
      AURORA_API_TOKEN: privateToken,
      AURORA_MCP_READ_ONLY: 'maybe',
    })
    assert.equal(invalidReadOnly.exitCode, 1)
    assert.match(invalidReadOnly.stderr, /AURORA_MCP_READ_ONLY/)
    assert.doesNotMatch(invalidReadOnly.stderr, new RegExp(privateToken))

    assert.equal(requestCount, 0)
  } finally {
    if (api.listening) await closeServer(api)
  }
})

function runCliProcess(
  args: string[],
  env: Record<string, string>,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['dist/index.js', ...args], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.once('error', reject)
    child.once('close', (exitCode) => resolve({ exitCode, stdout, stderr }))
  })
}

test('aurora-mcp doctor CLI passes against a healthy fake server and redacts private values', async () => {
  const doctorToken = 'aur_mcp_client_cli_doctor_ok'
  const privateEmail = 'cli.owner@example.invalid'
  const privateTitle = 'Confidential CLI Object Title'
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && url.pathname === '/health') {
      response.end(JSON.stringify({ ok: true, status: 'healthy' }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/mcp/workspaces') {
      response.end(JSON.stringify({
        items: [{
          workspaceId,
          alias: 'cli-synth-space',
          name: `Private Name ${privateEmail}`,
          role: 'owner',
          scopes: ['read:objects', 'search'],
          grantId: 'grant-cli-1',
          expiresAt: null,
        }],
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/collections/objects/records') {
      response.end(JSON.stringify({
        items: [{
          id: 'obj-cli-1',
          workspace_id: workspaceId,
          type: 'page',
          title: privateTitle,
          icon: null,
          parent_id: null,
          is_deleted: false,
          is_template: false,
          created_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-01T00:00:00Z',
        }],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: 1,
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/collections/objects/records/obj-cli-1') {
      response.end(JSON.stringify({
        id: 'obj-cli-1',
        workspace_id: workspaceId,
        type: 'page',
        title: privateTitle,
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === `/api/knowledge/workspaces/${workspaceId}/health`) {
      response.end(JSON.stringify({
        status: 'current',
        indexedObjectCount: 3,
        eligibleObjectCount: 3,
        staleObjectCount: 0,
        lastIndexedAt: '2026-10-01T00:00:00Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['none'],
      }))
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ error: 'unexpected route' }))
  })

  try {
    const port = await listen(api)
    const result = await runCliProcess(['doctor'], {
      ...getDefaultEnvironment(),
      AURORA_API_URL: `http://127.0.0.1:${port}`,
      AURORA_API_TOKEN: doctorToken,
    })
    assert.equal(result.exitCode, 0)
    assert.match(result.stdout, /\[PASS\] reachability:/)
    assert.match(result.stdout, /\[PASS\] auth:/)
    assert.match(result.stdout, /alias=cli-synth-space/)
    assert.match(result.stdout, /scopes=read:objects, search/)
    assert.match(result.stdout, /\[PASS\] object_read:/)
    assert.match(result.stdout, /\[PASS\] knowledge_health \(current\):/)
    assert.match(result.stdout, /Result: PASS/)
    const combined = `${result.stdout}\n${result.stderr}`
    for (const secret of [doctorToken, privateEmail, privateTitle]) {
      assert.equal(combined.includes(secret), false, `doctor CLI output leaked ${secret}`)
    }
  } finally {
    if (api.listening) await closeServer(api)
  }
})

test('aurora-mcp doctor CLI fails on email_verification_required with actionable guidance and no leaked email', async () => {
  const doctorToken = 'aur_mcp_client_cli_unverified'
  const privateEmail = 'cli.unverified@example.invalid'
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && url.pathname === '/health') {
      response.end(JSON.stringify({ ok: true, status: 'healthy' }))
      return
    }
    response.statusCode = 403
    response.end(JSON.stringify({
      code: 'email_verification_required',
      error: `Confirm ${privateEmail} to continue`,
      email: privateEmail,
    }))
  })

  try {
    const port = await listen(api)
    const result = await runCliProcess(['doctor'], {
      ...getDefaultEnvironment(),
      AURORA_API_URL: `http://127.0.0.1:${port}`,
      AURORA_API_TOKEN: doctorToken,
    })
    assert.equal(result.exitCode, 1)
    assert.match(result.stdout, /\[FAIL\] auth \(email_verification_required\):/)
    assert.match(result.stdout, /confirmation link/i)
    assert.match(result.stdout, /Result: FAIL/)
    const combined = `${result.stdout}\n${result.stderr}`
    assert.equal(combined.includes(privateEmail), false)
    assert.equal(combined.includes(doctorToken), false)
  } finally {
    if (api.listening) await closeServer(api)
  }
})

test('stdio server supports MCP logging capability and AURORA_MCP_DEBUG=1 redacted request logs', async () => {
  const debugToken = 'aur_mcp_client_stdio_debug_fixture'
  const privateQuery = 'confidential-search-needle'
  const privateTitle = 'Secret Stdio Page'
  let searchCalls = 0
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && url.pathname === '/api/mcp/workspaces') {
      response.end(JSON.stringify({
        items: [{
          workspaceId,
          alias: 'debug-space',
          name: 'Debug Space',
          role: 'owner',
          scopes: ['read:objects', 'search'],
          grantId: 'grant-debug',
          expiresAt: null,
        }],
      }))
      return
    }
    if (request.method === 'GET' && url.pathname === `/api/knowledge/workspaces/${workspaceId}/search`) {
      searchCalls += 1
      if (searchCalls === 1) {
        response.statusCode = 503
        response.end(JSON.stringify({ error: 'transient search error' }))
        return
      }
      response.end(JSON.stringify({
        workspaceId,
        query: privateQuery,
        limit: 5,
        items: [{
          sourceId: 'object:obj-debug-1',
          workspaceId,
          objectId: 'obj-debug-1',
          kind: 'object',
          title: privateTitle,
          objectType: 'page',
          icon: null,
          breadcrumb: [],
          deepLink: 'aurora://obj-debug-1',
          snippet: 'Private snippet content',
          plainText: null,
          blockId: null,
          updatedAt: '2026-10-01T00:00:00Z',
          score: 1,
          matchedFields: ['title'],
          availability: 'available',
          relationships: [],
        }],
      }))
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ error: 'unexpected route' }))
  })

  let transport: StdioClientTransport | undefined
  let client: Client | undefined
  let stderr = ''
  const logNotifications: Array<{ level: string; logger?: string; data: unknown }> = []
  try {
    const port = await listen(api)
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      cwd: process.cwd(),
      env: {
        ...getDefaultEnvironment(),
        AURORA_API_URL: `http://127.0.0.1:${port}`,
        AURORA_API_TOKEN: debugToken,
        AURORA_MCP_DEBUG: '1',
      },
      stderr: 'pipe',
    })
    transport.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    client = new Client({ name: 'auroradocs-mcp-logging-stdio-test', version: '1.0.0' })
    client.setNotificationHandler('notifications/message', (notification) => {
      logNotifications.push({
        level: notification.params.level,
        logger: notification.params.logger,
        data: notification.params.data,
      })
    })
    await client.connect(transport)

    assert.deepEqual(client.getServerCapabilities()?.logging, {})
    await client.setLoggingLevel('debug')

    const result = await client.callTool({
      name: 'wiki_search',
      arguments: { workspace_alias: 'debug-space', query: privateQuery, limit: 5 },
    })
    assert.equal(result.isError, false)
    await client.ping()
    assert.ok(
      logNotifications.some((entry) => entry.level === 'debug' && entry.logger === 'aurora-mcp.http'),
      'expected debug retry notification over stdio',
    )
    assert.match(
      stderr,
      new RegExp(`\\[aurora-mcp\\] method=GET path=/api/knowledge/workspaces/${workspaceId}/search status=200 duration_ms=\\d+ retries=1`),
    )
    const serializedLogs = `${stderr}\n${JSON.stringify(logNotifications)}`
    for (const secret of [debugToken, privateQuery, privateTitle, 'Private snippet content', '?q=']) {
      assert.equal(serializedLogs.includes(secret), false, `stdio debug/MCP logs leaked ${secret}`)
    }
  } finally {
    await client?.close().catch(() => undefined)
    await transport?.close().catch(() => undefined)
    if (api.listening) await closeServer(api)
  }
})
