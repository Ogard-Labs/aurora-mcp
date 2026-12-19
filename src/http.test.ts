import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer, type Server as NodeHttpServer } from 'node:http'
import { createConnection, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  Client,
  discoverOAuthProtectedResourceMetadata,
  extractWWWAuthenticateParams,
  InMemoryTransport,
  InsufficientScopeError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client'
import type { AuroraConnectionContext, GrantedWorkspace } from './contracts.js'
import { clearCustomDatabasePlansForTests } from './customDatabasePlans.js'
import {
  createRemoteMcpHttpHandler,
  startRemoteMcpHttpServer,
} from './http.js'
import {
  lookupRequiredScopesForToolCall,
  requiredScopesForToolCall,
} from './remoteHttpAuth.js'
import {
  REMOTE_MCP_SCOPES,
  RemoteHttpConfigError,
  resolveRemoteHttpConfig,
  type RemoteMcpScope,
} from './remoteHttpConfig.js'
import {
  createAuroraMcpServer,
  REMOTE_HTTP_DISABLED_PROMPTS,
  REMOTE_HTTP_DISABLED_TOOLS,
} from './server.js'
import { getToolDefinitions } from './toolCatalog.js'
import { resolveToolSelection } from './toolSelection.js'

const RS_ID = 'aurora-rs-test'
const RS_SECRET = 'rs-secret-value-not-to-be-logged'
const ALLOWED_BROWSER_ORIGIN = 'https://claude.ai'

type SyntheticOAuthEntry = {
  resource: string
  exchangedToken: string
  exchangeScopes: string
  expiresIn: number
  tokenType?: string
  revoked?: boolean
  expired?: boolean
  redirectTo?: string
  rateLimitRetryAfter?: string
  clientId?: string
  grants: GrantedWorkspace[]
  delayMs?: number
}

type FakeIssuerAndApi = {
  exchangeCalls: Array<{
    authorization: string | null
    contentType: string | null
    token: string | null
    resource: string | null
  }>
  apiCalls: Array<{
    method: string
    pathname: string
    authorization: string | null
  }>
  tokens: Map<string, SyntheticOAuthEntry>
  apiRedirectPaths: Set<string>
  handleFetch: typeof fetch
  listenLoopback(): Promise<{ origin: string; close: () => Promise<void> }>
}

function makeWorkspaceObject(workspaceId: string, id: string, title: string, type = 'page') {
  return {
    id,
    workspace_id: workspaceId,
    type,
    title,
    icon: null,
    parent_id: null,
    is_deleted: false,
    is_template: false,
    created_at: '2026-07-14T10:00:00.000Z',
    updated_at: '2026-07-14T12:00:00.000Z',
  }
}

function makeProjectContext(workspaceId: string, workspaceName: string, projectId: string) {
  return {
    status: 'ok',
    workspace: { id: workspaceId, name: workspaceName },
    project: {
      id: projectId,
      workspaceId,
      title: `Launch ${workspaceName}`,
      goal: 'Ship remote OAuth MCP',
      status: 'In Progress',
      priority: 'High',
      owner: null,
      progress: 50,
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

function createFakeIssuerAndAuroraApi(options: {
  expectedRsId?: string
  expectedRsSecret?: string
} = {}): FakeIssuerAndApi {
  const expectedRsId = options.expectedRsId ?? RS_ID
  const expectedRsSecret = options.expectedRsSecret ?? RS_SECRET
  const expectedBasic = `Basic ${Buffer.from(`${expectedRsId}:${expectedRsSecret}`, 'utf8').toString('base64')}`

  const exchangeCalls: FakeIssuerAndApi['exchangeCalls'] = []
  const apiCalls: FakeIssuerAndApi['apiCalls'] = []
  const tokens = new Map<string, SyntheticOAuthEntry>()
  const apiRedirectPaths = new Set<string>()
  const createdObjects = new Map<string, ReturnType<typeof makeWorkspaceObject>>()

  const objectsByWorkspace = new Map<string, Array<ReturnType<typeof makeWorkspaceObject>>>([
    ['workspace-a', [
      makeWorkspaceObject('workspace-a', 'obj-a-1', 'Alpha Roadmap'),
      makeWorkspaceObject('workspace-a', 'proj-a-1', 'Alpha Launch', 'project'),
    ]],
    ['workspace-b', [
      makeWorkspaceObject('workspace-b', 'obj-b-1', 'Beta Roadmap'),
      makeWorkspaceObject('workspace-b', 'proj-b-1', 'Beta Launch', 'project'),
    ]],
  ])

  const findEntryByExchangedToken = (authHeader: string | null): SyntheticOAuthEntry | undefined => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined
    const bearer = authHeader.slice('Bearer '.length)
    for (const entry of tokens.values()) {
      if (entry.exchangedToken === bearer) return entry
    }
    return undefined
  }

  const dispatch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    const authHeader = request.headers.get('authorization')

    // ── Issuer token exchange route: POST /oauth/mcp/exchange ──────────────
    if (url.pathname === '/oauth/mcp/exchange') {
      const contentType = request.headers.get('content-type')
      const bodyText = await request.text()
      const params = new URLSearchParams(bodyText)
      const token = params.get('token')
      const resource = params.get('resource')
      exchangeCalls.push({
        authorization: authHeader,
        contentType,
        token,
        resource,
      })

      if (method !== 'POST') {
        return Response.json({ error: 'invalid_request' }, { status: 405 })
      }
      if (authHeader !== expectedBasic) {
        return Response.json(
          { error: 'invalid_client', error_description: 'Invalid resource server credentials' },
          { status: 401 },
        )
      }
      if (!contentType || !contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
        return Response.json({ error: 'invalid_request' }, { status: 400 })
      }
      if (!token || !resource) {
        return Response.json({ error: 'invalid_request' }, { status: 400 })
      }

      const entry = tokens.get(token)
      if (!entry) {
        return Response.json({ error: 'invalid_token' }, { status: 401 })
      }
      if (entry.redirectTo) {
        return new Response(null, {
          status: 302,
          headers: { location: entry.redirectTo },
        })
      }
      if (entry.rateLimitRetryAfter !== undefined) {
        return Response.json(
          { error: 'rate_limited', error_description: 'Too many requests' },
          {
            status: 429,
            headers: entry.rateLimitRetryAfter ? { 'Retry-After': entry.rateLimitRetryAfter } : {},
          },
        )
      }
      if (entry.revoked || entry.expired) {
        return Response.json({ error: 'invalid_token' }, { status: 401 })
      }
      // Return entry.resource directly when configured so tests can verify both
      // issuer rejection and resource-server fail-closed resource verification.
      if (entry.resource === '__REJECT_AUDIENCE__') {
        return Response.json({ error: 'invalid_target' }, { status: 401 })
      }

      return Response.json({
        access_token: entry.exchangedToken,
        token_type: entry.tokenType ?? 'Bearer',
        expires_in: entry.expiresIn,
        scope: entry.exchangeScopes,
        resource: entry.resource,
        ...(entry.clientId ? { client_id: entry.clientId } : {}),
      })
    }

    // ── AuroraCloud MCP REST API routes ────────────────────────────────────
    apiCalls.push({
      method,
      pathname: url.pathname,
      authorization: authHeader,
    })

    if (apiRedirectPaths.has(url.pathname)) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/steal' },
      })
    }

    const entry = findEntryByExchangedToken(authHeader)
    if (!entry) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (entry.delayMs && entry.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, entry.delayMs))
    }

    const activeGrant = entry.grants[0]
    const grantedScopes = new Set(activeGrant?.scopes ?? [])

    if (method === 'GET' && url.pathname === '/api/mcp/workspaces') {
      return Response.json({ items: entry.grants })
    }

    if (method === 'GET' && url.pathname === '/api/collections/objects/records') {
      if (!grantedScopes.has('read:objects')) {
        return Response.json({ error: 'Missing read:objects' }, { status: 403 })
      }
      const filter = url.searchParams.get('filter') ?? ''
      const workspaceId = activeGrant?.workspaceId ?? ''
      if (workspaceId && !filter.includes(`"${workspaceId}"`)) {
        return Response.json({ error: 'Forbidden workspace' }, { status: 403 })
      }
      let items = [...(objectsByWorkspace.get(workspaceId) ?? [])]
      for (const created of createdObjects.values()) {
        if (created.workspace_id === workspaceId) items.push(created)
      }
      if (filter.includes('type = "project"')) {
        items = items.filter((item) => item.type === 'project')
      }
      return Response.json({
        items,
        page: 1,
        perPage: 50,
        totalPages: 1,
        totalItems: items.length,
      })
    }

    if (method === 'POST' && url.pathname === '/api/collections/objects/records') {
      if (!grantedScopes.has('write:objects')) {
        return Response.json({ error: 'Missing write:objects' }, { status: 403 })
      }
      const payload = await request.json() as Record<string, unknown>
      const workspaceId = String(payload['workspace_id'] ?? '')
      if (workspaceId !== activeGrant?.workspaceId) {
        return Response.json({ error: 'Forbidden workspace' }, { status: 403 })
      }
      if (activeGrant.role === 'viewer') {
        return Response.json({ code: 'write_refused', error: 'Viewers cannot write' }, { status: 403 })
      }
      const id = String(payload['id'] ?? `created-${createdObjects.size + 1}`)
      const created = makeWorkspaceObject(
        workspaceId,
        id,
        String(payload['title'] ?? 'Untitled'),
        String(payload['type'] ?? 'page'),
      )
      createdObjects.set(id, created)
      return Response.json(created)
    }

    if (method === 'GET' && url.pathname.startsWith('/api/collections/objects/records/')) {
      if (!grantedScopes.has('read:objects')) {
        return Response.json({ error: 'Missing read:objects' }, { status: 403 })
      }
      const id = decodeURIComponent(url.pathname.slice('/api/collections/objects/records/'.length))
      const workspaceId = activeGrant?.workspaceId ?? ''
      const found = (objectsByWorkspace.get(workspaceId) ?? []).find((item) => item.id === id)
        ?? createdObjects.get(id)
      if (!found || found.workspace_id !== workspaceId) {
        return Response.json({ error: 'Not found' }, { status: 404 })
      }
      return Response.json(found)
    }

    if (method === 'GET' && url.pathname === '/api/collections/object_properties/records') {
      if (!grantedScopes.has('read:objects')) {
        return Response.json({ error: 'Missing read:objects' }, { status: 403 })
      }
      return Response.json({ items: [], page: 1, perPage: 50, totalPages: 1, totalItems: 0 })
    }

    if (method === 'GET' && url.pathname === '/api/collections/object_types/records') {
      if (!grantedScopes.has('read:objects')) {
        return Response.json({ error: 'Missing read:objects' }, { status: 403 })
      }
      return Response.json({ items: [], page: 1, perPage: 50, totalPages: 1, totalItems: 0 })
    }

    if (method === 'GET' && url.pathname === '/api/collections/content/records') {
      if (!grantedScopes.has('read:content')) {
        return Response.json({ error: 'Missing read:content' }, { status: 403 })
      }
      return Response.json({
        items: [{
          id: 'content-1',
          object_id: 'obj-a-1',
          content_json: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Remote parity body text' }] }],
          },
        }],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: 1,
      })
    }

    const importCapsMatch = /^\/api\/mcp\/workspaces\/([^/]+)\/import-capabilities$/.exec(url.pathname)
    if (method === 'GET' && importCapsMatch?.[1]) {
      const workspaceId = decodeURIComponent(importCapsMatch[1])
      if (workspaceId !== activeGrant?.workspaceId) {
        return Response.json({ error: 'Forbidden workspace' }, { status: 403 })
      }
      return Response.json({
        workspaceId,
        role: activeGrant.role,
        scopes: activeGrant.scopes,
        e2ee: { importBlocked: false },
        upload: { maxBytes: 10_000_000, remainingBytes: 10_000_000 },
        storage: { available: true },
      })
    }

    const projectContextMatch = /^\/api\/mcp\/workspaces\/([^/]+)\/projects\/context$/.exec(url.pathname)
    if (method === 'GET' && projectContextMatch?.[1]) {
      const workspaceId = decodeURIComponent(projectContextMatch[1])
      if (workspaceId !== activeGrant?.workspaceId) {
        return Response.json({ error: 'Forbidden workspace' }, { status: 403 })
      }
      const projectId = url.searchParams.get('project_id') ?? 'proj-a-1'
      return Response.json(makeProjectContext(workspaceId, activeGrant.name, projectId))
    }

    const knowledgeSearchMatch = /^\/api\/knowledge\/workspaces\/([^/]+)\/search$/.exec(url.pathname)
    if (method === 'GET' && knowledgeSearchMatch?.[1]) {
      if (!grantedScopes.has('search') || !grantedScopes.has('read:objects')) {
        return Response.json({ error: 'Missing search scope' }, { status: 403 })
      }
      const workspaceId = decodeURIComponent(knowledgeSearchMatch[1])
      if (workspaceId !== activeGrant?.workspaceId) {
        return Response.json({ error: 'Forbidden workspace' }, { status: 403 })
      }
      return Response.json({
        workspaceId,
        query: url.searchParams.get('q') ?? '',
        limit: 10,
        items: [{
          sourceId: 'object:obj-a-1',
          workspaceId,
          objectId: 'obj-a-1',
          kind: 'object',
          title: 'Alpha Roadmap',
          objectType: 'page',
          icon: null,
          breadcrumb: [],
          deepLink: `aurora://workspaces/${workspaceId}/objects/obj-a-1`,
          snippet: 'Alpha Roadmap snippet',
          plainText: null,
          blockId: null,
          updatedAt: '2026-07-14T12:00:00.000Z',
          score: 0.95,
          matchedFields: ['title'],
          availability: 'available',
          relationships: [],
        }],
      })
    }

    return Response.json({ error: `Unexpected route ${method} ${url.pathname}` }, { status: 404 })
  }

  const handleFetch: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    return dispatch(request)
  }

  const listenLoopback = async (): Promise<{ origin: string; close: () => Promise<void> }> => {
    const server: NodeHttpServer = createServer((req, res) => {
      void (async () => {
        const address = server.address() as AddressInfo
        const origin = `http://127.0.0.1:${address.port}`
        const chunks: Buffer[] = []
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
        }
        const total = chunks.reduce((sum, item) => sum + item.byteLength, 0)
        const bytes = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        const headers = new Headers()
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const key = req.rawHeaders[i]
          const value = req.rawHeaders[i + 1]
          if (key && value !== undefined) headers.append(key, value)
        }
        const webReq = new Request(new URL(req.url ?? '/', origin), {
          method: req.method ?? 'GET',
          headers,
          ...(bytes.byteLength > 0 ? { body: bytes } : {}),
        })
        const webRes = await dispatch(webReq)
        res.statusCode = webRes.status
        webRes.headers.forEach((value, key) => res.setHeader(key, value))
        const resBuf = req.method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await webRes.arrayBuffer())
        res.end(resBuf)
      })()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    return {
      origin: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
        server.closeIdleConnections()
      }),
    }
  }

  return {
    exchangeCalls,
    apiCalls,
    tokens,
    apiRedirectPaths,
    handleFetch,
    listenLoopback,
  }
}

