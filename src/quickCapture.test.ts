import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { getAuroraClient, resetAuroraClientForTests } from './auroraClient.js'
import type { AuroraConnectionContext } from './contracts.js'
import { createAuroraMcpServer } from './server.js'
import { executeToolCall, formatToolResult, toMcpToolCallResult } from './tools.js'

const WS = 'workspace-1'
const NOW = () => new Date('2026-09-29T10:00:00Z')

type MockObject = {
  id: string
  workspace_id: string
  type: string
  title: string | null
  icon: string | null
  parent_id: string | null
  is_deleted: boolean
  is_template: boolean
  created_at: string
  updated_at: string
}

type MockProperty = {
  id: string
  object_id: string
  workspace_id: string
  key: string
  value_type: string
  value_text: string | null
  value_num: number | null
  value_date: string | null
  value_bool: boolean | null
  value_ref: string | null
  updated_at: string
}

type MockContent = {
  id: string
  object_id: string
  workspace_id: string
  content_json: Record<string, unknown> | string | null
  updated_at: string
}

type MockState = {
  objects: MockObject[]
  properties: MockProperty[]
  contents: MockContent[]
  members: Array<{ userId: string; name: string | null; email: string; role: string }>
  authUserId?: string
  clientToken?: string
  writes: Array<{ method: string; path: string; body: Record<string, unknown> }>
  reads: Array<{ method: string; path: string; filter: string | null }>
  failCreateObjectAt?: number
  failContentWrite?: { status: number; code: string; message: string }
  failPropertyWriteAt?: number
}

function page(items: unknown[]): string {
  return JSON.stringify({ items, page: 1, perPage: 50, totalPages: 1, totalItems: items.length })
}

function defaultState(overrides: Partial<MockState> = {}): MockState {
  return {
    objects: [
      {
        id: 'list-obj-home', workspace_id: WS, type: 'task_list', title: 'Home renovation', icon: null, parent_id: null,
        is_deleted: false, is_template: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'list-obj-work', workspace_id: WS, type: 'task_list', title: 'Work', icon: null, parent_id: null,
        is_deleted: false, is_template: false, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
      },
    ],
    properties: [
      { id: 'p-lh-1', object_id: 'list-obj-home', workspace_id: WS, key: 'list_id', value_type: 'text', value_text: 'list-home', value_num: null, value_date: null, value_bool: null, value_ref: null, updated_at: '2026-01-01T00:00:00Z' },
      { id: 'p-lh-2', object_id: 'list-obj-home', workspace_id: WS, key: 'default_status', value_type: 'text', value_text: 'Todo', value_num: null, value_date: null, value_bool: null, value_ref: null, updated_at: '2026-01-01T00:00:00Z' },
      { id: 'p-lw-1', object_id: 'list-obj-work', workspace_id: WS, key: 'list_id', value_type: 'text', value_text: 'list-work', value_num: null, value_date: null, value_bool: null, value_ref: null, updated_at: '2026-01-02T00:00:00Z' },
      { id: 'p-lw-2', object_id: 'list-obj-work', workspace_id: WS, key: 'default_status', value_type: 'text', value_text: 'Backlog', value_num: null, value_date: null, value_bool: null, value_ref: null, updated_at: '2026-01-02T00:00:00Z' },
    ],
    contents: [],
    members: [
      { userId: 'u-kari', name: 'Kari Nordmann', email: 'kari@example.com', role: 'editor' },
      { userId: 'u-anna', name: 'Anna Berg', email: 'anna@example.com', role: 'editor' },
      { userId: 'u-me', name: 'Henrik', email: 'henrik@example.com', role: 'owner' },
    ],
    authUserId: 'u-me',
    writes: [],
    reads: [],
    ...overrides,
  }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {}
}

function filterValue(filter: string, field: string): string | null {
  const match = new RegExp(`\\b${field}\\b\\s*=\\s*"([^"]+)"`).exec(filter)
  return match?.[1] ?? null
}

