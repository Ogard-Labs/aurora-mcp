import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
import { checkDoctorConfig, formatDoctorReport, runDoctorCli } from './doctor.js'

async function withEnvAndServer(
  handler: (request: IncomingMessage, response: ServerResponse<IncomingMessage>) => void | Promise<void>,
  envOverrides: Record<string, string | undefined>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const keys = [
    'AURORA_API_URL',
    'AURORA_API_TOKEN',
    'AURORA_WORKSPACE_ID',
    'AURORA_MAX_RETRIES',
    'AURORA_REQUEST_TIMEOUT_MS',
    'AURORA_MCP_DEBUG',
  ] as const
  const saved: Record<string, string | undefined> = {}
  for (const key of keys) saved[key] = process.env[key]

  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${address.port}`
  try {
    process.env['AURORA_API_URL'] = baseUrl
    delete process.env['AURORA_API_TOKEN']
    delete process.env['AURORA_WORKSPACE_ID']
    delete process.env['AURORA_MAX_RETRIES']
    delete process.env['AURORA_REQUEST_TIMEOUT_MS']
    delete process.env['AURORA_MCP_DEBUG']
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    resetAuroraClientForTests()
    await run(baseUrl)
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('doctor reports actionable configuration failures without network calls', async () => {
  const missingUrl = checkDoctorConfig({ AURORA_API_TOKEN: 'aur_mcp_client_synth_cfg' })
  assert.equal(missingUrl.ok, false)
  assert.ok(missingUrl.checks.some((check) => check.code === 'missing_api_url' && check.fix?.includes('AURORA_API_URL')))

  const invalidUrl = checkDoctorConfig({ AURORA_API_URL: 'ftp://api.example.invalid', AURORA_API_TOKEN: 'aur_mcp_client_synth_cfg' })
  assert.equal(invalidUrl.ok, false)
  assert.ok(invalidUrl.checks.some((check) => check.code === 'invalid_api_url'))

  const missingToken = checkDoctorConfig({ AURORA_API_URL: 'https://api.example.invalid' })
  assert.equal(missingToken.ok, false)
  assert.ok(missingToken.checks.some((check) => check.code === 'missing_token' && check.fix?.includes('AURORA_API_TOKEN')))

  const missingLegacyWorkspace = checkDoctorConfig({ AURORA_API_URL: 'https://api.example.invalid', AURORA_API_TOKEN: 'aur_mcp_legacy_synth' })
  assert.equal(missingLegacyWorkspace.ok, false)
  assert.ok(missingLegacyWorkspace.checks.some((check) => check.code === 'missing_workspace_id'))

  const rendered = formatDoctorReport(missingLegacyWorkspace)
  assert.equal(rendered.includes('aur_mcp_legacy_synth'), false)
  assert.match(rendered, /Result: FAIL/)
})

test('doctor succeeds for client credentials across granted workspaces and never prints secrets or content', async () => {
  const syntheticToken = 'aur_mcp_client_doctor_ok_98765'
  const syntheticEmail = 'owner.synth@example.invalid'
  const privateWorkspaceName = `Confidential Space for ${syntheticEmail}`
  const privateTitle = 'Secret Acquisition Strategy'
  let healthAuthHeader: string | undefined

  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (req.method === 'GET' && url.pathname === '/health') {
      healthAuthHeader = req.headers.authorization
      res.end(JSON.stringify({ ok: true, status: 'healthy' }))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/mcp/workspaces') {
      res.end(JSON.stringify({
        items: [
          {
            workspaceId: 'ws-synth-1',
            alias: 'synth-alpha',
            name: privateWorkspaceName,
            role: 'owner',
            scopes: ['read:objects', 'search'],
            grantId: 'grant-1',
            expiresAt: null,
          },
          {
            workspaceId: 'ws-synth-2',
            alias: 'synth-vault',
            name: 'Private Encrypted Workspace',
            role: 'editor',
            scopes: ['read:objects'],
            grantId: 'grant-2',
            expiresAt: '2027-01-01T00:00:00.000Z',
          },
        ],
      }))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/collections/objects/records') {
      const filter = url.searchParams.get('filter') ?? ''
      if (filter.includes('ws-synth-1')) {
        res.end(JSON.stringify({
          page: 1,
          perPage: 1,
          totalPages: 1,
          totalItems: 1,
          items: [{
            id: 'obj-synth-1',
            workspace_id: 'ws-synth-1',
            type: 'page',
            title: privateTitle,
            icon: null,
            parent_id: null,
            is_deleted: false,
            is_template: false,
            created_at: '2026-10-01T00:00:00.000Z',
            updated_at: '2026-10-01T00:00:00.000Z',
          }],
        }))
        return
      }
      res.end(JSON.stringify({ page: 1, perPage: 1, totalPages: 1, totalItems: 0, items: [] }))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/collections/objects/records/obj-synth-1') {
      res.end(JSON.stringify({
        id: 'obj-synth-1',
        workspace_id: 'ws-synth-1',
        type: 'page',
        title: privateTitle,
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-10-01T00:00:00.000Z',
        updated_at: '2026-10-01T00:00:00.000Z',
      }))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/knowledge/workspaces/ws-synth-1/health') {
      res.end(JSON.stringify({
        status: 'current',
        indexedObjectCount: 12,
        eligibleObjectCount: 12,
        staleObjectCount: 0,
        lastIndexedAt: '2026-10-01T10:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'ready',
        recoveryActions: ['none'],
      }))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/knowledge/workspaces/ws-synth-2/health') {
      res.end(JSON.stringify({
        status: 'encrypted_locked',
        indexedObjectCount: 0,
        eligibleObjectCount: 0,
        staleObjectCount: 0,
        lastIndexedAt: null,
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['unlock_workspace'],
      }))
      return
    }

    res.statusCode = 404
    res.end(JSON.stringify({ error: 'unexpected route' }))
  }, { AURORA_API_TOKEN: syntheticToken }, async () => {
    let output = ''
    const exitCode = await runDoctorCli({ write: (chunk) => { output += chunk } })
    assert.equal(exitCode, 0)
    assert.equal(healthAuthHeader, undefined, '/health probe must not send bearer credentials')
    assert.match(output, /\[PASS\] reachability:/)
    assert.match(output, /\[PASS\] auth:/)
    assert.match(output, /\[PASS\] grants: Found 2 granted workspace\(s\)\./)
    assert.match(output, /alias=synth-alpha \(id=ws-synth-1, role=owner, scopes=read:objects, search\)/)
    assert.match(output, /alias=synth-vault \(id=ws-synth-2, role=editor, scopes=read:objects/)
    assert.match(output, /\[PASS\] object_read: Read 1 object successfully \(type: page\)\./)
    assert.match(output, /\[PASS\] knowledge_health \(current\): Knowledge index is current \(12\/12 indexed\)\./)
    assert.match(output, /\[WARN\] knowledge_health \(encrypted_locked\):/)
    assert.match(output, /Result: PASS with 1 warning\(s\)/)

    for (const secret of [syntheticToken, syntheticEmail, privateWorkspaceName, privateTitle, 'obj-synth-1']) {
      assert.equal(output.includes(secret), false, `doctor output leaked "${secret}": ${output}`)
    }
  })
})

test('doctor supports legacy tokens when /health returns 404 and reports stale knowledge health advice', async () => {
  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (url.pathname === '/health') {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not found' }))
      return
    }
    if (url.pathname === '/auth/me') {
      res.end(JSON.stringify({ user: { id: 'user-synth-1', email: 'legacy.owner@example.invalid' } }))
      return
    }
    if (url.pathname === '/api/collections/workspace_members/records') {
      res.end(JSON.stringify({ items: [{ id: 'm-1', workspace_id: 'ws-legacy-1', user_id: 'user-synth-1' }], totalPages: 1 }))
      return
    }
    if (url.pathname === '/api/collections/objects/records') {
      res.end(JSON.stringify({ page: 1, perPage: 1, totalPages: 1, totalItems: 0, items: [] }))
      return
    }
    if (url.pathname === '/api/knowledge/workspaces/ws-legacy-1/health') {
      res.end(JSON.stringify({
        status: 'stale',
        indexedObjectCount: 5,
        eligibleObjectCount: 8,
        staleObjectCount: 3,
        lastIndexedAt: '2026-09-30T10:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['reindex'],
      }))
      return
    }

    res.statusCode = 404
    res.end(JSON.stringify({ error: 'unexpected route' }))
  }, {
    AURORA_API_TOKEN: 'aur_mcp_legacy_token_123',
    AURORA_WORKSPACE_ID: 'ws-legacy-1',
  }, async () => {
    let output = ''
    const exitCode = await runDoctorCli({ write: (chunk) => { output += chunk } })
    assert.equal(exitCode, 0)
    assert.match(output, /Mode: legacy_workspace/)
    assert.match(output, /\[WARN\] grants \(legacy_token_mode\):/)
    assert.match(output, /\[WARN\] knowledge_health \(stale\): Knowledge index has 3 stale object\(s\) \(5\/8 indexed\)\./)
    assert.match(output, /reindex/i)
    assert.equal(output.includes('legacy.owner@example.invalid'), false)
    assert.equal(output.includes('aur_mcp_legacy_token_123'), false)
  })
})

test('doctor fails with actionable guidance on email_verification_required without leaking email or token', async () => {
  const syntheticEmail = 'unverified.synth@example.invalid'
  const syntheticToken = 'aur_mcp_client_unverified_123'
  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, status: 'healthy' }))
      return
    }
    res.statusCode = 403
    res.end(JSON.stringify({
      code: 'email_verification_required',
      error: `Confirm ${syntheticEmail} before using AuroraCloud`,
      email: syntheticEmail,
    }))
  }, { AURORA_API_TOKEN: syntheticToken }, async () => {
    let output = ''
    const exitCode = await runDoctorCli({ write: (chunk) => { output += chunk } })
    assert.equal(exitCode, 1)
    assert.match(output, /\[FAIL\] auth \(email_verification_required\):/)
    assert.match(output, /confirmation link/i)
    assert.match(output, /No new token is needed/i)
    assert.equal(output.includes(syntheticEmail), false)
    assert.equal(output.includes(syntheticToken), false)
  })
})

test('doctor fails with actionable guidance on 401, 410 Gone, zero grants, and per-workspace permission/server errors', async () => {
  // 401 rejected token
  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/health') { res.end(JSON.stringify({ ok: true })); return }
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'revoked token details' }))
  }, { AURORA_API_TOKEN: 'aur_mcp_client_revoked_123' }, async () => {
    let output = ''
    assert.equal(await runDoctorCli({ write: (chunk) => { output += chunk } }), 1)
    assert.match(output, /\[FAIL\] auth \(authentication_failed\):/)
    assert.match(output, /Settings → Workspace → MCP Access/)
    assert.equal(output.includes('revoked token details'), false)
    assert.equal(output.includes('aur_mcp_client_revoked_123'), false)
  })

  // 410 Gone retired route
  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/health') { res.end(JSON.stringify({ ok: true })); return }
    res.statusCode = 410
    res.end(JSON.stringify({ error: 'legacy route retired internal detail' }))
  }, { AURORA_API_TOKEN: 'aur_mcp_client_gone_123' }, async () => {
    let output = ''
    assert.equal(await runDoctorCli({ write: (chunk) => { output += chunk } }), 1)
    assert.match(output, /\[FAIL\] auth \(resource_retired\):/)
    assert.match(output, /Update @ogard-labs\/aurora-mcp/)
    assert.equal(output.includes('legacy route retired internal detail'), false)
  })

  // Zero granted workspaces
  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/health') { res.end(JSON.stringify({ ok: true })); return }
    res.end(JSON.stringify({ items: [] }))
  }, { AURORA_API_TOKEN: 'aur_mcp_client_empty_grants' }, async () => {
    let output = ''
    assert.equal(await runDoctorCli({ write: (chunk) => { output += chunk } }), 1)
    assert.match(output, /\[FAIL\] grants \(no_workspace_grants\):/)
    assert.match(output, /grant at least one workspace/i)
  })

  // Per-workspace 403 object_read + 500 knowledge_health
  await withEnvAndServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/health') { res.end(JSON.stringify({ ok: true })); return }
    if (url.pathname === '/api/mcp/workspaces') {
      res.end(JSON.stringify({
        items: [{
          workspaceId: 'ws-denied',
          alias: 'synth-denied',
          name: 'Denied Space',
          role: 'viewer',
          scopes: [],
          grantId: 'grant-denied',
          expiresAt: null,
        }],
      }))
      return
    }
    if (url.pathname === '/api/collections/objects/records') {
      res.statusCode = 403
      res.end(JSON.stringify({ error: 'missing read:objects' }))
      return
    }
    res.statusCode = 500
    res.end(JSON.stringify({ error: 'internal stack trace detail' }))
  }, { AURORA_API_TOKEN: 'aur_mcp_client_denied_123' }, async () => {
    let output = ''
    assert.equal(await runDoctorCli({ write: (chunk) => { output += chunk } }), 1)
    assert.match(output, /\[FAIL\] object_read \(permission_denied\):/)
    assert.match(output, /Grant the read:objects scope/)
    assert.match(output, /\[FAIL\] knowledge_health \(server_error\):/)
    assert.equal(output.includes('internal stack trace detail'), false)
  })
})

test('doctor fails clearly when AURORA_API_URL is unreachable', async () => {
  // Reserve an ephemeral port and close it immediately so connection fails fast.
  const temp = createServer((_req, res) => res.end())
  await new Promise<void>((resolve) => temp.listen(0, '127.0.0.1', resolve))
  const closedPort = (temp.address() as AddressInfo).port
  await new Promise<void>((resolve, reject) => temp.close((error) => error ? reject(error) : resolve()))

  const savedUrl = process.env['AURORA_API_URL']
  const savedToken = process.env['AURORA_API_TOKEN']
  const savedRetries = process.env['AURORA_MAX_RETRIES']
  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${closedPort}`
    process.env['AURORA_API_TOKEN'] = 'aur_mcp_client_unreachable_test'
    process.env['AURORA_MAX_RETRIES'] = '0'
    resetAuroraClientForTests()

    let output = ''
    const exitCode = await runDoctorCli({ write: (chunk) => { output += chunk } })
    assert.equal(exitCode, 1)
    assert.match(output, /\[FAIL\] reachability \(network_error\):/)
    assert.match(output, /Confirm AURORA_API_URL/)
    assert.equal(output.includes('aur_mcp_client_unreachable_test'), false)
  } finally {
    if (savedUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = savedUrl
    if (savedToken === undefined) delete process.env['AURORA_API_TOKEN']
    else process.env['AURORA_API_TOKEN'] = savedToken
    if (savedRetries === undefined) delete process.env['AURORA_MAX_RETRIES']
    else process.env['AURORA_MAX_RETRIES'] = savedRetries
    resetAuroraClientForTests()
  }
})