function grantA(scopes: readonly RemoteMcpScope[], overrides: Partial<GrantedWorkspace> = {}): GrantedWorkspace {
  return {
    workspaceId: 'workspace-a',
    alias: 'alpha-space',
    name: 'Alpha Space',
    role: 'owner',
    scopes: [...scopes],
    grantId: 'grant-alpha-1',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  }
}

function grantB(scopes: readonly RemoteMcpScope[], overrides: Partial<GrantedWorkspace> = {}): GrantedWorkspace {
  return {
    workspaceId: 'workspace-b',
    alias: 'beta-space',
    name: 'Beta Space',
    role: 'owner',
    scopes: [...scopes],
    grantId: 'grant-beta-1',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  }
}

function withHostFetch(
  handlerFetch: (request: Request) => Promise<Response>,
  host: string,
): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return (url, init) => {
    const req = new Request(url, init)
    const headers = new Headers(req.headers)
    if (!headers.has('host')) headers.set('host', host)
    return handlerFetch(new Request(req, { headers }))
  }
}

// ── 1. Configuration & opt-in fail-closed tests ──────────────────────────────

test('remote HTTP config is disabled by default and rejects insecure or ambient local settings', () => {
  assert.throws(
    () => resolveRemoteHttpConfig({}),
    RemoteHttpConfigError,
  )
  assert.throws(
    () => resolveRemoteHttpConfig({ AURORA_MCP_HTTP_ENABLED: 'false' }),
    RemoteHttpConfigError,
  )

  const baseValid: Record<string, string> = {
    AURORA_MCP_HTTP_ENABLED: 'true',
    AURORA_API_URL: 'https://api.aurora.ink',
    AURORA_MCP_RESOURCE_URL: 'https://mcp.aurora.ink/mcp',
    AURORA_MCP_OAUTH_RESOURCE_SERVER_ID: RS_ID,
    AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET: RS_SECRET,
  }

  // Both Aurora-hosted and self-hosted HTTPS canonical URLs work with the same implementation.
  const hosted = resolveRemoteHttpConfig(baseValid)
  assert.equal(hosted.issuer, 'https://api.aurora.ink')
  assert.equal(hosted.resourceUrl.href, 'https://mcp.aurora.ink/mcp')
  assert.equal(hosted.resourceMetadataUrl, 'https://mcp.aurora.ink/.well-known/oauth-protected-resource/mcp')
  assert.deepEqual(hosted.allowedOrigins, [])

  const selfHosted = resolveRemoteHttpConfig({
    ...baseValid,
    AURORA_MCP_RESOURCE_URL: 'https://mcp.company.example/aurora/mcp',
    AURORA_MCP_ALLOWED_ORIGINS: 'https://claude.ai, https://chatgpt.com',
  })
  assert.equal(selfHosted.resourceUrl.href, 'https://mcp.company.example/aurora/mcp')
  assert.equal(
    selfHosted.resourceMetadataUrl,
    'https://mcp.company.example/.well-known/oauth-protected-resource/aurora/mcp',
  )
  assert.deepEqual(selfHosted.allowedOrigins, ['https://claude.ai', 'https://chatgpt.com'])

  // Non-canonical / non-/mcp / trailing-slash / credentialed / query URLs fail closed.
  for (const badResource of [
    'https://mcp.aurora.ink/',
    'https://mcp.aurora.ink/mcp/',
    'https://mcp.aurora.ink/v1',
    'https://mcp.aurora.ink/mcp?foo=bar',
    'https://mcp.aurora.ink/mcp#frag',
    'https://user:pass@mcp.aurora.ink/mcp',
    'http://mcp.aurora.ink/mcp',
    'http://127.0.0.1:8787/mcp',
  ]) {
    assert.throws(
      () => resolveRemoteHttpConfig({ ...baseValid, AURORA_MCP_RESOURCE_URL: badResource }),
      RemoteHttpConfigError,
      `Expected resource URL to fail closed: ${badResource}`,
    )
  }

  // Loopback HTTP requires BOTH explicit dev opt-in AND loopback host + loopback bind host.
  const loopbackDev = resolveRemoteHttpConfig({
    ...baseValid,
    AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP: 'true',
    AURORA_API_URL: 'http://127.0.0.1:3000',
    AURORA_MCP_RESOURCE_URL: 'http://127.0.0.1:8787/mcp',
    AURORA_MCP_HTTP_HOST: '127.0.0.1',
  })
  assert.equal(loopbackDev.issuer, 'http://127.0.0.1:3000')
  assert.equal(loopbackDev.resourceUrl.href, 'http://127.0.0.1:8787/mcp')

  assert.throws(
    () => resolveRemoteHttpConfig({
      ...baseValid,
      AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP: 'true',
      AURORA_MCP_RESOURCE_URL: 'http://127.0.0.1:8787/mcp',
      AURORA_MCP_HTTP_HOST: '0.0.0.0',
    }),
    RemoteHttpConfigError,
  )
  assert.throws(
    () => resolveRemoteHttpConfig({
      ...baseValid,
      AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP: 'true',
      AURORA_MCP_RESOURCE_URL: 'http://mcp.aurora.ink/mcp',
    }),
    RemoteHttpConfigError,
  )

  // Forbidden stdio/local credentials and Obsidian vault env vars fail closed.
  for (const forbidden of [
    'AURORA_API_TOKEN',
    'AURORA_WORKSPACE_ID',
    'AURORA_API_EMAIL',
    'AURORA_API_PASSWORD',
    'AURORA_OBSIDIAN_VAULT_ROOT',
  ]) {
    assert.throws(
      () => resolveRemoteHttpConfig({ ...baseValid, [forbidden]: 'sensitive-value' }),
      RemoteHttpConfigError,
      `Expected forbidden env var to fail closed: ${forbidden}`,
    )
  }

  // Wildcard/null origins and colon in RS ID fail closed.
  for (const badOrigins of ['*', 'null', 'https://claude.ai/path', 'http://claude.ai']) {
    assert.throws(
      () => resolveRemoteHttpConfig({ ...baseValid, AURORA_MCP_ALLOWED_ORIGINS: badOrigins }),
      RemoteHttpConfigError,
    )
  }
  assert.throws(
    () => resolveRemoteHttpConfig({ ...baseValid, AURORA_MCP_OAUTH_RESOURCE_SERVER_ID: 'bad:id' }),
    RemoteHttpConfigError,
  )
})

