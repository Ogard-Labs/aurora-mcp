import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
import { getToolDefinitions } from './toolCatalog.js'
import { executeToolCall, formatToolResult } from './tools.js'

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

test('backlinks, comments, and saved-view tools are strictly read-only with schemas', () => {
  const byName = new Map(getToolDefinitions().map((tool) => [tool.name, tool]))
  for (const name of ['list_backlinks', 'list_comments', 'list_saved_views', 'run_saved_view']) {
    const def = byName.get(name)
    assert.ok(def, `${name} must exist`)
    assert.deepEqual(def.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }, name)
  }
})

test('list_backlinks extracts snippets, paginates >50 items, and flags encrypted sources', async () => {
  const backlinkRels = Array.from({ length: 55 }, (_, i) => ({
    type: 'backlink',
    objectId: `src-${String(i + 1).padStart(3, '0')}`,
    title: `Source ${i + 1}`,
  }))
  const contentFilters: string[] = []

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/objects/target-1') {
      res.end(JSON.stringify({
        workspaceId: 'workspace-1',
        query: null,
        limit: 1,
        items: [{
          sourceId: 'object:target-1',
          workspaceId: 'workspace-1',
          objectId: 'target-1',
          kind: 'object',
          title: 'Architecture RFC',
          objectType: 'page',
          icon: null,
          breadcrumb: [],
          deepLink: '/object/target-1',
          snippet: null,
          plainText: null,
          blockId: null,
          updatedAt: '2026-07-01T12:00:00.000Z',
          score: null,
          matchedFields: ['title'],
          availability: 'available',
          relationships: [
            { type: 'child', objectId: 'child-1', title: 'Child' },
            ...backlinkRels,
          ],
        }],
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      const filter = url.searchParams.get('filter') ?? ''
      contentFilters.push(filter)
      const items = [
        {
          id: 'c-1',
          object_id: 'src-001',
          workspace_id: 'workspace-1',
          content_json: {
            type: 'doc',
            content: [
              // Prefix-similar link target-10 must NOT match target-1.
              { type: 'paragraph', content: [{ type: 'text', text: 'Wrong link ', marks: [{ type: 'link', attrs: { href: '/object/target-10' } }] }] },
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'See ' },
                  { type: 'text', text: 'Architecture RFC', marks: [{ type: 'link', attrs: { href: '/object/target-1' } }] },
                  { type: 'text', text: ' for rollout milestones.' },
                ],
              },
            ],
          },
        },
        {
          id: 'c-2',
          object_id: 'src-002',
          workspace_id: 'workspace-1',
          content_json: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Linked via ' },
                  { type: 'objectLink', attrs: { id: 'target-1', title: 'Architecture RFC' } },
                ],
              },
            ],
          },
        },
        {
          id: 'c-3',
          object_id: 'src-003',
          workspace_id: 'workspace-1',
          content_json: { __e2ee__: 'sealed-backlink-ciphertext' },
        },
      ]
      res.end(JSON.stringify({ items, page: 1, perPage: 50, totalPages: 1, totalItems: items.length }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    const allIds: string[] = []
    let cursor: string | undefined
    let firstPageText = ''
    let pages = 0

    while (true) {
      const res = await executeToolCall('list_backlinks', { id: 'target-1', limit: 25, ...(cursor ? { cursor } : {}) }, 'workspace-1')
      assert.equal(res.type, 'backlinks')
      if (res.type !== 'backlinks') return
      pages += 1
      allIds.push(...res.backlinks.map((item) => item.source_id))
      if (pages === 1) {
        assert.equal(res.total, 55)
        assert.equal(res.backlinks[0]?.snippet, 'See Architecture RFC for rollout milestones.')
        assert.equal(res.backlinks[1]?.snippet, 'Linked via Architecture RFC')
        assert.equal(res.backlinks[2]?.encrypted, true)
        assert.equal(res.backlinks[2]?.snippet, null)
        assert.doesNotMatch(JSON.stringify(res), /sealed-backlink-ciphertext/)
        firstPageText = formatToolResult(res)
        assert.match(firstPageText, /… 30 more \(use cursor /)
      }
      if (!res.next_cursor) break
      cursor = res.next_cursor
    }

    assert.equal(pages, 3)
    assert.equal(allIds.length, 55)
    assert.equal(new Set(allIds).size, 55)
    assert.ok(contentFilters.every((f) => f.includes('workspace_id = "workspace-1"')))
  })
})

