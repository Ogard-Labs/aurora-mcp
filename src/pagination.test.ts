import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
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

function makeObjectRow(index: number, updatedAt?: string, type = 'page') {
  const stamp = updatedAt ?? new Date(Date.UTC(2026, 6, 1, 0, 0, index)).toISOString()
  return {
    id: `obj-${String(index).padStart(3, '0')}`,
    workspace_id: 'workspace-1',
    type,
    title: `Page ${index}`,
    icon: null,
    parent_id: null,
    is_deleted: false,
    is_template: false,
    created_at: stamp,
    updated_at: stamp,
  }
}

function makeKnowledgeItem(index: number, updatedAt?: string, objectType = 'page') {
  const stamp = updatedAt ?? new Date(Date.UTC(2026, 6, 1, 0, 0, index)).toISOString()
  return {
    sourceId: `object:obj-${String(index).padStart(3, '0')}`,
    workspaceId: 'workspace-1',
    objectId: `obj-${String(index).padStart(3, '0')}`,
    kind: 'object',
    title: `Match ${index}`,
    objectType,
    icon: null,
    breadcrumb: [],
    deepLink: `/object/obj-${String(index).padStart(3, '0')}`,
    snippet: `Snippet ${index}`,
    plainText: null,
    blockId: null,
    updatedAt: stamp,
    score: null,
    matchedFields: ['title'],
    availability: 'available',
    relationships: [],
  }
}