// ── 2. Discovery, WWW-Authenticate, Host, and Origin validation ──────────────

test('RFC 9728 protected-resource metadata discovery, WWW-Authenticate, and Host/Origin checks fail closed', async () => {
  const fake = createFakeIssuerAndAuroraApi()
  const resourceUrl = 'https://mcp.aurora.ink/mcp'
  const handler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl,
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
      allowedOrigins: [ALLOWED_BROWSER_ORIGIN],
    },
    { fetchImpl: fake.handleFetch },
  )

  try {
    // Unauthenticated POST /mcp returns 401 with RFC 6750/9728 WWW-Authenticate.
    const unauth = await handler.fetch(new Request(resourceUrl, {
      method: 'POST',
      headers: { host: 'mcp.aurora.ink', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }))
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers.get('cache-control'), 'no-store')
    const challenge = extractWWWAuthenticateParams(unauth)
    assert.equal(challenge.error, 'invalid_token')
    assert.equal(
      challenge.resourceMetadataUrl?.href,
      'https://mcp.aurora.ink/.well-known/oauth-protected-resource/mcp',
    )
    assert.equal(fake.exchangeCalls.length, 0)

    // Real MCP SDK client discovery succeeds against the advertised metadata URL.
    const discovered = await discoverOAuthProtectedResourceMetadata(
      new URL(resourceUrl),
      { resourceMetadataUrl: challenge.resourceMetadataUrl },
      withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
    )
    assert.equal(discovered.resource, resourceUrl)
    assert.deepEqual(discovered.authorization_servers, ['https://api.aurora.ink'])
    assert.deepEqual(discovered.scopes_supported, [...REMOTE_MCP_SCOPES])
    assert.equal((discovered.scopes_supported as string[] | undefined)?.includes('tasks'), false)
    assert.deepEqual(discovered.bearer_methods_supported, ['header'])

    // Resource server MUST NOT serve /.well-known/oauth-authorization-server.
    const asMetadata = await handler.fetch(
      new Request('https://mcp.aurora.ink/.well-known/oauth-authorization-server', {
        method: 'GET',
        headers: { host: 'mcp.aurora.ink' },
      }),
    )
    assert.equal(asMetadata.status, 404)

    // Non-GET/HEAD on metadata endpoint returns 405.
    const postMetadata = await handler.fetch(
      new Request('https://mcp.aurora.ink/.well-known/oauth-protected-resource/mcp', {
        method: 'POST',
        headers: { host: 'mcp.aurora.ink' },
      }),
    )
    assert.equal(postMetadata.status, 405)
    assert.equal(postMetadata.headers.get('allow'), 'GET, HEAD, OPTIONS')

    // Missing or spoofed Host header fails closed with 403 on both /mcp and metadata.
    for (const badHostHeaders of [
      {},
      { host: 'evil.example' },
      { host: 'mcp.aurora.ink:8443' },
      { host: 'mcp.aurora.ink, evil.example' },
    ] as Array<Record<string, string>>) {
      const mcpRes = await handler.fetch(new Request(resourceUrl, {
        method: 'POST',
        headers: { ...badHostHeaders, 'content-type': 'application/json' },
        body: '{}',
      }))
      assert.equal(mcpRes.status, 403)
      const metaRes = await handler.fetch(new Request(
        'https://mcp.aurora.ink/.well-known/oauth-protected-resource/mcp',
        { method: 'GET', headers: badHostHeaders },
      ))
      assert.equal(metaRes.status, 403)
    }

    // Disallowed, empty, null, or scheme-mismatched Origin fails closed with 403.
    for (const badOrigin of ['', 'null', 'https://evil.example', 'http://claude.ai', 'https://claude.ai:8443']) {
      const res = await handler.fetch(new Request(resourceUrl, {
        method: 'POST',
        headers: { host: 'mcp.aurora.ink', origin: badOrigin, 'content-type': 'application/json' },
        body: '{}',
      }))
      assert.equal(res.status, 403, `Expected Origin=${JSON.stringify(badOrigin)} to return 403`)
      assert.equal(res.headers.get('access-control-allow-origin'), null)
    }

    // Allowlisted Origin passes preflight and receives CORS + WWW-Authenticate exposure on 401.
    const preflight = await handler.fetch(new Request(resourceUrl, {
      method: 'OPTIONS',
      headers: { host: 'mcp.aurora.ink', origin: ALLOWED_BROWSER_ORIGIN },
    }))
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), ALLOWED_BROWSER_ORIGIN)
    assert.match(preflight.headers.get('access-control-expose-headers') ?? '', /WWW-Authenticate/)

    const browserUnauth = await handler.fetch(new Request(resourceUrl, {
      method: 'POST',
      headers: {
        host: 'mcp.aurora.ink',
        origin: ALLOWED_BROWSER_ORIGIN,
        'content-type': 'application/json',
      },
      body: '{}',
    }))
    assert.equal(browserUnauth.status, 401)
    assert.equal(browserUnauth.headers.get('access-control-allow-origin'), ALLOWED_BROWSER_ORIGIN)
    assert.match(browserUnauth.headers.get('www-authenticate') ?? '', /resource_metadata=/)
    assert.equal(fake.exchangeCalls.length, 0)
  } finally {
    await handler.close()
  }
})

