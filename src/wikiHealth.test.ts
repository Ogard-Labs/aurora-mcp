import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
import { AuroraApiError, toSafeToolError } from './errors.js'
import { getToolDefinitions } from './toolCatalog.js'
import { executeToolCall, formatToolResult } from './tools.js'
import type { WorkspaceKnowledgeHealth } from './wikiHealth.js'

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse, url: URL) => void,
  run: () => Promise<void>,
): Promise<void> {
  const previousApiUrl = process.env['AURORA_API_URL']
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    handler(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${address.port}`
    resetAuroraClientForTests()
    await run()
  } finally {
    if (previousApiUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousApiUrl
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
}

function makeSource(index: number) {
  return {
    sourceId: `object:page-${index}`,
    workspaceId: 'workspace-1',
    objectId: `page-${index}`,
    kind: 'object',
    title: `Page ${index}`,
    objectType: 'page',
    icon: null,
    breadcrumb: [],
    deepLink: `/object/page-${index}`,
    snippet: `Snippet ${index}`,
    plainText: null,
    blockId: null,
    updatedAt: '2026-07-01T12:00:00.000Z',
    score: null,
    matchedFields: ['title'],
    availability: 'available',
    relationships: [],
  }
}

test('wiki_health and wiki_reindex declare accurate annotations in the tool catalog', () => {
  const byName = new Map(getToolDefinitions().map((tool) => [tool.name, tool]))
  const health = byName.get('wiki_health')
  const reindex = byName.get('wiki_reindex')
  assert.ok(health)
  assert.ok(reindex)
  assert.deepEqual(health.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  })
  assert.deepEqual(reindex.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  })
})

test('wiki_health covers every status and recovery action with plain-language advice', async () => {
  const cases: Array<{ health: WorkspaceKnowledgeHealth; expectPattern: RegExp }> = [
    {
      health: {
        status: 'current',
        indexedObjectCount: 12,
        eligibleObjectCount: 12,
        staleObjectCount: 0,
        lastIndexedAt: '2026-07-01T12:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'ready',
        recoveryActions: ['none'],
      },
      expectPattern: /up to date/i,
    },
    {
      health: {
        status: 'indexing',
        indexedObjectCount: 4,
        eligibleObjectCount: 12,
        staleObjectCount: 0,
        lastIndexedAt: '2026-07-01T12:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['reindex'],
      },
      expectPattern: /wiki_reindex/,
    },
    {
      health: {
        status: 'stale',
        indexedObjectCount: 12,
        eligibleObjectCount: 12,
        staleObjectCount: 3,
        lastIndexedAt: '2026-07-01T11:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['reindex'],
      },
      expectPattern: /wiki_reindex/,
    },
    {
      health: {
        status: 'disabled',
        indexedObjectCount: 0,
        eligibleObjectCount: 12,
        staleObjectCount: 0,
        lastIndexedAt: null,
        semanticIndexingEnabled: false,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['open_settings'],
      },
      expectPattern: /workspace settings/i,
    },
    {
      health: {
        status: 'encrypted_locked',
        indexedObjectCount: 0,
        eligibleObjectCount: 0,
        staleObjectCount: 0,
        lastIndexedAt: null,
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'unavailable',
        recoveryActions: ['unlock_workspace'],
      },
      expectPattern: /end-to-end encryption/i,
    },
    {
      health: {
        status: 'provider_missing',
        indexedObjectCount: 5,
        eligibleObjectCount: 12,
        staleObjectCount: 0,
        lastIndexedAt: '2026-07-01T10:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'unavailable',
        recoveryActions: ['open_settings'],
      },
      expectPattern: /embedding provider/i,
    },
    {
      health: {
        status: 'offline_unavailable',
        indexedObjectCount: 0,
        eligibleObjectCount: 0,
        staleObjectCount: 0,
        lastIndexedAt: null,
        semanticIndexingEnabled: false,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['none'],
      },
      expectPattern: /temporarily unavailable/i,
    },
    {
      health: {
        status: 'unsupported',
        indexedObjectCount: 0,
        eligibleObjectCount: 0,
        staleObjectCount: 0,
        lastIndexedAt: null,
        semanticIndexingEnabled: false,
        localEmbeddingStatus: 'not_configured',
        recoveryActions: ['none'],
      },
      expectPattern: /does not support/i,
    },
  ]

  let currentHealth = cases[0]!.health
  await withServer((req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/knowledge/workspaces/workspace-1/health') {
      res.end(JSON.stringify(currentHealth))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    for (const testCase of cases) {
      currentHealth = testCase.health
      const result = await executeToolCall('wiki_health', {}, 'workspace-1')
      assert.equal(result.type, 'knowledge_health', testCase.health.status)
      if (result.type !== 'knowledge_health') return
      assert.deepEqual(result.health, testCase.health)
      assert.equal(result.advice.length, testCase.health.recoveryActions.length)
      assert.equal(result.advice[0]?.action, testCase.health.recoveryActions[0])
      assert.match(result.advice[0]?.message ?? '', testCase.expectPattern)
      const text = formatToolResult(result)
      assert.match(text, new RegExp(`Status: ${testCase.health.status}`))
      assert.match(text, testCase.expectPattern)
    }
  })
})

test('wiki_reindex starts a reindex and returns counts and refreshed health', async () => {
  const requests: string[] = []
  await withServer((req, res, url) => {
    requests.push(`${req.method} ${url.pathname}`)
    if (req.method === 'POST' && url.pathname === '/api/knowledge/workspaces/workspace-1/reindex') {
      res.end(JSON.stringify({
        repair: { reindexedObjectCount: 4, failedObjectCount: 1 },
        health: {
          status: 'current',
          indexedObjectCount: 10,
          eligibleObjectCount: 10,
          staleObjectCount: 0,
          lastIndexedAt: '2026-07-01T12:05:00.000Z',
          semanticIndexingEnabled: true,
          localEmbeddingStatus: 'not_configured',
          recoveryActions: ['none'],
        },
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    const result = await executeToolCall('wiki_reindex', {}, 'workspace-1')
    assert.equal(result.type, 'knowledge_reindex')
    if (result.type !== 'knowledge_reindex') return
    assert.equal(result.reindexed_count, 4)
    assert.equal(result.failed_count, 1)
    assert.equal(result.health.status, 'current')
    assert.match(formatToolResult(result), /Reindexed 4 object\(s\) \(failed: 1\)/)
    assert.deepEqual(requests, ['POST /api/knowledge/workspaces/workspace-1/reindex'])
  })
})

test('wiki_search and wiki_recent add a stale/unavailable note only when health says so, costing at most one extra request', async () => {
  let searchItems: unknown[] = []
  let recentItems: unknown[] = []
  let healthResponse: { status: number; body: unknown } = {
    status: 200,
    body: {
      status: 'stale',
      indexedObjectCount: 8,
      eligibleObjectCount: 10,
      staleObjectCount: 2,
      lastIndexedAt: '2026-07-01T10:00:00.000Z',
      semanticIndexingEnabled: true,
      localEmbeddingStatus: 'not_configured',
      recoveryActions: ['reindex'],
    },
  }
  const paths: string[] = []

  await withServer((_req, res, url) => {
    paths.push(url.pathname)
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/search') {
      res.end(JSON.stringify({ workspaceId: 'workspace-1', query: 'x', limit: 50, items: searchItems }))
      return
    }
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/recent') {
      res.end(JSON.stringify({ workspaceId: 'workspace-1', query: null, limit: 6, items: recentItems }))
      return
    }
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/health') {
      res.statusCode = healthResponse.status
      res.end(JSON.stringify(healthResponse.body))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    // 1. Empty search + stale health -> adds note pointing to wiki_health, at most 1 extra request.
    paths.length = 0
    searchItems = []
    const staleSearch = await executeToolCall('wiki_search', { query: 'missing' }, 'workspace-1')
    assert.equal(staleSearch.type, 'knowledge_sources')
    if (staleSearch.type !== 'knowledge_sources') return
    assert.match(staleSearch.note ?? '', /wiki_health/)
    assert.match(formatToolResult(staleSearch), /wiki_health/)
    assert.deepEqual(paths, [
      '/api/knowledge/workspaces/workspace-1/search',
      '/api/knowledge/workspaces/workspace-1/health',
    ])

    // 2. Empty recent + encrypted_locked health -> adds note pointing to wiki_health.
    paths.length = 0
    recentItems = []
    healthResponse = {
      status: 200,
      body: {
        status: 'encrypted_locked',
        indexedObjectCount: 0,
        eligibleObjectCount: 0,
        staleObjectCount: 0,
        lastIndexedAt: null,
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'unavailable',
        recoveryActions: ['unlock_workspace'],
      },
    }
    const lockedRecent = await executeToolCall('wiki_recent', {}, 'workspace-1')
    assert.equal(lockedRecent.type, 'knowledge_sources')
    if (lockedRecent.type !== 'knowledge_sources') return
    assert.match(lockedRecent.note ?? '', /end-to-end encrypted.*wiki_health/i)
    assert.equal(paths.filter((p) => p.endsWith('/health')).length, 1)

    // 3. Empty search + current health -> NO note.
    paths.length = 0
    healthResponse = {
      status: 200,
      body: {
        status: 'current',
        indexedObjectCount: 10,
        eligibleObjectCount: 10,
        staleObjectCount: 0,
        lastIndexedAt: '2026-07-01T12:00:00.000Z',
        semanticIndexingEnabled: true,
        localEmbeddingStatus: 'ready',
        recoveryActions: ['none'],
      },
    }
    const healthyEmpty = await executeToolCall('wiki_search', { query: 'missing' }, 'workspace-1')
    assert.equal(healthyEmpty.type, 'knowledge_sources')
    if (healthyEmpty.type !== 'knowledge_sources') return
    assert.equal(healthyEmpty.note, undefined)

    // 4. Plentiful search results (>= 3) -> skips health call altogether (0 extra requests).
    paths.length = 0
    searchItems = [makeSource(1), makeSource(2), makeSource(3)]
    const fullSearch = await executeToolCall('wiki_search', { query: 'page' }, 'workspace-1')
    assert.equal(fullSearch.type, 'knowledge_sources')
    if (fullSearch.type !== 'knowledge_sources') return
    assert.equal(fullSearch.note, undefined)
    assert.deepEqual(paths, ['/api/knowledge/workspaces/workspace-1/search'])

    // 5. Health endpoint failure never fails wiki_search.
    paths.length = 0
    searchItems = []
    healthResponse = { status: 503, body: { error: 'private upstream outage' } }
    const degradedProbe = await executeToolCall('wiki_search', { query: 'missing' }, 'workspace-1')
    assert.equal(degradedProbe.type, 'knowledge_sources')
    if (degradedProbe.type !== 'knowledge_sources') return
    assert.equal(degradedProbe.note, undefined)
  })
})

test('MCP grant and workspace error codes map to safe public messages without leaking upstream bodies', () => {
  const denied = toSafeToolError(new AuroraApiError(403, 'mcp_grant_denied', 'private grant id g-999'))
  assert.equal(denied.code, 'permission_denied')
  assert.equal(denied.retryable, false)
  assert.match(denied.message, /grant/i)
  assert.doesNotMatch(denied.message, /g-999/)

  const missingWorkspace = toSafeToolError(new AuroraApiError(400, 'mcp_workspace_required', 'internal hint ws-secret'))
  assert.equal(missingWorkspace.code, 'invalid_input')
  assert.equal(missingWorkspace.retryable, false)
  assert.match(missingWorkspace.message, /workspace_id/i)
  assert.doesNotMatch(missingWorkspace.message, /ws-secret/)
})
