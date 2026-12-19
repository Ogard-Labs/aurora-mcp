import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import {
  getAuroraClient,
  getObject,
  resetAuroraClientForTests,
  searchWorkspaceKnowledgeServer,
} from './auroraClient.js'
import type { AuroraConnectionContext } from './contracts.js'
import {
  buildMcpLogData,
  formatDebugRequestLine,
  isDebugLoggingEnabled,
  redactSensitiveText,
  sanitizeApiOrigin,
  sanitizeRequestPath,
  shouldEmitForLevel,
  withDebugWriter,
} from './diagnostics.js'
import { createAuroraMcpServer } from './server.js'

async function withServer(
  handler: (request: IncomingMessage, response: ServerResponse<IncomingMessage>) => void | Promise<void>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const previousUrl = process.env['AURORA_API_URL']
  const previousDebug = process.env['AURORA_MCP_DEBUG']
  const previousRetries = process.env['AURORA_MAX_RETRIES']
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${address.port}`
    delete process.env['AURORA_MCP_DEBUG']
    delete process.env['AURORA_MAX_RETRIES']
    resetAuroraClientForTests()
    await run(process.env['AURORA_API_URL'])
  } finally {
    if (previousUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousUrl
    if (previousDebug === undefined) delete process.env['AURORA_MCP_DEBUG']
    else process.env['AURORA_MCP_DEBUG'] = previousDebug
    if (previousRetries === undefined) delete process.env['AURORA_MAX_RETRIES']
    else process.env['AURORA_MAX_RETRIES'] = previousRetries
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('redaction strips credentials, emails, query strings, userinfo, and sensitive detail keys', () => {
  const token = 'aur_mcp_client_synth_secret_token_42'
  const legacyToken = 'aur_mcp_synth_legacy_99'
  const email = 'synthetic.person@example.invalid'
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJlMTIzNDU2'
  const querySecret = 'confidential-search-value'

  const scrubbed = redactSensitiveText(
    `Bearer ${token} ${legacyToken} ${jwt} email=${email} https://user:pass@api.example.invalid/search?q=${querySecret} password=hunter2`,
  )
  for (const forbidden of [token, legacyToken, email, jwt, querySecret, 'user:pass', 'hunter2']) {
    assert.equal(scrubbed.includes(forbidden), false, `redacted output must not contain ${forbidden}: ${scrubbed}`)
  }

  assert.equal(
    sanitizeRequestPath(`/api/knowledge/workspaces/ws-1/search?q=${querySecret}&email=${encodeURIComponent(email)}`),
    '/api/knowledge/workspaces/ws-1/search',
  )
  assert.equal(
    sanitizeRequestPath(`/api/collections/objects/records/${encodeURIComponent(email)}`),
    '/api/collections/objects/records/[REDACTED]',
  )
  assert.equal(
    sanitizeRequestPath(`/api/collections/objects/records/${token}`),
    '/api/collections/objects/records/[REDACTED]',
  )
  assert.equal(
    sanitizeApiOrigin('https://user:secret@api.example.invalid:8443/mcp?token=abc#frag'),
    'https://api.example.invalid:8443',
  )

  const logData = buildMcpLogData({
    level: 'warning',
    logger: 'aurora-mcp.test',
    event: 'sample',
    message: `Denied for ${email} with ${token}`,
    details: {
      area: 'tasks',
      token,
      email,
      query: querySecret,
      content: 'Private note body',
      title: 'Private title',
      upstreamMessage: 'Private upstream failure',
      safeCount: 2,
    },
  })
  const serialized = JSON.stringify(logData)
  for (const forbidden of [token, email, querySecret, 'Private note body', 'Private title', 'Private upstream failure']) {
    assert.equal(serialized.includes(forbidden), false, `log payload leaked ${forbidden}: ${serialized}`)
  }
  assert.deepEqual(logData['details'], { area: 'tasks', safeCount: 2 })

  const line = formatDebugRequestLine({
    method: 'get',
    path: `/api/collections/objects/records?filter=${encodeURIComponent(querySecret)}`,
    status: 200,
    durationMs: 12.6,
    retries: 1,
  })
  assert.equal(line, '[aurora-mcp] method=GET path=/api/collections/objects/records status=200 duration_ms=13 retries=1\n')
  assert.equal(isDebugLoggingEnabled({ AURORA_MCP_DEBUG: '1' }), true)
  assert.equal(isDebugLoggingEnabled({ AURORA_MCP_DEBUG: 'true' }), true)
  assert.equal(isDebugLoggingEnabled({ AURORA_MCP_DEBUG: '0' }), false)
  assert.equal(isDebugLoggingEnabled({}), false)
  assert.equal(shouldEmitForLevel('warning', 'warning'), true)
  assert.equal(shouldEmitForLevel('debug', 'warning'), false)
  assert.equal(shouldEmitForLevel('debug', 'debug'), true)
  assert.equal(shouldEmitForLevel('warning', 'error'), false)
})