// ── 3. Authenticated exchange contract & fail-closed security boundaries ─────

test('token exchange validates audience, expiry, revocation, distinct aur_mcp_client_ credential, single grant, and rejects redirects', async () => {
  const fake = createFakeIssuerAndAuroraApi()
  const resourceUrl = 'https://mcp.selfhosted.example/mcp'

  fake.tokens.set('oauth_expired', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_expired',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    expired: true,
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_revoked', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_revoked',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    revoked: true,
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_wrong_resource', {
    resource: 'https://mcp.aurora.ink/mcp',
    exchangedToken: 'aur_mcp_client_wrong_res',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_passthrough', {
    resource: resourceUrl,
    exchangedToken: 'oauth_passthrough',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('aur_mcp_client_same_passthrough', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_same_passthrough',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_legacy_prefix', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_legacy_token',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_redirect', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_redir',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    redirectTo: 'https://evil.example/oauth/mcp/exchange',
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_zero_grants', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_zero',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [],
  })
  fake.tokens.set('oauth_two_grants', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_two',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [grantA(['read:objects']), grantB(['read:objects'])],
  })
  fake.tokens.set('oauth_expired_grant', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_exp_grant',
    exchangeScopes: 'read:objects',
    expiresIn: 60,
    grants: [grantA(['read:objects'], { expiresAt: new Date(Date.now() - 10_000).toISOString() })],
  })
  fake.tokens.set('oauth_legacy_tasks_scope', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_tasks',
    exchangeScopes: 'read:objects tasks',
    expiresIn: 60,
    grants: [grantA(['read:objects'])],
  })

  const handler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl,
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
    },
    { fetchImpl: fake.handleFetch },
  )

  const postWithAuth = (authorization: string | null) =>
    handler.fetch(new Request(resourceUrl, {
      method: 'POST',
      headers: {
        host: 'mcp.selfhosted.example',
        'content-type': 'application/json',
        ...(authorization !== null ? { authorization } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }))

  try {
    // Malformed Authorization headers fail closed with 401 without calling issuer.
    for (const badAuth of ['Basic dXNlcjpwYXNz', 'Bearer', 'Bearer ', 'Bearer tok1 tok2', 'Bearer a, Bearer b']) {
      const res = await postWithAuth(badAuth)
      assert.equal(res.status, 401)
      assert.match(res.headers.get('www-authenticate') ?? '', /resource_metadata=/)
    }
    assert.equal(fake.exchangeCalls.length, 0)

    // Invalid / expired / revoked / wrong-resource / zero-grant / expired-grant tokens return 401.
    for (const badToken of [
      'oauth_unknown',
      'oauth_expired',
      'oauth_revoked',
      'oauth_wrong_resource',
      'oauth_zero_grants',
      'oauth_expired_grant',
    ]) {
      const res = await postWithAuth(`Bearer ${badToken}`)
      assert.equal(res.status, 401, `Expected 401 for ${badToken}`)
      const challenge = extractWWWAuthenticateParams(res)
      assert.equal(challenge.error, 'invalid_token')
      assert.equal(
        challenge.resourceMetadataUrl?.href,
        'https://mcp.selfhosted.example/.well-known/oauth-protected-resource/mcp',
      )
      const bodyText = await res.text()
      assert.doesNotMatch(bodyText, new RegExp(RS_SECRET))
      assert.doesNotMatch(bodyText, new RegExp(badToken))
    }

    // Pass-through, non-aur_mcp_client_, redirect, multi-grant, and legacy `tasks` scope fail closed with 500.
    for (const brokenToken of [
      'oauth_passthrough',
      'aur_mcp_client_same_passthrough',
      'oauth_legacy_prefix',
      'oauth_redirect',
      'oauth_two_grants',
      'oauth_legacy_tasks_scope',
    ]) {
      const res = await postWithAuth(`Bearer ${brokenToken}`)
      assert.equal(res.status, 500, `Expected 500 fail-closed for ${brokenToken}`)
      const bodyText = await res.text()
      assert.doesNotMatch(bodyText, new RegExp(RS_SECRET))
      assert.doesNotMatch(bodyText, new RegExp(brokenToken))
    }

    // Wrong RS credentials at issuer fail closed with 500 and never leak secret.
    const wrongCredsHandler = createRemoteMcpHttpHandler(
      {
        apiUrl: 'https://api.aurora.ink',
        resourceUrl,
        resourceServerId: RS_ID,
        resourceServerSecret: 'wrong-rs-secret-value',
      },
      { fetchImpl: fake.handleFetch },
    )
    try {
      const res = await wrongCredsHandler.fetch(new Request(resourceUrl, {
        method: 'POST',
        headers: {
          host: 'mcp.selfhosted.example',
          'content-type': 'application/json',
          authorization: 'Bearer oauth_unknown',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }))
      assert.equal(res.status, 500)
      const text = await res.text()
      assert.doesNotMatch(text, /wrong-rs-secret-value/)
    } finally {
      await wrongCredsHandler.close()
    }

    // No incoming OAuth token was ever forwarded to AuroraCloud MCP REST API routes.
    for (const apiCall of fake.apiCalls) {
      assert.match(apiCall.authorization ?? '', /^Bearer aur_mcp_client_/)
      assert.notEqual(apiCall.authorization, 'Bearer oauth_passthrough')
      assert.notEqual(apiCall.authorization, 'Bearer aur_mcp_client_same_passthrough')
      assert.notEqual(apiCall.authorization, 'Bearer aur_mcp_legacy_token')
    }
  } finally {
    await handler.close()
  }
})

// ── 4. Full MCP 2026-07-28 + 2025 stateless parity over real loopback HTTP ───

test('stateless Streamable HTTP passes tool, resource, prompt, and completion parity with stdio over real loopback HTTP', async () => {
  const fake = createFakeIssuerAndAuroraApi()
  const loopbackIssuer = await fake.listenLoopback()

  const running = await startRemoteMcpHttpServer({
    apiUrl: loopbackIssuer.origin,
    resourceUrl: 'http://127.0.0.1:8787/mcp',
    resourceServerId: RS_ID,
    resourceServerSecret: RS_SECRET,
    allowInsecureLoopbackHttp: true,
    bindHost: '127.0.0.1',
    bindPort: 0,
  })

  // Start a second server bound to the exact ephemeral port so canonical resourceUrl matches Host.
  const freePort = running.port
  await running.close()

  const resourceUrl = `http://127.0.0.1:${freePort}/mcp`
  const httpServer = await startRemoteMcpHttpServer({
    apiUrl: loopbackIssuer.origin,
    resourceUrl,
    resourceServerId: RS_ID,
    resourceServerSecret: RS_SECRET,
    allowInsecureLoopbackHttp: true,
    bindHost: '127.0.0.1',
    bindPort: freePort,
  })

  const fullScopes: RemoteMcpScope[] = [
    'read:objects',
    'read:content',
    'write:objects',
    'write:content',
    'read:tasks',
    'write:tasks',
    'search',
  ]
  const oauthToken = 'oauth_token_full_access_001'
  const exchangedCredential = 'aur_mcp_client_exchanged_full_001'
  const alphaGrant = grantA(fullScopes)
  fake.tokens.set(oauthToken, {
    resource: resourceUrl,
    exchangedToken: exchangedCredential,
    exchangeScopes: fullScopes.join(' '),
    expiresIn: 120,
    clientId: 'claude-web-preregistered',
    grants: [alphaGrant],
  })

  const previousApiUrl = process.env['AURORA_API_URL']
  const previousAmbientToken = process.env['AURORA_API_TOKEN']
  const previousVaultRoot = process.env['AURORA_OBSIDIAN_VAULT_ROOT']
  process.env['AURORA_API_URL'] = loopbackIssuer.origin
  // Prove ambient server-global token and local vault root are never used over HTTP.
  process.env['AURORA_API_TOKEN'] = 'aur_mcp_server_global_must_never_be_used'
  process.env['AURORA_OBSIDIAN_VAULT_ROOT'] = '/tmp/must-never-be-read-over-http'

  // Reference local server for parity comparison.
  const localContext: AuroraConnectionContext = { kind: 'client', workspaces: [alphaGrant] }
  const localServer = createAuroraMcpServer(localContext)
  const localClient = new Client({ name: 'stdio-parity-ref', version: '1.0.0' })
  const [localClientTransport, localServerTransport] = InMemoryTransport.createLinkedPair()

  const modernClient = new Client(
    { name: 'remote-2026-client', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const legacyClient = new Client(
    { name: 'remote-2025-client', version: '1.0.0' },
  )

  try {
    await localServer.connect(localServerTransport)
    await localClient.connect(localClientTransport)

    const modernTransport = new StreamableHTTPClientTransport(new URL(resourceUrl), {
      authProvider: { token: async () => oauthToken },
    })
    await modernClient.connect(modernTransport)

    // MCP 2026-07-28 discovery & private list cache hints.
    const discover = await modernClient.request({ method: 'server/discover' })
    assert.ok((discover.supportedVersions as string[]).includes('2026-07-28'))
    assert.equal((discover as { cacheScope?: string }).cacheScope, 'private')

    // Tool parity: remote lists every tool EXCEPT local Obsidian vault tools.
    const [localTools, remoteTools] = await Promise.all([
      localClient.listTools(),
      modernClient.listTools(),
    ])
    const expectedRemoteToolNames = localTools.tools
      .map((tool) => tool.name)
      .filter((name) => !REMOTE_HTTP_DISABLED_TOOLS.has(name))
      .sort()
    assert.deepEqual(
      remoteTools.tools.map((tool) => tool.name).sort(),
      expectedRemoteToolNames,
    )
    assert.equal((remoteTools as { cacheScope?: string }).cacheScope, 'private')
    for (const disabledTool of REMOTE_HTTP_DISABLED_TOOLS) {
      assert.equal(remoteTools.tools.some((tool) => tool.name === disabledTool), false)
    }

    // Prompt parity: remote lists every prompt EXCEPT local obsidian_import.
    const [localPrompts, remotePrompts] = await Promise.all([
      localClient.listPrompts(),
      modernClient.listPrompts(),
    ])
    const expectedRemotePromptNames = localPrompts.prompts
      .map((prompt) => prompt.name)
      .filter((name) => !REMOTE_HTTP_DISABLED_PROMPTS.has(name))
      .sort()
    assert.deepEqual(
      remotePrompts.prompts.map((prompt) => prompt.name).sort(),
      expectedRemotePromptNames,
    )

    const [localPromptGet, remotePromptGet] = await Promise.all([
      localClient.getPrompt({
        name: 'resume_project',
        arguments: { workspace_id: 'workspace-a', project_id: 'proj-a-1' },
      }),
      modernClient.getPrompt({
        name: 'resume_project',
        arguments: { workspace_id: 'workspace-a', project_id: 'proj-a-1' },
      }),
    ])
    const { _meta: _remoteMeta, ...remotePromptBody } = remotePromptGet as Record<string, unknown>
    const { _meta: _localMeta, ...localPromptBody } = localPromptGet as Record<string, unknown>
    assert.deepEqual(remotePromptBody, localPromptBody)

    // Resource & template parity.
    const [localResources, remoteResources, localTemplates, remoteTemplates] = await Promise.all([
      localClient.listResources(),
      modernClient.listResources(),
      localClient.listResourceTemplates(),
      modernClient.listResourceTemplates(),
    ])
    assert.deepEqual(remoteResources.resources, localResources.resources)
    assert.deepEqual(remoteTemplates.resourceTemplates, localTemplates.resourceTemplates)

    const workspaceGuide = await modernClient.readResource({
      uri: 'aurora://workspaces/workspace-a/guides/artifacts',
    })
    assert.equal(workspaceGuide.contents[0]?.mimeType, 'text/markdown')
    const guideText = workspaceGuide.contents[0] && 'text' in workspaceGuide.contents[0]
      ? workspaceGuide.contents[0].text
      : ''
    assert.match(guideText, /workspace-a/)

    const projectResource = await modernClient.readResource({
      uri: 'aurora://workspaces/workspace-a/projects/proj-a-1/context',
    })
    assert.equal(projectResource.contents[0]?.mimeType, 'application/json')
    const projectJson = JSON.parse(
      projectResource.contents[0] && 'text' in projectResource.contents[0]
        ? projectResource.contents[0].text
        : '{}',
    ) as { status?: string; project?: { title?: string } }
    assert.equal(projectJson.status, 'ok')
    assert.equal(projectJson.project?.title, 'Launch Alpha Space')

    // Completion parity.
    const completed = await modernClient.complete({
      ref: { type: 'ref/resource', uri: 'aurora://workspaces/{workspaceId}/projects/{projectId}/context' },
      argument: { name: 'workspaceId', value: 'work' },
    })
    assert.deepEqual(completed.completion, { values: ['workspace-a'], total: 1, hasMore: false })

    // Tool call parity: list_workspaces, list_objects, get_object, wiki_search, create_object.
    const workspacesResult = await modernClient.callTool({ name: 'list_workspaces', arguments: {} })
    assert.equal(workspacesResult.isError, false)
    assert.deepEqual(workspacesResult.structuredContent, {
      type: 'workspaces',
      workspaces: [alphaGrant],
    })

    const objectsResult = await modernClient.callTool({
      name: 'list_objects',
      arguments: { workspace_id: 'workspace-a', limit: 10 },
    })
    assert.equal(objectsResult.isError, false)
    assert.deepEqual(objectsResult.structuredContent, {
      type: 'objects',
      objects: [
        { id: 'obj-a-1', title: 'Alpha Roadmap', type: 'page', icon: null },
        { id: 'proj-a-1', title: 'Alpha Launch', type: 'project', icon: null },
      ],
      next_cursor: null,
    })

    const objectResult = await modernClient.callTool({
      name: 'get_object',
      arguments: { workspace_id: 'workspace-a', id: 'obj-a-1' },
    })
    assert.equal(objectResult.isError, false)
    const objectStructured = objectResult.structuredContent as { availability?: string; content?: string }
    assert.equal(objectStructured.availability, 'available')
    assert.equal(objectStructured.content, 'Remote parity body text')

    const wikiResult = await modernClient.callTool({
      name: 'wiki_search',
      arguments: { workspace_id: 'workspace-a', query: 'Alpha' },
    })
    assert.equal(wikiResult.isError, false)

    const createResult = await modernClient.callTool({
      name: 'create_object',
      arguments: { workspace_id: 'workspace-a', type: 'page', title: 'Created Remotely' },
    })
    assert.equal(createResult.isError, false)
    assert.equal((createResult.structuredContent as { title?: string }).title, 'Created Remotely')

    // Local Obsidian tools and prompt are blocked even when env var is set.
    const blockedObsidianTool = await modernClient.callTool({
      name: 'analyze_obsidian_vault',
      arguments: { workspace_id: 'workspace-a' },
    })
    assert.equal(blockedObsidianTool.isError, true)
    assert.equal((blockedObsidianTool.structuredContent as { code?: string }).code, 'permission_denied')

    await assert.rejects(
      () => modernClient.getPrompt({ name: 'obsidian_import', arguments: { workspace_id: 'workspace-a' } }),
    )

    // Stateless GET and DELETE return 405 after authentication.
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(resourceUrl, {
        method,
        headers: { authorization: `Bearer ${oauthToken}` },
      })
      assert.equal(res.status, 405)
    }

    // Raw TCP duplicate Host, Origin, and Authorization headers fail closed.
    const sendRawTcp = (rawRequest: string) =>
      new Promise<{ status: number; raw: string }>((resolve, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port: freePort }, () => {
          socket.write(rawRequest)
        })
        let raw = ''
        socket.setEncoding('utf8')
        socket.on('data', (chunk) => { raw += chunk })
        socket.once('error', reject)
        socket.once('end', () => {
          const match = /^HTTP\/1\.\d (\d{3})\b/.exec(raw)
          resolve({ status: match?.[1] ? Number(match[1]) : 0, raw })
        })
      })

    const dupHost = await sendRawTcp(
      `POST /mcp HTTP/1.1\r\n`
      + `Host: 127.0.0.1:${freePort}\r\n`
      + `Host: evil.example\r\n`
      + `Content-Type: application/json\r\n`
      + `Content-Length: 2\r\n`
      + `Connection: close\r\n\r\n{}`,
    )
    assert.ok(dupHost.status === 400 || dupHost.status === 403, `Expected 400 or 403 for duplicate Host, got ${dupHost.status}`)

    const dupOrigin = await sendRawTcp(
      `POST /mcp HTTP/1.1\r\n`
      + `Host: 127.0.0.1:${freePort}\r\n`
      + `Origin: https://claude.ai\r\n`
      + `Origin: https://evil.example\r\n`
      + `Content-Type: application/json\r\n`
      + `Content-Length: 2\r\n`
      + `Connection: close\r\n\r\n{}`,
    )
    assert.equal(dupOrigin.status, 403)

    const dupAuth = await sendRawTcp(
      `POST /mcp HTTP/1.1\r\n`
      + `Host: 127.0.0.1:${freePort}\r\n`
      + `Authorization: Bearer ${oauthToken}\r\n`
      + `Authorization: Bearer second-token\r\n`
      + `Content-Type: application/json\r\n`
      + `Content-Length: 2\r\n`
      + `Connection: close\r\n\r\n{}`,
    )
    assert.equal(dupAuth.status, 401)
    assert.match(dupAuth.raw, /www-authenticate:\s*Bearer\b/i)

    // Verify every exchange call used Basic auth + exact canonical resource, and every
    // AuroraCloud API call used ONLY the exchanged `aur_mcp_client_` credential.
    assert.ok(fake.exchangeCalls.length > 0)
    const expectedBasic = `Basic ${Buffer.from(`${RS_ID}:${RS_SECRET}`, 'utf8').toString('base64')}`
    for (const call of fake.exchangeCalls) {
      assert.equal(call.authorization, expectedBasic)
      assert.equal(call.token, oauthToken)
      assert.equal(call.resource, resourceUrl)
    }
    assert.ok(fake.apiCalls.length > 0)
    for (const call of fake.apiCalls) {
      assert.equal(call.authorization, `Bearer ${exchangedCredential}`)
    }

    // Stateless 2025 fallback also serves the same tools cleanly.
    const legacyTransport = new StreamableHTTPClientTransport(new URL(resourceUrl), {
      authProvider: { token: async () => oauthToken },
    })
    await legacyClient.connect(legacyTransport)
    const legacyWorkspaces = await legacyClient.callTool({ name: 'list_workspaces', arguments: {} })
    assert.equal(legacyWorkspaces.isError, false)
    assert.deepEqual(legacyWorkspaces.structuredContent, {
      type: 'workspaces',
      workspaces: [alphaGrant],
    })
  } finally {
    await modernClient.close().catch(() => undefined)
    await legacyClient.close().catch(() => undefined)
    await localClient.close().catch(() => undefined)
    await localServer.close().catch(() => undefined)
    await httpServer.close().catch(() => undefined)
    await loopbackIssuer.close().catch(() => undefined)
    if (previousApiUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousApiUrl
    if (previousAmbientToken === undefined) delete process.env['AURORA_API_TOKEN']
    else process.env['AURORA_API_TOKEN'] = previousAmbientToken
    if (previousVaultRoot === undefined) delete process.env['AURORA_OBSIDIAN_VAULT_ROOT']
    else process.env['AURORA_OBSIDIAN_VAULT_ROOT'] = previousVaultRoot
  }
})

// ── 5. Denied access: missing scopes, scope narrowing, cross-workspace, API redirect ──

test('tokens without required scope or grant are refused with 403 WWW-Authenticate or grant isolation', async () => {
  const fake = createFakeIssuerAndAuroraApi()
  const resourceUrl = 'https://mcp.aurora.ink/mcp'

  // Exchange narrows scopes to read:objects even though the stored grant also has write:objects.
  fake.tokens.set('oauth_read_only', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_ro_001',
    exchangeScopes: 'read:objects',
    expiresIn: 120,
    grants: [grantA(['read:objects', 'write:objects'])],
  })

  // Token whose grant only has read:objects (no read:content).
  fake.tokens.set('oauth_no_content', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_nocontent_001',
    exchangeScopes: 'read:objects',
    expiresIn: 120,
    grants: [grantA(['read:objects'])],
  })

  const handler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl,
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
    },
    { fetchImpl: fake.handleFetch },
  )

  const client = new Client(
    { name: 'denied-access-test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )

  try {
    const transport = new StreamableHTTPClientTransport(new URL(resourceUrl), {
      authProvider: { token: async () => 'oauth_read_only' },
      fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
    })
    await client.connect(transport)

    // Calling create_object with read-only OAuth token is refused with 403 insufficient_scope
    // BEFORE calling AuroraCloud's write collection route.
    const apiCallsBeforeWrite = fake.apiCalls.length
    await assert.rejects(
      () => client.callTool({
        name: 'create_object',
        arguments: { workspace_id: 'workspace-a', type: 'page', title: 'Denied' },
      }),
      (error: unknown) => {
        assert.ok(error instanceof InsufficientScopeError)
        assert.equal(error.requiredScope, 'read:objects write:objects')
        assert.equal(
          error.resourceMetadataUrl?.href,
          'https://mcp.aurora.ink/.well-known/oauth-protected-resource/mcp',
        )
        return true
      },
    )
    // Only GET /api/mcp/workspaces ran during auth; POST /api/collections/objects/records never ran.
    assert.deepEqual(
      fake.apiCalls.slice(apiCallsBeforeWrite).map((call) => `${call.method} ${call.pathname}`),
      ['GET /api/mcp/workspaces'],
    )

    // Calling wiki_search without search scope returns 403 insufficient_scope.
    await assert.rejects(
      () => client.callTool({
        name: 'wiki_search',
        arguments: { workspace_id: 'workspace-a', query: 'secret' },
      }),
      (error: unknown) => {
        assert.ok(error instanceof InsufficientScopeError)
        assert.equal(error.requiredScope, 'read:objects search')
        return true
      },
    )

    // Accessing an ungranted workspace fails closed at the existing resolveWorkspace boundary.
    const apiCallsBeforeCrossWs = fake.apiCalls.length
    const crossWorkspace = await client.callTool({
      name: 'list_objects',
      arguments: { workspace_id: 'workspace-b' },
    })
    assert.equal(crossWorkspace.isError, true)
    assert.deepEqual(crossWorkspace.structuredContent, {
      type: 'error',
      code: 'invalid_input',
      message: 'Workspace selector does not match an available grant',
      retryable: false,
    })
    assert.deepEqual(
      fake.apiCalls.slice(apiCallsBeforeCrossWs).map((call) => `${call.method} ${call.pathname}`),
      ['GET /api/mcp/workspaces'],
    )

    // Resource read for an ungranted workspace is also refused without calling AuroraCloud.
    await assert.rejects(
      () => client.readResource({ uri: 'aurora://workspaces/workspace-b/projects/proj-b-1/context' }),
    )

    // Partial availability parity: get_object without read:content returns availability: permission_denied.
    const noContentClient = new Client(
      { name: 'no-content-test', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    try {
      await noContentClient.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
        authProvider: { token: async () => 'oauth_no_content' },
        fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
      }))
      const readRes = await noContentClient.callTool({
        name: 'get_object',
        arguments: { workspace_id: 'workspace-a', id: 'obj-a-1' },
      })
      assert.equal(readRes.isError, false)
      assert.equal((readRes.structuredContent as { availability?: string }).availability, 'permission_denied')
      assert.equal((readRes.structuredContent as { content?: unknown }).content, null)
    } finally {
      await noContentClient.close().catch(() => undefined)
    }

    // Redirect on AuroraCloud REST API during a tool call fails closed without following redirect.
    fake.apiRedirectPaths.add('/api/collections/objects/records')
    const redirectRes = await client.callTool({
      name: 'list_objects',
      arguments: { workspace_id: 'workspace-a' },
    })
    assert.equal(redirectRes.isError, true)
    assert.equal((redirectRes.structuredContent as { code?: string }).code, 'network_error')
    fake.apiRedirectPaths.delete('/api/collections/objects/records')

    // Unauthenticated client triggers UnauthorizedError on connect.
    const unauthClient = new Client(
      { name: 'unauth-client', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    try {
      await assert.rejects(
        () => unauthClient.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
          authProvider: { token: async () => undefined },
          fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
        })),
        UnauthorizedError,
      )
    } finally {
      await unauthClient.close().catch(() => undefined)
    }
  } finally {
    await client.close().catch(() => undefined)
    await handler.close()
  }
})