test('doctor gives clear guidance without echoing token when an aur_oauth_* or aur_mcp_rs_* token is passed to stdio', () => {
  for (const oauthToken of [
    'aur_oauth_mcp_synth_access_token_123',
    'aur_oauth_rt_synth_refresh_token_456',
    'aur_oauth_code_synth_code_789',
    'aur_oauth_req_synth_req_012',
  ]) {
    const report = checkDoctorConfig({
      AURORA_API_URL: 'https://api.example.invalid',
      AURORA_API_TOKEN: oauthToken,
    })
    assert.equal(report.ok, false)
    assert.equal(report.credentialMode, 'unknown')
    assert.ok(
      report.checks.some((check) => check.code === 'oauth_token_not_supported_in_stdio'),
      `expected oauth_token_not_supported_in_stdio for ${oauthToken}`,
    )
    const rendered = formatDoctorReport(report)
    assert.equal(rendered.includes(oauthToken), false, `doctor output must not echo ${oauthToken}`)
    assert.match(rendered, /aur_mcp_client_/)
    assert.match(rendered, /remote Streamable HTTP/i)
  }

  const rsSecret = 'aur_mcp_rs_synth_secret_999'
  const rsReport = checkDoctorConfig({
    AURORA_API_URL: 'https://api.example.invalid',
    AURORA_API_TOKEN: rsSecret,
  })
  assert.equal(rsReport.ok, false)
  assert.ok(rsReport.checks.some((check) => check.code === 'resource_server_secret_not_supported_in_stdio'))
  const rsRendered = formatDoctorReport(rsReport)
  assert.equal(rsRendered.includes(rsSecret), false)
  assert.match(rsRendered, /AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET/)
})