test('AURORA_MCP_DEBUG=1 logs one redacted stderr line per request without tokens, queries, emails, or content', async () => {
  const syntheticToken = 'aur_mcp_client_debug_fixture_12345'
  const syntheticQuery = 'top-secret-board-plan'
  const syntheticEmail = 'private.owner@example.invalid'
  const syntheticTitle = 'Confidential Quarterly Plan'
  const syntheticBody = 'Private document content that must never appear in logs'

  let objectAttempts = 0
  await withServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (url.pathname === '/api/knowledge/workspaces/ws-synth-1/search') {
      res.end(JSON.stringify({
        workspaceId: 'ws-synth-1',
        query: syntheticQuery,
        limit: 5,
        items: [{
          sourceId: 'object:obj-1',
          workspaceId: 'ws-synth-1',
          objectId: 'obj-1',
          kind: 'object',
          title: syntheticTitle,
          objectType: 'page',
          icon: null,
          breadcrumb: [],
          deepLink: 'aurora://obj-1',
          snippet: syntheticBody,
          plainText: syntheticBody,
          blockId: null,
          updatedAt: '2026-10-01T00:00:00.000Z',
          score: 1,
          matchedFields: ['content'],
          availability: 'available',
          relationships: [],
        }],
      }))
      return
    }

    if (url.pathname === '/api/collections/objects/records/obj-retry') {
      objectAttempts += 1
      if (objectAttempts === 1) {
        res.statusCode = 503
        res.end(JSON.stringify({ error: `Overloaded for ${syntheticEmail} with ${syntheticToken}` }))
        return
      }
      res.end(JSON.stringify({
        id: 'obj-retry',
        workspace_id: 'ws-synth-1',
        type: 'page',
        title: syntheticTitle,
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-10-01T00:00:00.000Z',
        updated_at: '2026-10-01T00:00:00.000Z',
      }))
      return
    }

    res.statusCode = 403
    res.end(JSON.stringify({
      code: 'email_verification_required',
      error: `Confirm ${syntheticEmail} before using ${syntheticToken}`,
    }))
  }, async () => {
    getAuroraClient().authStore.save(syntheticToken, null)

    // When AURORA_MCP_DEBUG is unset, nothing is logged.
    const quietLines: string[] = []
    await withDebugWriter((line) => quietLines.push(line), async () => {
      await searchWorkspaceKnowledgeServer('ws-synth-1', syntheticQuery, 5)
    })
    assert.deepEqual(quietLines, [])

    // When AURORA_MCP_DEBUG=1, exactly one redacted line is emitted per logical request.
    process.env['AURORA_MCP_DEBUG'] = '1'
    const debugLines: string[] = []
    await withDebugWriter((line) => debugLines.push(line), async () => {
      await searchWorkspaceKnowledgeServer('ws-synth-1', syntheticQuery, 5)
      await getObject('obj-retry', 'ws-synth-1')
      await assert.rejects(() => getAuroraClient().request('/api/mcp/workspaces?secret=hidden', { method: 'GET' }))
    })

    assert.equal(debugLines.length, 3)
    assert.match(debugLines[0] ?? '', /^\[aurora-mcp\] method=GET path=\/api\/knowledge\/workspaces\/ws-synth-1\/search status=200 duration_ms=\d+ retries=0\n$/)
    assert.match(debugLines[1] ?? '', /^\[aurora-mcp\] method=GET path=\/api\/collections\/objects\/records\/obj-retry status=200 duration_ms=\d+ retries=1\n$/)
    assert.match(debugLines[2] ?? '', /^\[aurora-mcp\] method=GET path=\/api\/mcp\/workspaces status=403 duration_ms=\d+ retries=0\n$/)

    const combined = debugLines.join('')
    for (const forbidden of [syntheticToken, syntheticQuery, syntheticEmail, syntheticTitle, syntheticBody, 'secret=hidden', '?']) {
      assert.equal(combined.includes(forbidden), false, `debug stderr leaked "${forbidden}": ${combined}`)
    }
  })
})