// ── 6. Concurrent per-request isolation & zero local disk persistence ────────

test('concurrent requests isolate credentials, grants, and custom-database plans with zero local disk writes', async () => {
  const fake = createFakeIssuerAndAuroraApi()
  const resourceUrl = 'https://mcp.aurora.ink/mcp'

  fake.tokens.set('oauth_tenant_a', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_tenant_a_secret',
    exchangeScopes: 'read:objects write:objects',
    expiresIn: 120,
    grants: [grantA(['read:objects', 'write:objects'], { grantId: 'grant-iso-a' })],
    delayMs: 25,
  })
  fake.tokens.set('oauth_tenant_b', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_tenant_b_secret',
    exchangeScopes: 'read:objects write:objects',
    expiresIn: 120,
    grants: [grantB(['read:objects', 'write:objects'], { grantId: 'grant-iso-b' })],
    delayMs: 5,
  })
  // Second grant on the SAME workspace-a to verify cross-grant plan isolation.
  fake.tokens.set('oauth_tenant_a_other_grant', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_tenant_a2_secret',
    exchangeScopes: 'read:objects write:objects',
    expiresIn: 120,
    grants: [grantA(['read:objects', 'write:objects'], { grantId: 'grant-iso-a2' })],
  })

  const stateDir = await mkdtemp(path.join(tmpdir(), 'aurora-remote-nodisk-'))
  const previousStateDir = process.env['AURORA_MCP_STATE_DIR']
  process.env['AURORA_MCP_STATE_DIR'] = stateDir
  clearCustomDatabasePlansForTests()

  const handler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl,
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
    },
    { fetchImpl: fake.handleFetch },
  )

  const connectTenant = async (token: string) => {
    const client = new Client(
      { name: `tenant-${token}`, version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    await client.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
      authProvider: { token: async () => token },
      fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
    }))
    return client
  }

  let clientA: Client | undefined
  let clientB: Client | undefined
  let clientA2: Client | undefined
  try {
    ;[clientA, clientB, clientA2] = await Promise.all([
      connectTenant('oauth_tenant_a'),
      connectTenant('oauth_tenant_b'),
      connectTenant('oauth_tenant_a_other_grant'),
    ])

    // Overlapping concurrent calls across Tenant A (slow) and Tenant B (fast).
    const [resA1, resB1, resA2, resB2] = await Promise.all([
      clientA.callTool({ name: 'list_objects', arguments: { workspace_id: 'workspace-a' } }),
      clientB.callTool({ name: 'list_objects', arguments: { workspace_id: 'workspace-b' } }),
      clientA.callTool({ name: 'list_objects', arguments: { workspace_id: 'workspace-a' } }),
      clientB.callTool({ name: 'list_objects', arguments: { workspace_id: 'workspace-b' } }),
    ])

    for (const res of [resA1, resA2]) {
      assert.equal(res.isError, false)
      const titles = ((res.structuredContent as { objects?: Array<{ title: string }> }).objects ?? []).map((o) => o.title)
      assert.ok(titles.includes('Alpha Roadmap'))
      assert.equal(titles.includes('Beta Roadmap'), false)
    }
    for (const res of [resB1, resB2]) {
      assert.equal(res.isError, false)
      const titles = ((res.structuredContent as { objects?: Array<{ title: string }> }).objects ?? []).map((o) => o.title)
      assert.ok(titles.includes('Beta Roadmap'))
      assert.equal(titles.includes('Alpha Roadmap'), false)
    }

    // Custom database plan writes ZERO files to local disk and is isolated per grant.
    const planned = await clientA.callTool({
      name: 'plan_custom_database',
      arguments: { workspace_id: 'workspace-a', recipe_id: 'contacts' },
    })
    assert.equal(planned.isError, false)
    const plan = (planned.structuredContent as { plan?: { planId: string; planHash: string } }).plan
    assert.ok(plan?.planId && plan?.planHash)
    assert.deepEqual(await readdir(stateDir), [])

    // A different grant for the same workspace CANNOT apply Grant A's plan.
    const crossGrantApply = await clientA2.callTool({
      name: 'apply_custom_database_plan',
      arguments: { workspace_id: 'workspace-a', plan_id: plan.planId, plan_hash: plan.planHash },
    })
    assert.equal(crossGrantApply.isError, true)
    assert.equal((crossGrantApply.structuredContent as { code?: string }).code, 'invalid_input')
  } finally {
    await clientA?.close().catch(() => undefined)
    await clientB?.close().catch(() => undefined)
    await clientA2?.close().catch(() => undefined)
    await handler.close()
    clearCustomDatabasePlansForTests()
    if (previousStateDir === undefined) delete process.env['AURORA_MCP_STATE_DIR']
    else process.env['AURORA_MCP_STATE_DIR'] = previousStateDir
    await rm(stateDir, { recursive: true, force: true }).catch(() => undefined)
  }
})