test('list_objects and list_recent stably page through more than 50 items including hidden rows', async () => {
  const rows = [
    ...Array.from({ length: 65 }, (_, i) => makeObjectRow(65 - i)),
    makeObjectRow(900, '2026-07-01T00:00:50.000Z', 'task_list'),
    makeObjectRow(901, '2026-07-01T00:00:20.000Z', 'workspace_config'),
  ].sort((a, b) => b.updated_at.localeCompare(a.updated_at))

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/collections/objects/records') {
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('perPage') ?? '50')
      const slice = rows.slice((page - 1) * perPage, page * perPage)
      res.end(JSON.stringify({
        items: slice,
        page,
        perPage,
        totalItems: rows.length,
        totalPages: Math.max(1, Math.ceil(rows.length / perPage)),
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    for (const tool of ['list_objects', 'list_recent'] as const) {
      const collected: string[] = []
      let cursor: string | undefined
      let pages = 0
      while (true) {
        const result = await executeToolCall(tool, { limit: 25, ...(cursor ? { cursor } : {}) }, 'workspace-1')
        assert.equal(result.type, 'objects')
        if (result.type !== 'objects') return
        pages += 1
        collected.push(...result.objects.map((item) => item.id))
        if (pages === 1) {
          assert.ok(result.next_cursor, `${tool} page 1 should have next_cursor`)
          assert.match(formatToolResult(result), /… \d+ more \(use cursor /)
        }
        if (!result.next_cursor) break
        cursor = result.next_cursor
        assert.ok(pages < 10, 'pagination loop must terminate')
      }
      assert.equal(pages, 3)
      assert.equal(collected.length, 65)
      assert.equal(new Set(collected).size, 65)
      assert.equal(collected[0], 'obj-065')
      assert.equal(collected[64], 'obj-001')
    }
  })
})

test('list_objects cursor stays stable across mid-pagination inserts and deletions', async () => {
  let rows = Array.from({ length: 60 }, (_, i) => makeObjectRow(60 - i))

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/collections/objects/records') {
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('perPage') ?? '50')
      const slice = rows.slice((page - 1) * perPage, page * perPage)
      res.end(JSON.stringify({
        items: slice,
        page,
        perPage,
        totalItems: rows.length,
        totalPages: Math.max(1, Math.ceil(rows.length / perPage)),
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    const page1 = await executeToolCall('list_objects', { limit: 25 }, 'workspace-1')
    assert.equal(page1.type, 'objects')
    if (page1.type !== 'objects') return
    assert.equal(page1.objects.length, 25)
    assert.ok(page1.next_cursor)

    // Insert 2 brand-new items strictly newer than page 1's snapshot.
    rows = [
      makeObjectRow(999, '2026-07-02T00:00:02.000Z'),
      makeObjectRow(998, '2026-07-02T00:00:01.000Z'),
      ...rows,
    ]

    const page2 = await executeToolCall('list_objects', { limit: 25, cursor: page1.next_cursor }, 'workspace-1')
    assert.equal(page2.type, 'objects')
    if (page2.type !== 'objects') return
    assert.equal(page2.objects.length, 25)
    assert.equal(page2.objects[0]?.id, 'obj-035')
    assert.equal(page2.objects[24]?.id, 'obj-011')
    assert.ok(page2.next_cursor)

    // Delete an earlier item so obj-010 shifts back across a 50-row boundary.
    rows = rows.filter((row) => row.id !== 'obj-060' && row.id !== 'obj-059' && row.id !== 'obj-058')

    const page3 = await executeToolCall('list_objects', { limit: 25, cursor: page2.next_cursor }, 'workspace-1')
    assert.equal(page3.type, 'objects')
    if (page3.type !== 'objects') return
    assert.equal(page3.objects.length, 10)
    assert.equal(page3.objects[0]?.id, 'obj-010')
    assert.equal(page3.objects[9]?.id, 'obj-001')
    assert.equal(page3.next_cursor, null)
  })
})

test('list_objects pages cleanly when more than 50 items share the same updated_at', async () => {
  const sameTime = '2026-07-01T12:00:00.000Z'
  const rows = Array.from({ length: 60 }, (_, i) => makeObjectRow(i + 1, sameTime))

  await withServer((_req, res, url) => {
    const page = Number(url.searchParams.get('page') ?? '1')
    const perPage = Number(url.searchParams.get('perPage') ?? '50')
    const slice = rows.slice((page - 1) * perPage, page * perPage)
    res.end(JSON.stringify({
      items: slice,
      page,
      perPage,
      totalItems: rows.length,
      totalPages: Math.ceil(rows.length / perPage),
    }))
  }, async () => {
    const seen: string[] = []
    let cursor: string | undefined
    while (true) {
      const res = await executeToolCall('list_objects', { limit: 20, ...(cursor ? { cursor } : {}) }, 'workspace-1')
      assert.equal(res.type, 'objects')
      if (res.type !== 'objects') return
      seen.push(...res.objects.map((o) => o.id))
      if (!res.next_cursor) break
      cursor = res.next_cursor
    }
    assert.equal(seen.length, 60)
    assert.equal(new Set(seen).size, 60)
  })
})

test('search_objects, search, and wiki_search page stably through more than 50 items via strict server pagination and reject mismatched cursors', async () => {
  const baseItems = Array.from({ length: 65 }, (_, i) => makeKnowledgeItem(i + 1))
  let currentItems = [...baseItems]
  let requests = 0
  const searchQueriesSeen: Array<{ pathname: string; limit: number; offset: number; updatedBefore: string | null }> = []

  const filterAndSlice = (url: URL) => {
    const requestedLimit = Number(url.searchParams.get('limit') ?? '20')
    assert.ok(requestedLimit >= 1 && requestedLimit <= 50, `server enforces limit <= 50, got ${requestedLimit}`)
    const offset = Number(url.searchParams.get('offset') ?? '0')
    assert.ok(offset >= 0 && offset <= 10_000, `server enforces offset 0..10000, got ${offset}`)
    const updatedBefore = url.searchParams.get('updatedBefore')
    const typeFilter = url.searchParams.get('type')
    searchQueriesSeen.push({ pathname: url.pathname, limit: requestedLimit, offset, updatedBefore })

    const eligible = currentItems.filter((item) => {
      if (typeFilter && item.objectType !== typeFilter) return false
      if (updatedBefore && Date.parse(item.updatedAt) > Date.parse(updatedBefore)) return false
      return true
    })
    const cappedLimit = Math.min(50, requestedLimit)
    const slice = eligible.slice(offset, offset + cappedLimit)
    return {
      limit: cappedLimit,
      offset,
      total: eligible.length,
      hasMore: offset + slice.length < eligible.length,
      slice,
    }
  }

  await withServer((_req, res, url) => {
    requests += 1
    if (url.pathname === '/api/mcp/workspaces/workspace-1/objects/search') {
      const page = filterAndSlice(url)
      res.end(JSON.stringify({
        workspaceId: 'workspace-1',
        query: url.searchParams.get('q') ?? '',
        limit: page.limit,
        offset: page.offset,
        total: page.total,
        hasMore: page.hasMore,
        items: page.slice.map((item) => ({
          id: item.objectId,
          title: item.title,
          objectType: item.objectType,
          updatedAt: item.updatedAt,
          deepLink: item.deepLink,
        })),
      }))
      return
    }
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/search') {
      const page = filterAndSlice(url)
      res.end(JSON.stringify({
        workspaceId: 'workspace-1',
        query: url.searchParams.get('q') ?? '',
        limit: page.limit,
        offset: page.offset,
        total: page.total,
        hasMore: page.hasMore,
        items: page.slice,
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    for (const tool of ['search_objects', 'search', 'wiki_search'] as const) {
      currentItems = [...baseItems]
      searchQueriesSeen.length = 0
      const ids: string[] = []
      let cursor: string | undefined
      let firstCursor: string | null = null
      let pages = 0

      while (true) {
        const result = await executeToolCall(
          tool,
          { query: 'match', limit: 20, ...(cursor ? { cursor } : {}) },
          'workspace-1',
        )
        pages += 1
        if (tool === 'wiki_search') {
          assert.equal(result.type, 'knowledge_sources')
          if (result.type !== 'knowledge_sources') return
          ids.push(...result.sources.map((s) => s.objectId))
          if (pages === 1) {
            firstCursor = result.next_cursor ?? null
            assert.match(formatToolResult(result), /… 45 more \(use cursor /)
            // Insert a newer item after page 1's snapshot; updatedBefore must exclude it on later pages.
            currentItems = [makeKnowledgeItem(999, new Date(Date.now() + 60_000).toISOString()), ...baseItems]
          }
          if (!result.next_cursor) break
          cursor = result.next_cursor
        } else {
          assert.equal(result.type, 'objects')
          if (result.type !== 'objects') return
          ids.push(...result.objects.map((o) => o.id))
          if (pages === 1) {
            firstCursor = result.next_cursor
            assert.match(formatToolResult(result), /… 45 more \(use cursor /)
            currentItems = [makeKnowledgeItem(999, new Date(Date.now() + 60_000).toISOString()), ...baseItems]
          }
          if (!result.next_cursor) break
          cursor = result.next_cursor
        }
      }

      assert.equal(pages, 4, `${tool} must fetch 4 pages of 20/20/20/5 across 65 items`)
      assert.equal(ids.length, 65)
      assert.equal(new Set(ids).size, 65)
      assert.equal(ids.includes('obj-999'), false)
      assert.deepEqual(searchQueriesSeen.map((q) => q.offset), [0, 20, 40, 60])
      assert.equal(searchQueriesSeen[0]?.updatedBefore, null)
      assert.ok(searchQueriesSeen[1]?.updatedBefore, 'page 2+ must carry snapshot updatedBefore')
      assert.equal(
        searchQueriesSeen[0]?.pathname,
        tool === 'wiki_search'
          ? '/api/knowledge/workspaces/workspace-1/search'
          : '/api/mcp/workspaces/workspace-1/objects/search',
      )

      // Mismatched query or malformed cursor fails before network access.
      const before = requests
      const mismatch = await executeToolCall(tool, { query: 'other', limit: 20, cursor: firstCursor }, 'workspace-1')
      assert.equal(mismatch.type, 'error')
      if (mismatch.type === 'error') assert.equal(mismatch.code, 'invalid_input')
      const bad = await executeToolCall(tool, { query: 'match', limit: 20, cursor: 'not-a-valid-cursor' }, 'workspace-1')
      assert.equal(bad.type, 'error')
      if (bad.type === 'error') assert.equal(bad.code, 'invalid_input')
      assert.equal(requests, before)
    }
  })
})

test('search_objects falls back cleanly on 404 to paginated knowledge search for older servers', async () => {
  const items = Array.from({ length: 55 }, (_, i) => makeKnowledgeItem(i + 1))

  await withServer((_req, res, url) => {
    if (url.pathname === '/api/mcp/workspaces/workspace-1/objects/search') {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Not found' }))
      return
    }
    if (url.pathname === '/api/knowledge/workspaces/workspace-1/search') {
      const limit = Math.min(50, Number(url.searchParams.get('limit') ?? '10'))
      const offset = Number(url.searchParams.get('offset') ?? '0')
      const slice = items.slice(offset, offset + limit)
      res.end(JSON.stringify({
        workspaceId: 'workspace-1',
        query: url.searchParams.get('q') ?? '',
        limit,
        offset,
        total: items.length,
        hasMore: offset + slice.length < items.length,
        items: slice,
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    const collected: string[] = []
    let cursor: string | undefined
    while (true) {
      const result = await executeToolCall('search_objects', { query: 'match', limit: 25, ...(cursor ? { cursor } : {}) }, 'workspace-1')
      assert.equal(result.type, 'objects')
      if (result.type !== 'objects') return
      collected.push(...result.objects.map((o) => o.id))
      if (!result.next_cursor) break
      cursor = result.next_cursor
    }
    assert.equal(collected.length, 55)
    assert.equal(new Set(collected).size, 55)
  })
})

test('get_object keeps default behaviour for small objects and bounds large content with max_chars, offset, section, and fields', async () => {
  const longParagraph = 'A'.repeat(25_000)
  const docWithSections = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Overview' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Short intro paragraph.' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Architecture' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Core architecture details.' }] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Storage' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Nested subsection included.' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Appendix' }] },
      { type: 'paragraph', content: [{ type: 'text', text: longParagraph }] },
    ],
  }
  const smallDoc = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Small note.' }] }],
  }
  const pathsHit: string[] = []

  await withServer((_req, res, url) => {
    pathsHit.push(url.pathname)
    if (url.pathname === '/api/collections/objects/records/obj-large' || url.pathname === '/api/collections/objects/records/obj-small' || url.pathname === '/api/collections/objects/records/obj-enc') {
      const id = url.pathname.split('/').pop()!
      res.end(JSON.stringify({
        id,
        workspace_id: 'workspace-1',
        type: 'page',
        title: `Title ${id}`,
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00.000Z',
        updated_at: '2026-07-01T12:00:00.000Z',
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      const filter = url.searchParams.get('filter') ?? ''
      const contentJson = filter.includes('obj-enc')
        ? { __e2ee__: 'ciphertext-must-never-leak' }
        : filter.includes('obj-small')
          ? smallDoc
          : docWithSections
      res.end(JSON.stringify({
        items: [{ id: 'c-1', object_id: 'obj-1', content_json: contentJson }],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: 1,
      }))
      return
    }
    if (url.pathname === '/api/collections/object_properties/records') {
      res.end(JSON.stringify({
        items: [{
          id: 'p-1',
          object_id: 'obj-large',
          key: 'owner',
          value_type: 'text',
          value_text: 'Ada',
          value_num: null,
          value_date: null,
          value_bool: null,
          value_ref: null,
          updated_at: '2026-07-01T12:00:00.000Z',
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
    // 1. Small object default behaviour: complete text, truncated=false, no truncation footer.
    const small = await executeToolCall('get_object', { id: 'obj-small' }, 'workspace-1')
    assert.equal(small.type, 'object')
    if (small.type !== 'object') return
    assert.equal(small.content, 'Small note.')
    assert.equal(small.truncated, false)
    assert.equal(small.total_chars, 'Small note.'.length)
    assert.doesNotMatch(formatToolResult(small), /truncated/)

    // 2. Large object defaults to 20,000 chars and pages cleanly with offset.
    const large1 = await executeToolCall('get_object', { id: 'obj-large' }, 'workspace-1')
    assert.equal(large1.type, 'object')
    if (large1.type !== 'object') return
    assert.equal(large1.truncated, true)
    assert.equal(large1.content?.length, 20_000)
    assert.ok((large1.total_chars ?? 0) > 25_000)
    assert.equal(large1.next_offset, 20_000)
    assert.match(formatToolResult(large1), /… truncated \(20000 of \d+ chars, use offset 20000\)/)

    const large2 = await executeToolCall('get_object', { id: 'obj-large', offset: 20_000 }, 'workspace-1')
    assert.equal(large2.type, 'object')
    if (large2.type !== 'object') return
    assert.equal(large2.truncated, false)
    assert.equal((large1.content?.length ?? 0) + (large2.content?.length ?? 0), large1.total_chars)

    // 3. Section heading extraction includes nested subheadings and stops at next same-level heading.
    const sec = await executeToolCall('get_object', { id: 'obj-large', section: 'architecture', max_chars: 40 }, 'workspace-1')
    assert.equal(sec.type, 'object')
    if (sec.type !== 'object') return
    assert.equal(sec.section, 'architecture')
    assert.equal(sec.truncated, true)
    assert.match(sec.content ?? '', /## Architecture/)
    assert.doesNotMatch(sec.content ?? '', /Appendix/)

    const fullSec = await executeToolCall('get_object', { id: 'obj-large', section: 'Architecture' }, 'workspace-1')
    assert.equal(fullSec.type, 'object')
    if (fullSec.type !== 'object') return
    assert.equal(fullSec.truncated, false)
    assert.match(fullSec.content ?? '', /### Storage/)
    assert.match(fullSec.content ?? '', /Nested subsection included\./)
    assert.doesNotMatch(fullSec.content ?? '', /Appendix/)

    const missingSec = await executeToolCall('get_object', { id: 'obj-large', section: 'Nonexistent' }, 'workspace-1')
    assert.equal(missingSec.type, 'error')
    if (missingSec.type === 'error') assert.equal(missingSec.code, 'not_found')

    // 4. fields=['metadata'] skips content and properties HTTP requests.
    pathsHit.length = 0
    const metaOnly = await executeToolCall('get_object', { id: 'obj-large', fields: ['metadata'] }, 'workspace-1')
    assert.equal(metaOnly.type, 'object')
    if (metaOnly.type !== 'object') return
    assert.equal(metaOnly.content, undefined)
    assert.equal(metaOnly.properties, undefined)
    assert.deepEqual(pathsHit, ['/api/collections/objects/records/obj-large'])

    // 5. fields=['properties'] skips content fetch.
    pathsHit.length = 0
    const propsOnly = await executeToolCall('get_object', { id: 'obj-large', fields: ['properties'] }, 'workspace-1')
    assert.equal(propsOnly.type, 'object')
    if (propsOnly.type !== 'object') return
    assert.equal(propsOnly.content, undefined)
    assert.deepEqual(propsOnly.properties, { owner: 'Ada' })
    assert.equal(pathsHit.includes('/api/collections/content/records'), false)

    // 6. fields=['content'] skips properties fetch.
    pathsHit.length = 0
    const contentOnly = await executeToolCall('get_object', { id: 'obj-small', fields: ['content'] }, 'workspace-1')
    assert.equal(contentOnly.type, 'object')
    if (contentOnly.type !== 'object') return
    assert.equal(contentOnly.content, 'Small note.')
    assert.equal(contentOnly.properties, undefined)
    assert.equal(pathsHit.includes('/api/collections/object_properties/records'), false)

    // 7. Validation errors before network access.
    pathsHit.length = 0
    const badFields = await executeToolCall('get_object', { id: 'obj-small', fields: ['unknown'] }, 'workspace-1')
    assert.equal(badFields.type, 'error')
    const sectionWithoutContent = await executeToolCall('get_object', { id: 'obj-small', section: 'Overview', fields: ['metadata'] }, 'workspace-1')
    assert.equal(sectionWithoutContent.type, 'error')
    assert.deepEqual(pathsHit, [])

    // 8. E2EE object stays locked and never leaks ciphertext even when section is requested.
    const enc = await executeToolCall('get_object', { id: 'obj-enc', section: 'Overview' }, 'workspace-1')
    assert.equal(enc.type, 'object')
    if (enc.type !== 'object') return
    assert.equal(enc.availability, 'encrypted_locked')
    assert.equal(enc.content, null)
    assert.doesNotMatch(JSON.stringify(enc), /ciphertext-must-never-leak/)
  })
})

test('get_object combines format: markdown with max_chars, offset, section, fields, and non-text docs (image / HR only)', async () => {
  const markdownDoc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Roadmap' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Intro with ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Design' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First ' }, { type: 'text', text: 'item', marks: [{ type: 'italic' }] }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second item with extra words for slicing.' }] }] },
      ] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Outro' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'End.' }] },
    ],
  }
  const imageOnlyDoc = {
    type: 'doc',
    content: [{ type: 'image', attrs: { src: 'aurora-asset://diagram-1', alt: 'System Diagram' } }],
  }
  const hrOnlyDoc = {
    type: 'doc',
    content: [{ type: 'horizontalRule' }],
  }
  const artifactDoc = {
    type: 'artifact',
    tier: 'static-design',
    kind: 'card',
    themeMode: 'aurora',
    frames: [{ id: 'f1', title: 'Main', html: '<h1>Hello</h1>' }],
  }
  const docsById: Record<string, { type: string; doc: Record<string, unknown> }> = {
    'obj-md': { type: 'page', doc: markdownDoc },
    'obj-img': { type: 'page', doc: imageOnlyDoc },
    'obj-hr': { type: 'page', doc: hrOnlyDoc },
    'obj-art': { type: 'artifact', doc: artifactDoc },
  }
  const pathsHit: string[] = []

  await withServer((_req, res, url) => {
    pathsHit.push(url.pathname)
    if (url.pathname.startsWith('/api/collections/objects/records/')) {
      const id = url.pathname.split('/').pop()!
      const entry = docsById[id]
      if (!entry) {
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'not found' }))
        return
      }
      res.end(JSON.stringify({
        id,
        workspace_id: 'workspace-1',
        type: entry.type,
        title: `Title ${id}`,
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00.000Z',
        updated_at: '2026-07-01T12:00:00.000Z',
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      const filter = url.searchParams.get('filter') ?? ''
      const matchedId = Object.keys(docsById).find((id) => filter.includes(`"${id}"`))
      res.end(JSON.stringify({
        items: matchedId ? [{ id: `c-${matchedId}`, object_id: matchedId, content_json: docsById[matchedId]!.doc }] : [],
        page: 1,
        perPage: 1,
        totalPages: 1,
        totalItems: matchedId ? 1 : 0,
      }))
      return
    }
    if (url.pathname === '/api/collections/object_properties/records') {
      res.end(JSON.stringify({ items: [], page: 1, perPage: 50, totalPages: 1, totalItems: 0 }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    // 1. format: markdown + section + max_chars + offset + fields=['content']
    pathsHit.length = 0
    const slice1 = await executeToolCall('get_object', {
      id: 'obj-md',
      format: 'markdown',
      section: 'Design',
      max_chars: 25,
      fields: ['content'],
    }, 'workspace-1')
    assert.equal(slice1.type, 'object')
    if (slice1.type !== 'object') return
    assert.equal(slice1.availability, 'available')
    assert.equal(slice1.section, 'Design')
    assert.equal(slice1.truncated, true)
    assert.equal(slice1.content?.length, 25)
    assert.equal(slice1.next_offset, 25)
    assert.equal(slice1.properties, undefined)
    assert.equal(pathsHit.includes('/api/collections/object_properties/records'), false)

    const slice2 = await executeToolCall('get_object', {
      id: 'obj-md',
      format: 'markdown',
      section: 'Design',
      max_chars: 200,
      offset: 25,
      fields: ['content'],
    }, 'workspace-1')
    assert.equal(slice2.type, 'object')
    if (slice2.type !== 'object') return
    assert.equal(slice2.truncated, false)
    const combinedSection = `${slice1.content ?? ''}${slice2.content ?? ''}`
    assert.match(combinedSection, /^## Design/m)
    assert.match(combinedSection, /\*item\*/)
    assert.doesNotMatch(combinedSection, /Outro/)

    // 2. Image-only doc: available in markdown mode with ![alt](src), empty in text mode.
    const imgMd = await executeToolCall('get_object', { id: 'obj-img', format: 'markdown' }, 'workspace-1')
    assert.equal(imgMd.type, 'object')
    if (imgMd.type !== 'object') return
    assert.equal(imgMd.availability, 'available')
    assert.equal(imgMd.content, '![System Diagram](aurora-asset://diagram-1)')
    assert.equal(imgMd.total_chars, imgMd.content.length)

    const imgText = await executeToolCall('get_object', { id: 'obj-img', format: 'text' }, 'workspace-1')
    assert.equal(imgText.type, 'object')
    if (imgText.type !== 'object') return
    assert.equal(imgText.availability, 'empty')
    assert.equal(imgText.content, null)

    // 3. HR-only doc: available in markdown mode as ---, empty in text mode.
    const hrMd = await executeToolCall('get_object', { id: 'obj-hr', format: 'markdown' }, 'workspace-1')
    assert.equal(hrMd.type, 'object')
    if (hrMd.type !== 'object') return
    assert.equal(hrMd.availability, 'available')
    assert.equal(hrMd.content, '---')

    const hrText = await executeToolCall('get_object', { id: 'obj-hr', format: 'text' }, 'workspace-1')
    assert.equal(hrText.type, 'object')
    if (hrText.type !== 'object') return
    assert.equal(hrText.availability, 'empty')

    // 4. Non-doc (artifact) with format: markdown + section does not invoke tipTapDocToMarkdown on non-doc.
    const artMd = await executeToolCall('get_object', { id: 'obj-art', format: 'markdown' }, 'workspace-1')
    assert.equal(artMd.type, 'object')
    if (artMd.type !== 'object') return
    assert.equal(artMd.availability, 'available')
    assert.match(artMd.content ?? '', /Artifact \(tier: static-design/)
  })
})