async function withMockBackend(state: MockState, run: () => Promise<void>): Promise<void> {
  const previousApiUrl = process.env['AURORA_API_URL']
  let nextId = 1
  let objectCreates = 0
  let propertyWrites = 0

  const server = createServer((req: IncomingMessage, res: ServerResponse<IncomingMessage>) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const filter = url.searchParams.get('filter')
      res.setHeader('content-type', 'application/json')

      if (req.method === 'GET') {
        state.reads.push({ method: 'GET', path: url.pathname, filter })
        if (url.pathname === '/auth/me') {
          res.end(JSON.stringify({ user: { id: state.authUserId ?? 'u-me' } }))
          return
        }
        if (url.pathname === `/workspaces/${WS}/members`) {
          res.end(JSON.stringify({ members: state.members }))
          return
        }
        if (url.pathname === '/api/collections/task_lists/records') {
          res.end(page([]))
          return
        }
        if (url.pathname === '/api/collections/objects/records') {
          const f = filter ?? ''
          const titleFilter = filterValue(f, 'title')
          const types = [...f.matchAll(/\btype\b\s*=\s*"([^"]+)"/g)].map((m) => m[1]!)
          const excludeDeleted = /\bis_deleted\b\s*=\s*false\b/.test(f)
          const excludeTemplate = /\bis_template\b\s*=\s*false\b/.test(f)
          const items = state.objects.filter((obj) => {
            if (titleFilter !== null && obj.title !== titleFilter) return false
            if (types.length > 0 && !types.includes(obj.type)) return false
            if (excludeDeleted && obj.is_deleted) return false
            if (excludeTemplate && obj.is_template) return false
            return true
          })
          res.end(page(items))
          return
        }
        const objGetMatch = /^\/api\/collections\/objects\/records\/([^/]+)$/.exec(url.pathname)
        if (objGetMatch) {
          const found = state.objects.find((obj) => obj.id === decodeURIComponent(objGetMatch[1]!))
          if (!found) { res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' })); return }
          res.end(JSON.stringify(found))
          return
        }
        if (url.pathname === '/api/collections/object_properties/records') {
          const f = filter ?? ''
          const objectIds = [...f.matchAll(/\bobject_id\b\s*=\s*"([^"]+)"/g)].map((m) => m[1]!)
          const key = filterValue(f, 'key')
          const items = state.properties.filter((prop) => {
            if (objectIds.length > 0 && !objectIds.includes(prop.object_id)) return false
            if (key !== null && prop.key !== key) return false
            return true
          })
          res.end(page(items))
          return
        }
        if (url.pathname === '/api/collections/content/records') {
          const objectId = filterValue(filter ?? '', 'object_id')
          const items = state.contents.filter((row) => objectId === null || row.object_id === objectId)
          res.end(page(items))
          return
        }
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'not found' }))
        return
      }

      const body = await readBody(req)
      state.writes.push({ method: req.method ?? '', path: url.pathname, body })

      if (req.method === 'POST' && url.pathname === '/api/collections/objects/records') {
        objectCreates += 1
        if (state.failCreateObjectAt === objectCreates) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: 'private upstream stack trace' }))
          return
        }
        const created: MockObject = {
          id: typeof body['id'] === 'string' ? body['id'] : `obj-created-${nextId++}`,
          workspace_id: String(body['workspace_id'] ?? WS),
          type: String(body['type'] ?? 'page'),
          title: typeof body['title'] === 'string' ? body['title'] : null,
          icon: typeof body['icon'] === 'string' && body['icon'] ? body['icon'] : null,
          parent_id: typeof body['parent_id'] === 'string' && body['parent_id'] ? body['parent_id'] : null,
          is_deleted: Boolean(body['is_deleted']),
          is_template: Boolean(body['is_template']),
          created_at: '2026-09-29T10:00:00Z',
          updated_at: '2026-09-29T10:00:00Z',
        }
        state.objects.push(created)
        res.statusCode = 201
        res.end(JSON.stringify(created))
        return
      }

      const objPatchMatch = /^\/api\/collections\/objects\/records\/([^/]+)$/.exec(url.pathname)
      if (req.method === 'PATCH' && objPatchMatch) {
        const target = state.objects.find((obj) => obj.id === decodeURIComponent(objPatchMatch[1]!))
        if (!target) { res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' })); return }
        if (typeof body['title'] === 'string') target.title = body['title']
        if (typeof body['is_deleted'] === 'boolean') target.is_deleted = body['is_deleted']
        res.end(JSON.stringify(target))
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/collections/object_properties/records') {
        propertyWrites += 1
        if (state.failPropertyWriteAt === propertyWrites) {
          res.statusCode = 403
          res.end(JSON.stringify({ code: 'write_refused', error: 'forbidden' }))
          return
        }
        const prop: MockProperty = {
          id: `prop-${nextId++}`,
          object_id: String(body['object_id'] ?? ''),
          workspace_id: WS,
          key: String(body['key'] ?? ''),
          value_type: String(body['value_type'] ?? 'text'),
          value_text: (body['value_text'] as string | null) ?? null,
          value_num: (body['value_num'] as number | null) ?? null,
          value_date: (body['value_date'] as string | null) ?? null,
          value_bool: (body['value_bool'] as boolean | null) ?? null,
          value_ref: (body['value_ref'] as string | null) ?? null,
          updated_at: '2026-09-29T10:00:00Z',
        }
        state.properties.push(prop)
        res.statusCode = 201
        res.end(JSON.stringify(prop))
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/collections/content/records') {
        if (state.failContentWrite) {
          res.statusCode = state.failContentWrite.status
          res.end(JSON.stringify({ code: state.failContentWrite.code, error: state.failContentWrite.message }))
          return
        }
        const row: MockContent = {
          id: `content-${nextId++}`,
          object_id: String(body['object_id'] ?? ''),
          workspace_id: WS,
          content_json: (body['content_json'] as Record<string, unknown> | string | null) ?? null,
          updated_at: '2026-09-29T10:00:00Z',
        }
        state.contents.push(row)
        res.statusCode = 201
        res.end(JSON.stringify(row))
        return
      }

      const contentPatchMatch = /^\/api\/collections\/content\/records\/([^/]+)$/.exec(url.pathname)
      if (req.method === 'PATCH' && contentPatchMatch) {
        if (state.failContentWrite) {
          res.statusCode = state.failContentWrite.status
          res.end(JSON.stringify({ code: state.failContentWrite.code, error: state.failContentWrite.message }))
          return
        }
        const row = state.contents.find((entry) => entry.id === decodeURIComponent(contentPatchMatch[1]!))
        if (!row) { res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' })); return }
        row.content_json = (body['content_json'] as Record<string, unknown> | string | null) ?? null
        res.end(JSON.stringify(row))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not found' }))
    })()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${address.port}`
    resetAuroraClientForTests()
    getAuroraClient().authStore.save(state.clientToken ?? 'aur_mcp_legacy_test', state.clientToken ? null : { id: state.authUserId ?? 'u-me' })
    await run()
  } finally {
    if (previousApiUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousApiUrl
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  }
}

// ── quick_add_task ───────────────────────────────────────────────────────────

test('quick_add_task parses English grammar, resolves workspace entities, and writes the task', async () => {
  const state = defaultState()
  await withMockBackend(state, async () => {
    const result = await executeToolCall('quick_add_task', {
      text: 'Call the plumber tomorrow 3pm #leak @kari !2 /Home renovation *in progress',
      time_zone: 'Europe/Oslo',
      language: 'en',
    }, WS, { now: NOW })

    assert.equal(result.type, 'task_quick_added')
    if (result.type !== 'task_quick_added') return
    assert.equal(result.title, 'Call the plumber')
    assert.equal(result.status, 'In Progress')
    assert.equal(result.task_list_name, 'Home renovation')
    assert.equal(result.parsed.due_date, '2026-09-30T15:00')
    assert.equal(result.parsed.priority, 'High')
    assert.deepEqual(result.parsed.labels, ['leak'])
    assert.deepEqual(result.parsed.assignees, [{ id: 'u-kari', name: 'Kari Nordmann' }])
    assert.deepEqual(result.parsed.task_list, { id: 'list-home', name: 'Home renovation' })

    const createdObj = state.objects.find((obj) => obj.id === result.id)
    assert.equal(createdObj?.type, 'task')
    assert.equal(createdObj?.title, 'Call the plumber')
    const props = new Map(state.properties.filter((p) => p.object_id === result.id).map((p) => [p.key, p.value_text ?? p.value_date]))
    assert.equal(props.get('due_date'), '2026-09-30T15:00')
    assert.equal(props.get('priority'), 'High')
    assert.equal(props.get('status'), 'In Progress')
    assert.equal(props.get('task_list_id'), 'list-home')
    assert.equal(props.get('assignee'), 'u-kari')
    assert.equal(props.get('tags'), 'leak')
    assert.match(formatToolResult(result), /Task created: "Call the plumber"/)
  })
})

test('quick_add_task supports Norwegian grammar, default list status, and dry_run without writes', async () => {
  const state = defaultState()
  await withMockBackend(state, async () => {
    const preview = await executeToolCall('quick_add_task', {
      text: 'Ring rørlegger i morgen kl 15 #lekkasje /work !høy *pågår',
      time_zone: 'Europe/Oslo',
      language: 'nb',
      dry_run: true,
    }, WS, { now: NOW })

    assert.equal(preview.type, 'quick_add_preview')
    if (preview.type !== 'quick_add_preview') return
    assert.equal(preview.parsed.title, 'Ring rørlegger')
    assert.equal(preview.parsed.due_date, '2026-09-30T15:00')
    assert.equal(preview.parsed.priority, 'High')
    assert.equal(preview.parsed.status, 'In Progress')
    assert.deepEqual(preview.parsed.task_list, { id: 'list-work', name: 'Work' })
    assert.deepEqual(preview.parsed.labels, ['lekkasje'])
    assert.equal(state.writes.length, 0, 'dry_run must perform zero writes')
    assert.match(formatToolResult(preview), /Dry run \(nothing written\)/)

    // Without explicit *status, list default_status ('Backlog' on Work) is applied.
    const defaultStatusPreview = await executeToolCall('quick_add_task', {
      text: 'Draft memo /work',
      dry_run: true,
    }, WS, { now: NOW })
    assert.equal(defaultStatusPreview.type, 'quick_add_preview')
    if (defaultStatusPreview.type !== 'quick_add_preview') return
    assert.equal(defaultStatusPreview.parsed.status, 'Backlog')
    assert.equal(state.writes.length, 0)
  })
})

test('quick_add_task explains @me limitation on MCP client credentials and validates inputs before reads', async () => {
  const state = defaultState({ clientToken: 'aur_mcp_client_test' })
  await withMockBackend(state, async () => {
    const badZone = await executeToolCall('quick_add_task', { text: 'Test', time_zone: 'Mars/Olympus' }, WS)
    assert.equal(badZone.type, 'error')
    assert.equal(state.reads.length, 0)

    const badLang = await executeToolCall('quick_add_task', { text: 'Test', language: 'de' }, WS)
    assert.equal(badLang.type, 'error')
    assert.equal(state.reads.length, 0)

    const badDryRun = await executeToolCall('quick_add_task', { text: 'Test', dry_run: 'yes' }, WS)
    assert.equal(badDryRun.type, 'error')
    assert.equal(state.reads.length, 0)

    const clientMe = await executeToolCall('quick_add_task', { text: 'Review PR @me', dry_run: true }, WS, { now: NOW })
    assert.equal(clientMe.type, 'quick_add_preview')
    if (clientMe.type !== 'quick_add_preview') return
    assert.deepEqual(clientMe.parsed.assignees, [])
    assert.equal(clientMe.parsed.title, 'Review PR @me')
    assert.match(clientMe.note ?? '', /MCP client credentials/)
  })
})

// ── create_tasks (prevalidated bounded batch) ────────────────────────────────

test('create_tasks rejects empty or over-limit batches before any network call', async () => {
  const state = defaultState()
  await withMockBackend(state, async () => {
    const empty = await executeToolCall('create_tasks', { items: [] }, WS)
    assert.equal(empty.type, 'error')
    assert.equal(empty.code, 'invalid_input')

    const tooMany = await executeToolCall('create_tasks', {
      items: Array.from({ length: 26 }, (_, i) => ({ title: `Task ${i + 1}` })),
    }, WS)
    assert.equal(tooMany.type, 'error')
    assert.equal(tooMany.code, 'invalid_input')
    assert.match(tooMany.message, /at most 25/)

    assert.equal(state.reads.length, 0)
    assert.equal(state.writes.length, 0)
  })
})

test('create_tasks prevalidates every item before writing anything and reports each item', async () => {
  const state = defaultState()
  await withMockBackend(state, async () => {
    const result = await executeToolCall('create_tasks', {
      items: [
        { title: 'Valid task', task_list: 'Work', priority: 'High' },
        { title: 'Bad status task', status: 'NotAStatus' },
        { title: 'Bad date & list', due_date: '2026-02-31', task_list: 'Nonexistent' },
      ],
    }, WS)

    assert.equal(result.type, 'tasks_created')
    if (result.type !== 'tasks_created') return
    assert.equal(result.written, false)
    assert.equal(result.created_count, 0)
    assert.equal(result.error_count, 2)
    assert.equal(state.writes.length, 0, 'no write may occur when any item fails prevalidation')

    assert.deepEqual(result.results.map((r) => [r.index, r.status]), [
      [0, 'skipped'],
      [1, 'error'],
      [2, 'error'],
    ])
    assert.equal(result.results[0]!.task_status, 'Backlog')
    assert.equal(result.results[0]!.task_list_name, 'Work')
    assert.match(result.results[1]!.error ?? '', /Unknown task status/)
    assert.match(result.results[2]!.error ?? '', /Invalid due_date/)
    assert.match(result.results[2]!.error ?? '', /Could not resolve task list/)

    const mcp = toMcpToolCallResult(result)
    assert.equal(mcp.isError, true)
    assert.match(mcp.content[0].text, /Nothing was written/)
  })
})

test('create_tasks creates up to 25 tasks in order with bounded metadata lookups and per-item results', async () => {
  const state = defaultState()
  await withMockBackend(state, async () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      title: `Batch item ${i + 1}`,
      task_list: i % 2 === 0 ? 'Home renovation' : 'Work',
      assignees: i === 0 ? ['kari'] : undefined,
      labels: ['sprint'],
      due_date: '2026-10-05',
    }))
    const result = await executeToolCall('create_tasks', { items }, WS)

    assert.equal(result.type, 'tasks_created')
    if (result.type !== 'tasks_created') return
    assert.equal(result.written, true)
    assert.equal(result.created_count, 25)
    assert.equal(result.error_count, 0)
    assert.equal(result.results.length, 25)
    assert.ok(result.results.every((entry, idx) => entry.index === idx && entry.status === 'created' && Boolean(entry.id)))
    assert.equal(result.results[0]!.task_status, 'Todo')
    assert.equal(result.results[1]!.task_status, 'Backlog')

    // Members were fetched only once across all 25 tasks.
    const memberReads = state.reads.filter((r) => r.path === `/workspaces/${WS}/members`)
    assert.equal(memberReads.length, 1)
    assert.equal(toMcpToolCallResult(result).isError, false)
  })
})

test('create_tasks reports runtime partial errors safely without leaking upstream details', async () => {
  const state = defaultState({ failCreateObjectAt: 2 })
  await withMockBackend(state, async () => {
    const result = await executeToolCall('create_tasks', {
      items: [
        { title: 'First task' },
        { title: 'Failing task' },
        { title: 'Third task' },
      ],
    }, WS)

    assert.equal(result.type, 'tasks_created')
    if (result.type !== 'tasks_created') return
    assert.equal(result.written, true)
    assert.equal(result.created_count, 2)
    assert.equal(result.error_count, 1)
    assert.equal(result.results[0]!.status, 'created')
    assert.equal(result.results[1]!.status, 'error')
    assert.equal(result.results[1]!.id, null)
    assert.doesNotMatch(result.results[1]!.error ?? '', /private upstream stack trace/)
    assert.equal(result.results[2]!.status, 'created')
  })
})

// ── append_to_daily_note ─────────────────────────────────────────────────────

test('append_to_daily_note creates an app-compatible daily note when missing and uses time_zone for default date', async () => {
  const state = defaultState()
  const lateUtc = () => new Date('2026-09-29T23:30:00Z')
  await withMockBackend(state, async () => {
    const oslo = await executeToolCall('append_to_daily_note', {
      text: 'Morning check-in\nReview roadmap',
      time_zone: 'Europe/Oslo',
    }, WS, { now: lateUtc })

    assert.equal(oslo.type, 'daily_note_appended')
    if (oslo.type !== 'daily_note_appended') return
    assert.equal(oslo.date, '2026-09-30')
    assert.equal(oslo.object_type, 'daily')
    assert.equal(oslo.created, true)

    const noteObj = state.objects.find((obj) => obj.id === oslo.id)
    assert.equal(noteObj?.type, 'daily')
    assert.equal(noteObj?.title, '2026-09-30')
    assert.equal(noteObj?.icon, '📅')
    assert.equal(noteObj?.is_template, false)
    assert.equal(noteObj?.is_deleted, false)

    const content = state.contents.find((row) => row.object_id === oslo.id)
    assert.deepEqual(content?.content_json, {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Morning check-in' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Review roadmap' }] },
      ],
    })

    // Same instant in New York is still 2026-09-29.
    const ny = await executeToolCall('append_to_daily_note', {
      text: 'Evening note',
      time_zone: 'America/New_York',
    }, WS, { now: lateUtc })
    assert.equal(ny.type, 'daily_note_appended')
    if (ny.type !== 'daily_note_appended') return
    assert.equal(ny.date, '2026-09-29')
    assert.equal(ny.created, true)
  })
})

test('append_to_daily_note finds existing daily/note, prefers daily over note, ignores templates/deleted, and preserves existing blocks', async () => {
  const existingBlocks = [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Standup' }] },
    { type: 'callout', attrs: { type: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep me' }] }] },
    { type: 'paragraph', content: [] },
  ]
  const state = defaultState({
    objects: [
      { id: 'tpl-daily', workspace_id: WS, type: 'daily', title: '2026-09-29', icon: '📅', parent_id: null, is_deleted: false, is_template: true, created_at: '2026-09-28T00:00:00Z', updated_at: '2026-09-28T00:00:00Z' },
      { id: 'del-daily', workspace_id: WS, type: 'daily', title: '2026-09-29', icon: '📅', parent_id: null, is_deleted: true, is_template: false, created_at: '2026-09-28T01:00:00Z', updated_at: '2026-09-28T01:00:00Z' },
      { id: 'legacy-note', workspace_id: WS, type: 'note', title: '2026-09-29', icon: null, parent_id: null, is_deleted: false, is_template: false, created_at: '2026-09-29T06:00:00Z', updated_at: '2026-09-29T06:00:00Z' },
      { id: 'real-daily', workspace_id: WS, type: 'daily', title: '2026-09-29', icon: '📅', parent_id: null, is_deleted: false, is_template: false, created_at: '2026-09-29T07:00:00Z', updated_at: '2026-09-29T07:00:00Z' },
      { id: 'legacy-only', workspace_id: WS, type: 'note', title: '2026-09-28', icon: null, parent_id: null, is_deleted: false, is_template: false, created_at: '2026-09-28T08:00:00Z', updated_at: '2026-09-28T08:00:00Z' },
    ],
    contents: [
      { id: 'c-real', object_id: 'real-daily', workspace_id: WS, content_json: { type: 'doc', content: existingBlocks }, updated_at: '2026-09-29T07:00:00Z' },
      { id: 'c-legacy', object_id: 'legacy-only', workspace_id: WS, content_json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Existing note' }] }] }, updated_at: '2026-09-28T08:00:00Z' },
    ],
  })

  await withMockBackend(state, async () => {
    const appended = await executeToolCall('append_to_daily_note', {
      date: '2026-09-29',
      text: '- [ ] Follow up with design',
      format: 'markdown',
    }, WS)

    assert.equal(appended.type, 'daily_note_appended')
    if (appended.type !== 'daily_note_appended') return
    assert.equal(appended.id, 'real-daily')
    assert.equal(appended.object_type, 'daily')
    assert.equal(appended.created, false)

    const updated = state.contents.find((c) => c.object_id === 'real-daily')?.content_json as { content: Array<{ type: string }> }
    // Trailing empty paragraph was trimmed; heading + unsupported callout were preserved; checklist was appended.
    assert.deepEqual(updated.content.map((b) => b.type), ['heading', 'callout', 'taskList'])

    // Legacy 'note' daily note is also recognized when no 'daily' object exists for that date.
    const legacyRes = await executeToolCall('append_to_daily_note', {
      date: '2026-09-28',
      text: 'Added line',
    }, WS)
    assert.equal(legacyRes.type, 'daily_note_appended')
    if (legacyRes.type !== 'daily_note_appended') return
    assert.equal(legacyRes.id, 'legacy-only')
    assert.equal(legacyRes.object_type, 'note')
    assert.equal(legacyRes.created, false)
  })
})

test('append_to_daily_note preserves encrypted content and keeps the created note on content refusal', async () => {
  const encryptedState = defaultState({
    objects: [
      { id: 'enc-daily', workspace_id: WS, type: 'daily', title: '2026-09-29', icon: '📅', parent_id: null, is_deleted: false, is_template: false, created_at: '2026-09-29T07:00:00Z', updated_at: '2026-09-29T07:00:00Z' },
    ],
    contents: [
      { id: 'c-enc', object_id: 'enc-daily', workspace_id: WS, content_json: 'v2:ciphertext', updated_at: '2026-09-29T07:00:00Z' },
    ],
  })

  await withMockBackend(encryptedState, async () => {
    const refused = await executeToolCall('append_to_daily_note', { date: '2026-09-29', text: 'Should fail' }, WS)
    assert.equal(refused.type, 'error')
    assert.match(refused.message, /end-to-end encrypted/i)
    assert.equal(encryptedState.writes.length, 0)
  })

  const e2eeCreateState = defaultState({
    failContentWrite: { status: 400, code: 'E2EE_CIPHERTEXT_REQUIRED', message: 'Encrypted workspace requires ciphertext' },
  })
  await withMockBackend(e2eeCreateState, async () => {
    const refused = await executeToolCall('append_to_daily_note', { date: '2026-09-30', text: 'Refused write' }, WS)
    assert.equal(refused.type, 'error')
    const orphan = e2eeCreateState.objects.find((obj) => obj.type === 'daily' && obj.title === '2026-09-30')
    assert.ok(orphan)
    assert.equal(orphan.is_deleted, false)
    assert.equal(refused.retryable, false)
    assert.ok(refused.message.includes(orphan.id))
    assert.equal(e2eeCreateState.writes.some(w => w.method === 'PATCH'), false)
    assert.equal(e2eeCreateState.writes.at(-1)?.body['_expected_record'], null)
  })
})

test('a concurrent daily note edit never triggers a delete or an unconditional retry', async () => {
  const state = defaultState({
    failContentWrite: { status: 409, code: 'write_refused', message: 'Changed' },
  })
  await withMockBackend(state, async () => {
    const result = await executeToolCall('append_to_daily_note', { date: '2026-09-30', text: 'Keep both edits' }, WS)
    assert.equal(result.type, 'error')
    assert.equal(result.retryable, false)
    assert.deepEqual(state.writes.map(w => w.method), ['POST', 'POST'])
    assert.equal(state.objects.at(-1)?.is_deleted, false)
  })
})

test('quick capture tools validate against MCP server outputSchema end-to-end', async () => {
  const state = defaultState()
  const context: AuroraConnectionContext = {
    kind: 'legacy_workspace',
    defaultWorkspaceId: WS,
    workspaces: [{
      workspaceId: WS, alias: WS, name: 'Workspace 1', role: 'owner',
      scopes: ['read:objects', 'read:content', 'read:tasks', 'write:objects', 'write:content', 'write:tasks'],
      grantId: 'grant-1', expiresAt: null,
    }],
  }

  await withMockBackend(state, async () => {
    const server = createAuroraMcpServer(context)
    const client = new Client({ name: 'quick-capture-test', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)

      const preview = await client.callTool({
        name: 'quick_add_task',
        arguments: { text: 'Ship docs !1 #release', dry_run: true },
      })
      assert.equal(preview.isError, false)
      assert.equal((preview.structuredContent as { type?: string })?.type, 'quick_add_preview')

      const created = await client.callTool({
        name: 'quick_add_task',
        arguments: { text: 'Ship docs !1 #release /work' },
      })
      assert.equal(created.isError, false)
      assert.equal((created.structuredContent as { type?: string })?.type, 'task_quick_added')

      const badBatch = await client.callTool({
        name: 'create_tasks',
        arguments: { items: [{ title: 'Ok' }, { title: 'Bad', priority: 'Extreme' }] },
      })
      assert.equal(badBatch.isError, true)
      assert.equal((badBatch.structuredContent as { written?: boolean })?.written, false)

      const goodBatch = await client.callTool({
        name: 'create_tasks',
        arguments: { items: [{ title: 'First batch task', status: 'Todo' }] },
      })
      assert.equal(goodBatch.isError, false)
      assert.equal((goodBatch.structuredContent as { written?: boolean; created_count?: number })?.written, true)
      assert.equal((goodBatch.structuredContent as { created_count?: number })?.created_count, 1)

      const daily = await client.callTool({
        name: 'append_to_daily_note',
        arguments: { date: '2026-09-29', text: 'Captured via MCP' },
      })
      assert.equal(daily.isError, false)
      assert.equal((daily.structuredContent as { type?: string; created?: boolean })?.created, true)
    } finally {
      await client.close().catch(() => undefined)
      await server.close().catch(() => undefined)
    }
  })
})