test('MCP server advertises logging capability, honours logging/setLevel, and emits redacted notifications/message', async () => {
  const syntheticToken = 'aur_mcp_client_mcp_logging_fixture'
  const syntheticCiphertext = '__e2ee__:v1:synthetic-ciphertext-payload'
  const syntheticSecretTitle = 'Private Secret Object Title'
  const syntheticEmail = 'member.synth@example.invalid'

  let listObjectsCalls = 0
  await withServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (url.pathname === '/api/collections/object_properties/records') {
      res.end(JSON.stringify({
        items: [{
          id: 'prop-status-cfg',
          workspace_id: 'ws-synth-1',
          object_id: 'cfg-obj',
          key: 'task_statuses',
          value_type: 'text',
          value_text: syntheticCiphertext,
        }],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: 1,
      }))
      return
    }

    if (url.pathname === '/api/mcp/workspaces/ws-synth-1/import-capabilities') {
      // Omit `artifacts` to trigger the contract-defaults fallback warning.
      res.end(JSON.stringify({
        workspaceId: 'ws-synth-1',
        role: 'owner',
        scopes: ['read:objects'],
        e2ee: { enabled: false, importBlocked: false, reason: null },
        upload: { maxBytes: 1024, mimePolicy: null, limitBytes: 1024, usedBytes: 0, remainingBytes: 1024 },
        storage: { available: true, backend: 'local' },
      }))
      return
    }

    if (url.pathname === '/api/collections/objects/records/obj-e2ee') {
      res.end(JSON.stringify({
        id: 'obj-e2ee',
        workspace_id: 'ws-synth-1',
        type: 'page',
        title: syntheticSecretTitle,
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-10-01T00:00:00.000Z',
        updated_at: '2026-10-01T00:00:00.000Z',
      }))
      return
    }

    if (url.pathname === '/api/collections/content/records') {
      res.end(JSON.stringify({
        items: [{
          id: 'content-e2ee',
          object_id: 'obj-e2ee',
          content_json: { __e2ee__: syntheticCiphertext },
        }],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: 1,
      }))
      return
    }

    if (url.pathname === '/api/collections/objects/records') {
      listObjectsCalls += 1
      if (listObjectsCalls % 2 === 1) {
        res.statusCode = 503
        res.end(JSON.stringify({ error: `Transient failure for ${syntheticEmail}` }))
        return
      }
      res.end(JSON.stringify({
        items: [{
          id: 'obj-list-1',
          workspace_id: 'ws-synth-1',
          type: 'page',
          title: syntheticSecretTitle,
          icon: null,
          parent_id: null,
          is_deleted: false,
          is_template: false,
          created_at: '2026-10-01T00:00:00.000Z',
          updated_at: '2026-10-01T00:00:00.000Z',
        }],
        page: 1,
        perPage: 50,
        totalPages: 1,
        totalItems: 1,
      }))
      return
    }

    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    getAuroraClient().authStore.save(syntheticToken, null)
    const context: AuroraConnectionContext = {
      kind: 'client',
      workspaces: [{
        workspaceId: 'ws-synth-1',
        alias: 'synth-space',
        name: 'Synthetic Workspace',
        role: 'owner',
        scopes: ['read:objects', 'read:content', 'read:tasks'],
        grantId: 'grant-synth-1',
        expiresAt: null,
      }],
    }

    const server = createAuroraMcpServer(context)
    const client = new Client({ name: 'logging-test-client', version: '1.0.0' })
      const allNotifications: Array<{ level: string; logger?: string; data: unknown }> = []
      const received: Array<{ level: string; logger?: string; data: unknown }> = []
      client.setNotificationHandler('notifications/message', (notification) => {
        const entry = {
          level: notification.params.level,
          logger: notification.params.logger,
          data: notification.params.data,
        }
        received.push(entry)
        allNotifications.push(entry)
      })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      assert.deepEqual(client.getServerCapabilities()?.logging, {})

      // Default level (warning): encrypted skips and fallbacks emit warnings; retries (debug) stay suppressed.
      await client.callTool({ name: 'list_task_statuses', arguments: { workspace_id: 'ws-synth-1' } })
      await client.callTool({ name: 'get_artifact_capabilities', arguments: { workspace_id: 'ws-synth-1' } })
      await client.callTool({ name: 'get_object', arguments: { workspace_id: 'ws-synth-1', id: 'obj-e2ee' } })
      await client.callTool({ name: 'list_objects', arguments: { workspace_id: 'ws-synth-1', limit: 1 } })

      assert.ok(received.some((entry) => entry.level === 'warning' && entry.logger === 'aurora-mcp.e2ee' && (entry.data as { event?: string }).event === 'encrypted_values_skipped'))
      assert.ok(received.some((entry) => entry.level === 'warning' && entry.logger === 'aurora-mcp.e2ee' && (entry.data as { event?: string }).event === 'encrypted_content_skipped'))
      assert.ok(received.some((entry) => entry.level === 'warning' && entry.logger === 'aurora-mcp.fallback' && (entry.data as { event?: string }).event === 'artifact_capabilities_fallback'))
      assert.equal(received.some((entry) => entry.level === 'debug'), false)

      // Opting into debug enables retry notifications.
      received.length = 0
      await client.setLoggingLevel('debug')
      await client.callTool({ name: 'list_objects', arguments: { workspace_id: 'ws-synth-1', limit: 1 } })
      const retryNote = received.find((entry) => entry.level === 'debug' && entry.logger === 'aurora-mcp.http')
      assert.ok(retryNote, 'expected a debug retry notification after logging/setLevel("debug")')
      const retryPayload = retryNote.data as { event?: string; details?: Record<string, unknown> }
      assert.equal(retryPayload.event, 'request_retry')
      assert.equal(retryPayload.details?.['path'], '/api/collections/objects/records')
      assert.equal(retryPayload.details?.['status'], 503)

      // Raising threshold to error suppresses both debug and warning notifications.
      received.length = 0
      await client.setLoggingLevel('error')
      await client.callTool({ name: 'list_task_statuses', arguments: { workspace_id: 'ws-synth-1' } })
      await client.callTool({ name: 'list_objects', arguments: { workspace_id: 'ws-synth-1', limit: 1 } })
      assert.deepEqual(received, [])

      // Verify zero private values leaked across every notification emitted.
      const serialized = JSON.stringify(allNotifications)
      for (const forbidden of [syntheticToken, syntheticCiphertext, syntheticSecretTitle, syntheticEmail, 'filter=']) {
        assert.equal(serialized.includes(forbidden), false, `MCP log leaked "${forbidden}": ${serialized}`)
      }
    } finally {
      await client.close().catch(() => undefined)
      await server.close().catch(() => undefined)
    }
  })
})