// ── 7. Scope completeness, new tools, toolsets/read-only, cross-client isolation, 429, root PRM ──

test('every catalog tool is explicitly mapped in remoteHttpAuth and unmapped tools fail closed', () => {
  for (const tool of getToolDefinitions()) {
    const mapped = lookupRequiredScopesForToolCall(tool.name, {})
    assert.notEqual(mapped, null, `Catalog tool "${tool.name}" must be explicitly mapped in remoteHttpAuth.ts`)
  }

  // Unmapped tools fail closed demanding every canonical scope.
  assert.equal(lookupRequiredScopesForToolCall('__unmapped_future_tool__', {}), null)
  assert.deepEqual(requiredScopesForToolCall('__unmapped_future_tool__', {}), [...REMOTE_MCP_SCOPES])

  // Explicit assertions for all 9 new tools + update_object.text + search_objects.
  assert.deepEqual(requiredScopesForToolCall('search_objects', { query: 'x' }), ['read:objects'])
  assert.deepEqual(requiredScopesForToolCall('search', { query: 'x' }), ['read:objects'])
  assert.deepEqual(requiredScopesForToolCall('wiki_health', {}), ['read:objects'])
  assert.deepEqual(requiredScopesForToolCall('wiki_reindex', {}), ['read:objects', 'write:objects'])
  assert.deepEqual(requiredScopesForToolCall('list_backlinks', { id: 'o1' }), ['read:objects', 'read:content'])
  assert.deepEqual(requiredScopesForToolCall('list_comments', { id: 'o1' }), ['read:objects', 'read:content'])
  assert.deepEqual(requiredScopesForToolCall('list_saved_views', {}), ['read:objects', 'read:content'])
  assert.deepEqual(requiredScopesForToolCall('run_saved_view', { view_id: 'v1' }), ['read:objects', 'read:content'])
  assert.deepEqual(requiredScopesForToolCall('quick_add_task', { text: 'Buy milk', dry_run: true }), ['read:objects', 'read:tasks'])
  assert.deepEqual(requiredScopesForToolCall('quick_add_task', { text: 'Buy milk' }), ['read:objects', 'read:tasks', 'write:objects', 'write:tasks'])
  assert.deepEqual(requiredScopesForToolCall('create_tasks', { tasks: [] }), ['read:objects', 'read:tasks', 'write:objects', 'write:tasks'])
  assert.deepEqual(requiredScopesForToolCall('append_to_daily_note', { text: 'Log' }), ['read:objects', 'read:content', 'write:content'])
  assert.deepEqual(requiredScopesForToolCall('update_object', { id: 'o1', text: 'Updated body' }), ['read:objects', 'read:content', 'write:content'])
  assert.deepEqual(requiredScopesForToolCall('update_object', { id: 'o1', text: 'Preview', dry_run: true }), ['read:objects', 'read:content'])
  assert.deepEqual(requiredScopesForToolCall('update_object', { id: 'o1', content: 'Legacy alias' }), ['read:objects', 'read:content', 'write:content'])
})