test('list_comments resolves authors, thread resolution, block anchors, encrypted bodies, and pagination >50', async () => {
  const commentRows = [
    {
      id: 'cm-001',
      object_id: 'page-1',
      workspace_id: 'workspace-1',
      block_id: 'blk-intro',
      parent_id: null,
      user_id: 'user-ada',
      body: 'Please clarify the launch date.',
      mention_user_ids: [],
      is_deleted: false,
      resolved_at: '2026-07-02T10:00:00.000Z',
      resolved_by: 'user-bob',
      guest_name: null,
      created_at: '2026-07-01T10:00:00.000Z',
      updated_at: '2026-07-02T10:00:00.000Z',
    },
    {
      id: 'cm-002',
      object_id: 'page-1',
      workspace_id: 'workspace-1',
      block_id: null,
      parent_id: 'cm-001',
      user_id: 'user-bob',
      body: 'Updated to July 15.',
      mention_user_ids: [],
      is_deleted: false,
      resolved_at: null,
      resolved_by: null,
      guest_name: null,
      created_at: '2026-07-01T11:00:00.000Z',
      updated_at: '2026-07-01T11:00:00.000Z',
    },
    {
      id: 'cm-003',
      object_id: 'page-1',
      workspace_id: 'workspace-1',
      block_id: 'blk-intro',
      parent_id: null,
      user_id: 'user-ada',
      body: '__e2ee__{"v":1,"ct":"secret-comment"}',
      mention_user_ids: [],
      is_deleted: false,
      resolved_at: null,
      resolved_by: null,
      guest_name: null,
      created_at: '2026-07-01T12:00:00.000Z',
      updated_at: '2026-07-01T12:00:00.000Z',
    },
    {
      id: 'cm-004',
      object_id: 'page-1',
      workspace_id: 'workspace-1',
      block_id: null,
      parent_id: null,
      user_id: '',
      body: 'Looks great from external review!',
      mention_user_ids: [],
      is_deleted: false,
      resolved_at: null,
      resolved_by: null,
      guest_name: 'External Reviewer',
      created_at: '2026-07-01T13:00:00.000Z',
      updated_at: '2026-07-01T13:00:00.000Z',
    },
    ...Array.from({ length: 52 }, (_, i) => ({
      id: `cm-${String(i + 5).padStart(3, '0')}`,
      object_id: 'page-1',
      workspace_id: 'workspace-1',
      block_id: null,
      parent_id: null,
      user_id: 'user-ada',
      body: `Follow-up note ${i + 5}`,
      mention_user_ids: [],
      is_deleted: false,
      resolved_at: null,
      resolved_by: null,
      guest_name: null,
      created_at: new Date(Date.UTC(2026, 6, 1, 14, i, 0)).toISOString(),
      updated_at: new Date(Date.UTC(2026, 6, 1, 14, i, 0)).toISOString(),
    })),
  ]

  const commentFilters: string[] = []

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/collections/objects/records/page-1') {
      res.end(JSON.stringify({
        id: 'page-1',
        workspace_id: 'workspace-1',
        type: 'page',
        title: 'Launch Plan',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T09:00:00.000Z',
        updated_at: '2026-07-01T12:00:00.000Z',
      }))
      return
    }
    if (url.pathname === '/api/collections/comments/records') {
      commentFilters.push(url.searchParams.get('filter') ?? '')
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('perPage') ?? '50')
      const slice = commentRows.slice((page - 1) * perPage, page * perPage)
      res.end(JSON.stringify({
        items: slice,
        page,
        perPage,
        totalItems: commentRows.length,
        totalPages: Math.ceil(commentRows.length / perPage),
      }))
      return
    }
    if (url.pathname === '/workspaces/workspace-1/members') {
      res.end(JSON.stringify({
        members: [
          { userId: 'user-ada', name: 'Ada Lovelace', email: 'ada@example.com', role: 'owner' },
          { userId: 'user-bob', name: 'Bob', email: 'bob@example.com', role: 'editor' },
        ],
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      res.end(JSON.stringify({
        items: [{
          id: 'content-1',
          object_id: 'page-1',
          workspace_id: 'workspace-1',
          content_json: {
            type: 'doc',
            content: [{
              type: 'paragraph',
              attrs: { blockId: 'blk-intro' },
              content: [{ type: 'text', text: 'Target launch window is Q3.' }],
            }],
          },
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
    // 1. Page through all 56 comments across 3 pages of 25.
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    while (true) {
      const res = await executeToolCall('list_comments', { id: 'page-1', limit: 25, ...(cursor ? { cursor } : {}) }, 'workspace-1')
      assert.equal(res.type, 'comments')
      if (res.type !== 'comments') return
      pages += 1
      seen.push(...res.comments.map((c) => c.id))
      if (pages === 1) {
        assert.equal(res.total, 56)
        assert.equal(res.comments[0]?.author.name, 'Ada Lovelace')
        assert.equal(res.comments[0]?.resolved, true)
        assert.deepEqual(res.comments[0]?.resolved_by, { id: 'user-bob', name: 'Bob' })
        assert.equal(res.comments[0]?.anchor_text, 'Target launch window is Q3.')
        // Reply inherits parent thread's resolved status and block anchor.
        assert.equal(res.comments[1]?.resolved, true)
        assert.equal(res.comments[1]?.anchor_text, 'Target launch window is Q3.')
        // Encrypted comment is flagged and never exposes ciphertext.
        assert.equal(res.comments[2]?.encrypted, true)
        assert.equal(res.comments[2]?.body, null)
        assert.doesNotMatch(JSON.stringify(res), /secret-comment/)
        // Guest reviewer preserved.
        assert.equal(res.comments[3]?.author.is_guest, true)
        assert.equal(res.comments[3]?.author.name, 'External Reviewer')
        assert.match(formatToolResult(res), /… 31 more \(use cursor /)
      }
      if (!res.next_cursor) break
      cursor = res.next_cursor
    }
    assert.equal(pages, 3)
    assert.equal(seen.length, 56)
    assert.equal(new Set(seen).size, 56)
    assert.ok(commentFilters.every((f) => f.includes('workspace_id = "workspace-1"')))

    // 2. include_resolved=false excludes both the resolved root and its reply.
    const openOnly = await executeToolCall('list_comments', { id: 'page-1', include_resolved: false, limit: 10 }, 'workspace-1')
    assert.equal(openOnly.type, 'comments')
    if (openOnly.type !== 'comments') return
    assert.equal(openOnly.total, 54)
    assert.equal(openOnly.comments.some((c) => c.id === 'cm-001' || c.id === 'cm-002'), false)
  })
})

test('list_saved_views and run_saved_view evaluate filters, relative dates, sorts, pagination >50, E2EE, and computed suppression', async () => {
  const today = new Date()
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const dbRows = Array.from({ length: 55 }, (_, i) => ({
    id: `row-${String(i + 1).padStart(3, '0')}`,
    workspace_id: 'workspace-1',
    type: 'database-row:db-1',
    title: i === 54 ? '__e2ee__{"ct":"secret-title"}' : `Item ${i + 1}`,
    icon: null,
    parent_id: 'db-1',
    is_deleted: false,
    is_template: false,
    created_at: '2026-07-01T10:00:00.000Z',
    updated_at: new Date(Date.UTC(2026, 6, 1, 10, 0, i)).toISOString(),
  }))

  const dbProps = dbRows.flatMap((row, i) => [
    {
      id: `p-due-${i}`,
      object_id: row.id,
      key: 'due_date',
      value_type: 'date',
      value_text: null,
      value_num: null,
      value_date: i === 53 ? '2020-01-01' : todayIso,
      value_bool: null,
      value_ref: null,
      updated_at: row.updated_at,
    },
    {
      id: `p-score-${i}`,
      object_id: row.id,
      key: 'score',
      value_type: 'number',
      value_text: null,
      value_num: i + 1,
      value_date: null,
      value_bool: null,
      value_ref: null,
      updated_at: row.updated_at,
    },
    {
      id: `p-note-${i}`,
      object_id: row.id,
      key: 'secret_note',
      value_type: 'text',
      value_text: i === 0 ? '__e2ee__{"ct":"secret-prop"}' : 'public',
      value_num: null,
      value_date: null,
      value_bool: null,
      value_ref: null,
      updated_at: row.updated_at,
    },
    {
      id: `p-formula-${i}`,
      object_id: row.id,
      key: 'computed_total',
      value_type: 'formula',
      value_text: '99999',
      value_num: null,
      value_date: null,
      value_bool: null,
      value_ref: null,
      updated_at: row.updated_at,
    },
  ])

  const owners = [
    {
      id: 'db-1',
      workspace_id: 'workspace-1',
      type: 'database',
      title: 'Sprint Board',
      icon: null,
      parent_id: null,
      is_deleted: false,
      is_template: false,
      created_at: '2026-07-01T08:00:00.000Z',
      updated_at: '2026-07-01T09:00:00.000Z',
    },
    {
      id: 'db-enc',
      workspace_id: 'workspace-1',
      type: 'database',
      title: 'Private Vault DB',
      icon: null,
      parent_id: null,
      is_deleted: false,
      is_template: false,
      created_at: '2026-07-01T08:00:00.000Z',
      updated_at: '2026-07-01T09:00:00.000Z',
    },
    {
      id: 'col-1',
      workspace_id: 'workspace-1',
      type: 'collection',
      title: 'Pinned Reading',
      icon: null,
      parent_id: null,
      is_deleted: false,
      is_template: false,
      created_at: '2026-07-01T08:00:00.000Z',
      updated_at: '2026-07-01T09:00:00.000Z',
    },
  ]

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/collections/objects/records') {
      const filter = url.searchParams.get('filter') ?? ''
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('perPage') ?? '50')
      let pool: Array<Record<string, unknown>> = []
      if (filter.includes('type = "database"')) pool = owners.filter((o) => o.type === 'database')
      else if (filter.includes('type = "collection"')) pool = owners.filter((o) => o.type === 'collection')
      else if (filter.includes('type = "database-row:db-1"')) pool = dbRows
      else if (filter.includes('id = "row-001"')) pool = [dbRows[0]!]
      const slice = pool.slice((page - 1) * perPage, page * perPage)
      res.end(JSON.stringify({
        items: slice,
        page,
        perPage,
        totalItems: pool.length,
        totalPages: Math.max(1, Math.ceil(pool.length / perPage)),
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      res.end(JSON.stringify({
        items: [
          {
            id: 'cnt-db-1',
            object_id: 'db-1',
            workspace_id: 'workspace-1',
            content_json: {
              customSchema: [
                { key: 'due_date', label: 'Due', value_type: 'date', required: false },
                { key: 'score', label: 'Score', value_type: 'number', required: false },
                { key: 'secret_note', label: 'Note', value_type: 'text', required: false },
                { key: 'computed_total', label: 'Total', value_type: 'formula', required: false },
              ],
              views: [
                {
                  id: 'view-this-week',
                  name: 'This week',
                  viewType: 'table',
                  filters: [{ key: 'due_date', condition: 'equals', value: '@thisWeek' }],
                  filterLogic: 'and',
                  sorts: [{ key: 'score', dir: 'desc' }],
                  visibleProperties: ['due_date', 'score', 'secret_note', 'computed_total'],
                },
              ],
            },
          },
          {
            id: 'cnt-db-enc',
            object_id: 'db-enc',
            workspace_id: 'workspace-1',
            content_json: { __e2ee__: 'sealed-db-config' },
          },
          {
            id: 'cnt-col-1',
            object_id: 'col-1',
            workspace_id: 'workspace-1',
            content_json: {
              manualIds: ['row-001'],
              query: null,
              displayProps: ['score'],
              viewMode: 'list',
            },
          },
        ],
        page: 1,
        perPage: 50,
        totalPages: 1,
        totalItems: 3,
      }))
      return
    }
    if (url.pathname === '/api/collections/object_properties/records') {
      const filter = url.searchParams.get('filter') ?? ''
      const matched = dbProps.filter((prop) => filter.includes(`"${prop.object_id}"`))
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('perPage') ?? '50')
      const slice = matched.slice((page - 1) * perPage, page * perPage)
      res.end(JSON.stringify({
        items: slice,
        page,
        perPage,
        totalItems: matched.length,
        totalPages: Math.max(1, Math.ceil(matched.length / perPage)),
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    // 1. list_saved_views lists both database and collection views and flags encrypted config.
    const listed = await executeToolCall('list_saved_views', {}, 'workspace-1')
    assert.equal(listed.type, 'saved_views')
    if (listed.type !== 'saved_views') return
    assert.equal(listed.total, 3)
    assert.ok(listed.views.some((v) => v.id === 'view-this-week' && v.source_kind === 'database'))
    assert.ok(listed.views.some((v) => v.id === 'collection:col-1:default' && v.source_kind === 'collection'))
    assert.ok(listed.views.some((v) => v.owner_object_id === 'db-enc' && v.encrypted === true))
    assert.doesNotMatch(JSON.stringify(listed), /sealed-db-config/)

    // 2. run_saved_view evaluates @thisWeek across 54 matching rows (>50), sorted by score desc,
    //    paginates with cursor, hides E2EE values, and suppresses computed shadow values.
    const collectedIds: string[] = []
    let cursor: string | undefined
    let pages = 0
    while (true) {
      const run = await executeToolCall('run_saved_view', { name: 'this week', limit: 20, ...(cursor ? { cursor } : {}) }, 'workspace-1')
      assert.equal(run.type, 'saved_view_rows')
      if (run.type !== 'saved_view_rows') return
      pages += 1
      collectedIds.push(...run.rows.map((r) => r.id))
      assert.doesNotMatch(JSON.stringify(run), /99999|secret-title|secret-prop/)
      if (pages === 1) {
        assert.equal(run.total, 54)
        // Highest score is row-055 (score 55), whose title is encrypted -> title: null + encrypted_fields: ['title'].
        assert.equal(run.rows[0]?.id, 'row-055')
        assert.equal(run.rows[0]?.title, null)
        assert.deepEqual(run.rows[0]?.encrypted_fields, ['title'])
        assert.equal(run.rows[0]?.properties['computed_total'], undefined)
        assert.match(formatToolResult(run), /… 34 more \(use cursor /)
      }
      if (pages === 3) {
        const row1 = run.rows.find((r) => r.id === 'row-001')
        assert.ok(row1)
        assert.deepEqual(row1.encrypted_fields, ['secret_note'])
        assert.equal(row1.properties['secret_note'], undefined)
      }
      if (!run.next_cursor) break
      cursor = run.next_cursor
    }
    assert.equal(pages, 3)
    assert.equal(collectedIds.length, 54)
    assert.equal(collectedIds.includes('row-054'), false) // dated 2020-01-01

    // 3. Running an encrypted saved view returns availability: 'encrypted_locked' safely.
    const locked = await executeToolCall('run_saved_view', { view_id: 'database:db-enc:encrypted' }, 'workspace-1')
    assert.equal(locked.type, 'saved_view_rows')
    if (locked.type !== 'saved_view_rows') return
    assert.equal(locked.availability, 'encrypted_locked')
    assert.deepEqual(locked.rows, [])
    assert.doesNotMatch(JSON.stringify(locked), /sealed-db-config/)

    // 4. Running a manual collection view fetches its manualIds cleanly.
    const colRun = await executeToolCall('run_saved_view', { view_id: 'collection:col-1:default' }, 'workspace-1')
    assert.equal(colRun.type, 'saved_view_rows')
    if (colRun.type !== 'saved_view_rows') return
    assert.deepEqual(colRun.rows.map((r) => r.id), ['row-001'])
  })
})

test('list_backlinks uses server-paginated endpoint across >50 custom/project/relation items, stays stable when target is edited, and hides encrypted snippets', async () => {
  const allItems = [
    {
      sourceId: 'custom-spec-1',
      title: 'API Spec',
      objectType: 'custom:spec',
      updatedAt: '2026-07-01T00:02:00.000Z',
      snippet: 'References Target RFC in section 2.',
      encrypted: false,
      deepLink: '/object/custom-spec-1',
      kind: 'link' as const,
    },
    {
      sourceId: 'proj-1',
      title: 'Q3 Rollout',
      objectType: 'project',
      updatedAt: '2026-07-01T00:01:59.000Z',
      snippet: null,
      encrypted: false,
      deepLink: '/object/proj-1',
      kind: 'relation' as const,
    },
    {
      sourceId: 'enc-source-1',
      title: '__e2ee__{"ct":"secret-source-title"}',
      objectType: 'page',
      updatedAt: '2026-07-01T00:01:58.000Z',
      snippet: 'ciphertext-must-never-leak',
      encrypted: true,
      deepLink: '/object/enc-source-1',
      kind: 'link' as const,
    },
    ...Array.from({ length: 53 }, (_, i) => ({
      sourceId: `src-${String(i + 1).padStart(3, '0')}`,
      title: `Linking Note ${i + 1}`,
      objectType: i % 2 === 0 ? 'page' : 'database-row:db-1',
      updatedAt: new Date(Date.UTC(2026, 6, 1, 0, 1, 55 - i)).toISOString(),
      snippet: `Backlink snippet ${i + 1}`,
      encrypted: false,
      deepLink: `/object/src-${String(i + 1).padStart(3, '0')}`,
      kind: 'link' as const,
    })),
  ]

  let targetUpdatedAt = '2026-07-01T00:01:00.000Z'
  const queriesSeen: Array<{ limit: number; offset: number; updatedBefore: string | null }> = []

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/mcp/workspaces/workspace-1/objects/target-1/backlinks') {
      const limit = Number(url.searchParams.get('limit') ?? '20')
      assert.ok(limit >= 1 && limit <= 50)
      const offset = Number(url.searchParams.get('offset') ?? '0')
      const updatedBefore = url.searchParams.get('updatedBefore')
      queriesSeen.push({ limit, offset, updatedBefore })
      const eligible = updatedBefore
        ? allItems.filter((item) => Date.parse(item.updatedAt) <= Date.parse(updatedBefore))
        : allItems
      const slice = eligible.slice(offset, offset + limit)
      res.end(JSON.stringify({
        target: { id: 'target-1', title: 'Target RFC', objectType: 'page', updatedAt: targetUpdatedAt },
        availability: 'available',
        limit,
        offset,
        total: eligible.length,
        hasMore: offset + slice.length < eligible.length,
        items: slice,
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    const collected: string[] = []
    let cursor: string | undefined
    let pages = 0

    while (true) {
      const res = await executeToolCall(
        'list_backlinks',
        { id: 'target-1', limit: 20, ...(cursor ? { cursor } : {}) },
        'workspace-1',
      )
      assert.equal(res.type, 'backlinks')
      if (res.type !== 'backlinks') return
      pages += 1
      collected.push(...res.backlinks.map((item) => item.source_id))
      if (pages === 1) {
        assert.equal(res.total, 56)
        assert.equal(res.backlinks[0]?.object_type, 'custom:spec')
        assert.equal(res.backlinks[0]?.kind, 'link')
        assert.equal(res.backlinks[1]?.object_type, 'project')
        assert.equal(res.backlinks[1]?.kind, 'relation')
        assert.equal(res.backlinks[2]?.encrypted, true)
        assert.equal(res.backlinks[2]?.title, null)
        assert.equal(res.backlinks[2]?.snippet, null)
        assert.doesNotMatch(JSON.stringify(res), /secret-source-title|ciphertext-must-never-leak/)
        // Edit the target object between page 1 and page 2; MUST NOT wipe page 2.
        targetUpdatedAt = '2026-07-02T12:00:00.000Z'
      }
      if (!res.next_cursor) break
      cursor = res.next_cursor
    }

    assert.equal(pages, 3)
    assert.equal(collected.length, 56)
    assert.equal(new Set(collected).size, 56)
    assert.deepEqual(queriesSeen.map((q) => q.offset), [0, 20, 40])
    assert.equal(queriesSeen[1]?.updatedBefore, '2026-07-01T00:02:00.000Z')
  })
})

test('list_backlinks 404 fallback stays stable when target is edited between pages and surfaces non-403 content errors', async () => {
  const backlinkRels = Array.from({ length: 30 }, (_, i) => ({
    type: 'backlink',
    objectId: `fb-${String(i + 1).padStart(3, '0')}`,
    title: `Fallback ${i + 1}`,
  }))
  let targetUpdatedAt = '2026-07-01T00:00:10.000Z'
  let contentStatus = 200

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/mcp/workspaces/workspace-1/objects/target-fb/backlinks') {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Not found' }))
      return
    }
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/objects/target-fb') {
      res.end(JSON.stringify({
        workspaceId: 'workspace-1',
        query: null,
        limit: 1,
        items: [{
          sourceId: 'object:target-fb',
          workspaceId: 'workspace-1',
          objectId: 'target-fb',
          kind: 'object',
          title: 'Target Fallback',
          objectType: 'page',
          icon: null,
          breadcrumb: [],
          deepLink: '/object/target-fb',
          snippet: null,
          plainText: null,
          blockId: null,
          updatedAt: targetUpdatedAt,
          score: null,
          matchedFields: ['title'],
          availability: 'available',
          relationships: backlinkRels,
        }],
      }))
      return
    }
    if (url.pathname === '/api/collections/objects/records') {
      res.end(JSON.stringify({
        items: backlinkRels.map((rel, i) => ({
          id: rel.objectId,
          workspace_id: 'workspace-1',
          type: 'page',
          title: rel.title,
          icon: null,
          parent_id: null,
          is_deleted: false,
          is_template: false,
          created_at: '2026-07-01T00:00:00.000Z',
          updated_at: new Date(Date.UTC(2026, 6, 1, 0, 0, i + 1)).toISOString(),
        })),
        page: 1,
        perPage: 50,
        totalPages: 1,
        totalItems: backlinkRels.length,
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      res.statusCode = contentStatus
      res.end(JSON.stringify(contentStatus === 200
        ? { items: [], page: 1, perPage: 50, totalPages: 1, totalItems: 0 }
        : { error: 'upstream failure' }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    const page1 = await executeToolCall('list_backlinks', { id: 'target-fb', limit: 15 }, 'workspace-1')
    assert.equal(page1.type, 'backlinks')
    if (page1.type !== 'backlinks') return
    assert.equal(page1.backlinks.length, 15)
    assert.ok(page1.next_cursor)

    // Edit target object between page 1 and page 2: fallback uses per-source updatedAt, so page 2 stays full.
    targetUpdatedAt = '2026-07-02T12:00:00.000Z'
    const page2 = await executeToolCall('list_backlinks', { id: 'target-fb', limit: 15, cursor: page1.next_cursor }, 'workspace-1')
    assert.equal(page2.type, 'backlinks')
    if (page2.type !== 'backlinks') return
    assert.equal(page2.backlinks.length, 15)
    assert.equal(page2.next_cursor, null)

    // Non-403 error from listContentRecords must NOT be swallowed silently.
    contentStatus = 500
    const failed = await executeToolCall('list_backlinks', { id: 'target-fb', limit: 15 }, 'workspace-1')
    assert.equal(failed.type, 'error')
    if (failed.type === 'error') assert.equal(failed.code, 'server_error')
  })
})