test('redaction strips all Aurora OAuth token prefixes and sensitive OAuth detail keys', () => {
  const oauthTokens = [
    'aur_mcp_legacy_synth_1',
    'aur_mcp_client_synth_2',
    'aur_mcp_rs_synth_3',
    'aur_oauth_mcp_synth_4',
    'aur_oauth_rt_synth_5',
    'aur_oauth_code_synth_6',
    'aur_oauth_req_synth_7',
  ]
  const oauthSecretValues = [
    'pkce-verifier-secret-value',
    'pkce-challenge-value',
    'oauth-client-secret-value',
    'oauth-rs-secret-value',
    'oauth-id-token-value',
    'oauth-csrf-state-value',
    'oauth-authz-code-value',
  ]

  const rawText = [
    ...oauthTokens,
    `code_verifier=${oauthSecretValues[0]}`,
    `code_challenge=${oauthSecretValues[1]}`,
    `client_secret=${oauthSecretValues[2]}`,
    `resource_server_secret=${oauthSecretValues[3]}`,
    `id_token=${oauthSecretValues[4]}`,
    `state=${oauthSecretValues[5]}`,
    `authorization_code=${oauthSecretValues[6]}`,
  ].join(' ')
  const scrubbed = redactSensitiveText(rawText)
  for (const secret of [...oauthTokens, ...oauthSecretValues]) {
    assert.equal(scrubbed.includes(secret), false, `redactSensitiveText leaked ${secret}: ${scrubbed}`)
  }

  for (const token of oauthTokens) {
    assert.equal(
      sanitizeRequestPath(`/oauth/mcp/${token}`),
      '/oauth/mcp/[REDACTED]',
      `sanitizeRequestPath must redact ${token}`,
    )
  }

  const logData = buildMcpLogData({
    level: 'warning',
    logger: 'aurora-mcp.oauth',
    event: 'oauth_test',
    message: `Rejected ${oauthTokens.join(', ')}`,
    details: {
      area: 'oauth',
      code_verifier: oauthSecretValues[0],
      code_challenge: oauthSecretValues[1],
      client_secret: oauthSecretValues[2],
      resource_server_secret: oauthSecretValues[3],
      id_token: oauthSecretValues[4],
      state: oauthSecretValues[5],
      authorization_code: oauthSecretValues[6],
      safeStatus: 401,
    },
  })
  const serialized = JSON.stringify(logData)
  for (const secret of [...oauthTokens, ...oauthSecretValues]) {
    assert.equal(serialized.includes(secret), false, `buildMcpLogData leaked ${secret}: ${serialized}`)
  }
  assert.deepEqual(logData['details'], { area: 'oauth', safeStatus: 401 })
})