test('remote HTTP enforces scopes for all 9 new tools and update_object.text, forwards 429 Retry-After, serves root PRM fallback, enforces toolsets/read-only, and isolates plans across OAuth clients', async () => {
  const fake = createFakeIssuerAndAuroraApi()
  const resourceUrl = 'https://mcp.aurora.ink/mcp'

  fake.tokens.set('oauth_ro_newtools', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_ro_newtools',
    exchangeScopes: 'read:objects',
    expiresIn: 120,
    clientId: 'client-ro',
    grants: [grantA(['read:objects'])],
  })
  fake.tokens.set('oauth_rate_limited', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_rl',
    exchangeScopes: 'read:objects',
    expiresIn: 120,
    rateLimitRetryAfter: '45',
    grants: [grantA(['read:objects'])],
  })
  // Two distinct OAuth clients sharing the EXACT SAME grantId on workspace-a.
  fake.tokens.set('oauth_client_1_shared_grant', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_shared_1',
    exchangeScopes: 'read:objects write:objects',
    expiresIn: 120,
    clientId: 'oauth-client-alpha',
    grants: [grantA(['read:objects', 'write:objects'], { grantId: 'grant-shared-same' })],
  })
  fake.tokens.set('oauth_client_2_shared_grant', {
    resource: resourceUrl,
    exchangedToken: 'aur_mcp_client_shared_2',
    exchangeScopes: 'read:objects write:objects',
    expiresIn: 120,
    clientId: 'oauth-client-beta',
    grants: [grantA(['read:objects', 'write:objects'], { grantId: 'grant-shared-same' })],
  })

  // 1. resolveRemoteHttpConfig validates AURORA_MCP_TOOLSETS and AURORA_MCP_READ_ONLY.
  const baseValid = {
    AURORA_MCP_HTTP_ENABLED: 'true',
    AURORA_API_URL: 'https://api.aurora.ink',
    AURORA_MCP_RESOURCE_URL: resourceUrl,
    AURORA_MCP_OAUTH_RESOURCE_SERVER_ID: RS_ID,
    AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET: RS_SECRET,
  }
  const parsedFiltered = resolveRemoteHttpConfig({
    ...baseValid,
    AURORA_MCP_TOOLSETS: 'core,knowledge',
    AURORA_MCP_READ_ONLY: 'true',
  })
  assert.equal(parsedFiltered.toolSelection.readOnly, true)
  assert.deepEqual([...parsedFiltered.toolSelection.toolsets].sort(), ['core', 'knowledge'])
  assert.throws(
    () => resolveRemoteHttpConfig({ ...baseValid, AURORA_MCP_TOOLSETS: 'unknown_toolset' }),
    RemoteHttpConfigError,
  )

  const handler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl,
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
    },
    { fetchImpl: fake.handleFetch },
  )

  const prefixedHandler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl: 'https://mcp.aurora.ink/custom/mcp',
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
    },
    { fetchImpl: fake.handleFetch },
  )

  const filteredHandler = createRemoteMcpHttpHandler(
    {
      apiUrl: 'https://api.aurora.ink',
      resourceUrl,
      resourceServerId: RS_ID,
      resourceServerSecret: RS_SECRET,
      toolSelection: resolveToolSelection({ AURORA_MCP_TOOLSETS: 'core,knowledge', AURORA_MCP_READ_ONLY: 'true' }),
    },
    { fetchImpl: fake.handleFetch },
  )

  const roClient = new Client(
    { name: 'ro-newtools-client', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const sharedClient1 = new Client(
    { name: 'shared-client-1', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const sharedClient2 = new Client(
    { name: 'shared-client-2', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const filteredClient = new Client(
    { name: 'filtered-http-client', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )

  clearCustomDatabasePlansForTests()

  try {
    // 2. Root /.well-known/oauth-protected-resource fallback works when resource pathname is /mcp.
    const rootPrm = await handler.fetch(new Request('https://mcp.aurora.ink/.well-known/oauth-protected-resource', {
      method: 'GET',
      headers: { host: 'mcp.aurora.ink' },
    }))
    assert.equal(rootPrm.status, 200)
    const rootPrmBody = await rootPrm.json() as { resource?: string; authorization_servers?: string[] }
    assert.equal(rootPrmBody.resource, resourceUrl)
    assert.deepEqual(rootPrmBody.authorization_servers, ['https://api.aurora.ink'])

    // Root fallback is NOT served for prefixed /custom/mcp resources.
    const prefixedRootPrm = await prefixedHandler.fetch(
      new Request('https://mcp.aurora.ink/.well-known/oauth-protected-resource', {
        method: 'GET',
        headers: { host: 'mcp.aurora.ink' },
      }),
    )
    assert.equal(prefixedRootPrm.status, 404)

    // 3. Exchange HTTP 429 + Retry-After is preserved (not converted to 500).
    const rlRes = await handler.fetch(new Request(resourceUrl, {
      method: 'POST',
      headers: {
        host: 'mcp.aurora.ink',
        authorization: 'Bearer oauth_rate_limited',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }))
    assert.equal(rlRes.status, 429)
    assert.equal(rlRes.headers.get('retry-after'), '45')
    assert.equal(rlRes.headers.get('cache-control'), 'no-store')

    // 4. Scope enforcement on read:objects-only token for new tools & update_object.text.
    await roClient.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
      authProvider: { token: async () => 'oauth_ro_newtools' },
      fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
    }))
    const scopeCases: Array<[string, Record<string, unknown>, string]> = [
      ['wiki_reindex', { workspace_id: 'workspace-a' }, 'read:objects write:objects'],
      ['list_backlinks', { workspace_id: 'workspace-a', id: 'obj-a-1' }, 'read:objects read:content'],
      ['list_comments', { workspace_id: 'workspace-a', id: 'obj-a-1' }, 'read:objects read:content'],
      ['list_saved_views', { workspace_id: 'workspace-a' }, 'read:objects read:content'],
      ['run_saved_view', { workspace_id: 'workspace-a', view_id: 'v1' }, 'read:objects read:content'],
      ['quick_add_task', { workspace_id: 'workspace-a', text: 'Ship it' }, 'read:objects write:objects read:tasks write:tasks'],
      ['create_tasks', { workspace_id: 'workspace-a', tasks: [{ title: 'T1' }] }, 'read:objects write:objects read:tasks write:tasks'],
      ['append_to_daily_note', { workspace_id: 'workspace-a', text: 'Note' }, 'read:objects read:content write:content'],
      ['update_object', { workspace_id: 'workspace-a', id: 'obj-a-1', text: 'New text body' }, 'read:objects read:content write:content'],
    ]
    for (const [toolName, args, expectedScope] of scopeCases) {
      await assert.rejects(
        () => roClient.callTool({ name: toolName, arguments: args }),
        (error: unknown) => {
          assert.ok(error instanceof InsufficientScopeError, `Expected InsufficientScopeError for ${toolName}`)
          assert.equal(error.requiredScope, expectedScope, `Scope mismatch for ${toolName}`)
          return true
        },
      )
    }

    // 5. Cross-client custom-database plan isolation for two OAuth clients sharing ONE grantId.
    await Promise.all([
      sharedClient1.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
        authProvider: { token: async () => 'oauth_client_1_shared_grant' },
        fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
      })),
      sharedClient2.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
        authProvider: { token: async () => 'oauth_client_2_shared_grant' },
        fetch: withHostFetch((req) => handler.fetch(req), 'mcp.aurora.ink'),
      })),
    ])
    const sharedPlanRes = await sharedClient1.callTool({
      name: 'plan_custom_database',
      arguments: { workspace_id: 'workspace-a', recipe_id: 'contacts' },
    })
    assert.equal(sharedPlanRes.isError, false)
    const sharedPlan = (sharedPlanRes.structuredContent as { plan?: { planId: string; planHash: string } }).plan
    assert.ok(sharedPlan?.planId && sharedPlan?.planHash)

    const crossClientApply = await sharedClient2.callTool({
      name: 'apply_custom_database_plan',
      arguments: { workspace_id: 'workspace-a', plan_id: sharedPlan.planId, plan_hash: sharedPlan.planHash },
    })
    assert.equal(crossClientApply.isError, true)
    assert.equal((crossClientApply.structuredContent as { code?: string }).code, 'invalid_input')

    // 6. AURORA_MCP_TOOLSETS + AURORA_MCP_READ_ONLY enforced over HTTP tools/list and tools/call.
    await filteredClient.connect(new StreamableHTTPClientTransport(new URL(resourceUrl), {
      authProvider: { token: async () => 'oauth_client_1_shared_grant' },
      fetch: withHostFetch((req) => filteredHandler.fetch(req), 'mcp.aurora.ink'),
    }))
    const listed = await filteredClient.listTools()
    const listedNames = listed.tools.map((t) => t.name)
    assert.ok(listedNames.includes('list_objects'))
    assert.ok(listedNames.includes('wiki_health'))
    assert.ok(listedNames.includes('list_backlinks'))
    assert.equal(listedNames.includes('create_object'), false)
    assert.equal(listedNames.includes('wiki_reindex'), false)
    assert.equal(listedNames.includes('list_tasks'), false)
    assert.equal(listedNames.includes('analyze_obsidian_vault'), false)

    const blockedWrite = await filteredClient.callTool({
      name: 'create_object',
      arguments: { workspace_id: 'workspace-a', type: 'page', title: 'Blocked' },
    })
    assert.equal(blockedWrite.isError, true)
    assert.equal((blockedWrite.structuredContent as { code?: string }).code, 'permission_denied')
  } finally {
    await roClient.close().catch(() => undefined)
    await sharedClient1.close().catch(() => undefined)
    await sharedClient2.close().catch(() => undefined)
    await filteredClient.close().catch(() => undefined)
    await handler.close()
    await prefixedHandler.close()
    await filteredHandler.close()
    clearCustomDatabasePlansForTests()
  }
})
