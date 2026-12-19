import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
import { ToolInputError } from './errors.js'
import { decodePageCursor, encodePageCursor, paginateSnapshotItems, queryFingerprint, type CursorBoundaryKey, type PaginatedSlice } from './pagination.js'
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

test('paginateSnapshotItems resumes via keyset boundary and emitted IDs without skipping unchanged items when earlier items are edited or deleted', () => {
  type Item = { id: string; rank: number; updatedAt: string }
  const base: Item[] = [
    { id: 'A', rank: 1, updatedAt: '2026-07-01T00:00:01.000Z' },
    { id: 'B', rank: 2, updatedAt: '2026-07-01T00:00:02.000Z' },
    { id: 'C', rank: 3, updatedAt: '2026-07-01T00:00:03.000Z' },
    { id: 'D', rank: 4, updatedAt: '2026-07-01T00:00:04.000Z' },
  ]
  const fp = queryFingerprint('test_snapshot', 'workspace-1', { kind: 'demo' })

  // Mode 1: Keyset boundary resume.
  const keysetOptions = {
    limit: 2,
    fingerprint: fp,
    sort: 'rank',
    getUpdatedAt: (item: Item) => item.updatedAt,
    getId: (item: Item) => item.id,
    getBoundaryKey: (item: Item): CursorBoundaryKey => [item.rank, item.id],
    isValidBoundaryKey: (boundary: CursorBoundaryKey) => (
      boundary.length === 2 && typeof boundary[0] === 'number' && typeof boundary[1] === 'string'
    ),
    compareBoundary: (item: Item, boundary: CursorBoundaryKey) => (
      (item.rank - (boundary[0] as number)) || item.id.localeCompare(boundary[1] as string)
    ),
  }

  const page1 = paginateSnapshotItems(base, { ...keysetOptions, cursor: null })
  assert.deepEqual(page1.items.map((item) => item.id), ['A', 'B'])
  assert.equal(page1.remaining, 2)
  assert.ok(page1.nextCursor)
  const decodedPage1 = decodePageCursor(page1.nextCursor, fp, 'rank')
  assert.ok(decodedPage1)

  const scenarios: Array<{ name: string; mutated: Item[] }> = [
    {
      name: 'editing A beyond snapshot',
      mutated: base.map((item) => (item.id === 'A' ? { ...item, updatedAt: '2026-07-02T00:00:00.000Z' } : item)),
    },
    {
      name: 'editing B (last emitted item on page 1) beyond snapshot',
      mutated: base.map((item) => (item.id === 'B' ? { ...item, updatedAt: '2026-07-02T00:00:00.000Z' } : item)),
    },
    {
      name: 'editing both A and B beyond snapshot',
      mutated: base.map((item) => (item.id === 'A' || item.id === 'B' ? { ...item, updatedAt: '2026-07-02T00:00:00.000Z' } : item)),
    },
    {
      name: 'deleting A',
      mutated: base.filter((item) => item.id !== 'A'),
    },
    {
      name: 'deleting B',
      mutated: base.filter((item) => item.id !== 'B'),
    },
    {
      name: 'deleting both A and B',
      mutated: base.filter((item) => item.id !== 'A' && item.id !== 'B'),
    },
    {
      name: 'inserting a newer item E with higher rank after snapshot',
      mutated: [{ id: 'E', rank: 0, updatedAt: '2026-07-02T00:00:00.000Z' }, ...base],
    },
  ]

  for (const scenario of scenarios) {
    const page2: PaginatedSlice<Item> = paginateSnapshotItems(scenario.mutated, { ...keysetOptions, cursor: decodedPage1 })
    assert.deepEqual(page2.items.map((item) => item.id), ['C', 'D'], `keyset mode: ${scenario.name}`)
    assert.equal(page2.remaining, 0, `keyset mode remaining: ${scenario.name}`)
    assert.equal(page2.nextCursor, null, `keyset mode nextCursor: ${scenario.name}`)
  }

  // Mode 2: Emitted-ID anchor resume (for relevance-ordered lists without a keyset comparator).
  const seenOptions = {
    limit: 2,
    fingerprint: fp,
    sort: 'relevance',
    getUpdatedAt: (item: Item) => item.updatedAt,
    getId: (item: Item) => item.id,
  }
  const seenPage1 = paginateSnapshotItems(base, { ...seenOptions, cursor: null })
  assert.deepEqual(seenPage1.items.map((item) => item.id), ['A', 'B'])
  assert.ok(seenPage1.nextCursor)
  const decodedSeen1 = decodePageCursor(seenPage1.nextCursor, fp, 'relevance')
  assert.ok(decodedSeen1)

  for (const scenario of scenarios) {
    const seenPage2: PaginatedSlice<Item> = paginateSnapshotItems(scenario.mutated, { ...seenOptions, cursor: decodedSeen1 })
    assert.deepEqual(seenPage2.items.map((item) => item.id), ['C', 'D'], `seen mode: ${scenario.name}`)
    assert.equal(seenPage2.remaining, 0, `seen mode remaining: ${scenario.name}`)
    assert.equal(seenPage2.nextCursor, null, `seen mode nextCursor: ${scenario.name}`)
  }

  // Malformed or mismatched boundary keys are rejected cleanly.
  const emptyKeyCursor = encodePageCursor({ q: fp, p: 2, o: 2, s: 'rank', u: page1.snapshotUpdatedAt, k: [] })
  assert.equal(decodePageCursor(emptyKeyCursor, fp, 'rank'), null)

  const wrongShapeCursor = encodePageCursor({ q: fp, p: 2, o: 2, s: 'rank', u: page1.snapshotUpdatedAt, k: ['not-a-number', 'B'] })
  const decodedWrongShape = decodePageCursor(wrongShapeCursor, fp, 'rank')
  assert.ok(decodedWrongShape)
  assert.throws(
    () => paginateSnapshotItems(base, { ...keysetOptions, cursor: decodedWrongShape }),
    (error: unknown) => error instanceof ToolInputError,
  )
})

test('list_tasks, list_comments, and run_saved_view do not skip unchanged items when page-1 items are edited mid-pagination', async () => {
  let tasks = [
    { id: 'task-A', title: 'Task A', priority: 'Urgent', due_date: '2026-08-01', updated_at: '2026-07-01T00:00:01.000Z' },
    { id: 'task-B', title: 'Task B', priority: 'High', due_date: '2026-08-02', updated_at: '2026-07-01T00:00:02.000Z' },
    { id: 'task-C', title: 'Task C', priority: 'Medium', due_date: '2026-08-03', updated_at: '2026-07-01T00:00:03.000Z' },
    { id: 'task-D', title: 'Task D', priority: 'Low', due_date: '2026-08-04', updated_at: '2026-07-01T00:00:04.000Z' },
  ]
  let comments = [
    { id: 'cm-A', created_at: '2026-07-01T10:00:00.000Z', updated_at: '2026-07-01T10:00:00.000Z', body: 'Comment A' },
    { id: 'cm-B', created_at: '2026-07-01T11:00:00.000Z', updated_at: '2026-07-01T11:00:00.000Z', body: 'Comment B' },
    { id: 'cm-C', created_at: '2026-07-01T12:00:00.000Z', updated_at: '2026-07-01T12:00:00.000Z', body: 'Comment C' },
    { id: 'cm-D', created_at: '2026-07-01T13:00:00.000Z', updated_at: '2026-07-01T13:00:00.000Z', body: 'Comment D' },
  ]
  let viewRows = [
    { id: 'row-A', title: 'Row A', score: 40, updated_at: '2026-07-01T00:00:01.000Z' },
    { id: 'row-B', title: 'Row B', score: 30, updated_at: '2026-07-01T00:00:02.000Z' },
    { id: 'row-C', title: 'Row C', score: 20, updated_at: '2026-07-01T00:00:03.000Z' },
    { id: 'row-D', title: 'Row D', score: 10, updated_at: '2026-07-01T00:00:04.000Z' },
  ]

  await withServer((_req, res, url) => {
    if (url.pathname === '/workspaces/workspace-1/members') {
      res.end(JSON.stringify({ members: [] }))
      return
    }
    if (url.pathname === '/api/collections/task_lists/records') {
      res.statusCode = 410
      res.end(JSON.stringify({ error: 'gone' }))
      return
    }
    if (url.pathname === '/api/collections/objects/records/page-comments') {
      res.end(JSON.stringify({
        id: 'page-comments',
        workspace_id: 'workspace-1',
        type: 'page',
        title: 'Comments Page',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T00:00:00.000Z',
        updated_at: '2026-07-01T00:00:00.000Z',
      }))
      return
    }
    if (url.pathname === '/api/collections/comments/records') {
      res.end(JSON.stringify({
        items: comments.map((item) => ({
          id: item.id,
          object_id: 'page-comments',
          workspace_id: 'workspace-1',
          block_id: null,
          parent_id: null,
          user_id: 'user-1',
          body: item.body,
          mention_user_ids: [],
          is_deleted: false,
          resolved_at: null,
          resolved_by: null,
          guest_name: null,
          created_at: item.created_at,
          updated_at: item.updated_at,
        })),
        page: 1,
        perPage: 50,
        totalItems: comments.length,
        totalPages: 1,
      }))
      return
    }
    if (url.pathname === '/api/collections/objects/records') {
      const filter = url.searchParams.get('filter') ?? ''
      if (filter.includes('type = "task_list"') || filter.includes('type = "collection"')) {
        res.end(JSON.stringify({ items: [], page: 1, perPage: 50, totalItems: 0, totalPages: 1 }))
        return
      }
      if (filter.includes('type = "database"')) {
        res.end(JSON.stringify({
          items: [{
            id: 'db-1',
            workspace_id: 'workspace-1',
            type: 'database',
            title: 'Scores DB',
            icon: null,
            parent_id: null,
            is_deleted: false,
            is_template: false,
            created_at: '2026-07-01T00:00:00.000Z',
            updated_at: '2026-07-01T00:00:00.000Z',
          }],
          page: 1,
          perPage: 50,
          totalItems: 1,
          totalPages: 1,
        }))
        return
      }
      if (filter.includes('type = "database-row:db-1"')) {
        res.end(JSON.stringify({
          items: viewRows.map((row) => ({
            id: row.id,
            workspace_id: 'workspace-1',
            type: 'database-row:db-1',
            title: row.title,
            icon: null,
            parent_id: 'db-1',
            is_deleted: false,
            is_template: false,
            created_at: '2026-07-01T00:00:00.000Z',
            updated_at: row.updated_at,
          })),
          page: 1,
          perPage: 50,
          totalItems: viewRows.length,
          totalPages: 1,
        }))
        return
      }
      res.end(JSON.stringify({
        items: tasks.map((task) => ({
          id: task.id,
          workspace_id: 'workspace-1',
          type: 'task',
          title: task.title,
          icon: null,
          parent_id: null,
          is_deleted: false,
          is_template: false,
          created_at: '2026-07-01T00:00:00.000Z',
          updated_at: task.updated_at,
        })),
        page: 1,
        perPage: 50,
        totalItems: tasks.length,
        totalPages: 1,
      }))
      return
    }
    if (url.pathname === '/api/collections/content/records') {
      res.end(JSON.stringify({
        items: [{
          id: 'cnt-db-1',
          object_id: 'db-1',
          workspace_id: 'workspace-1',
          content_json: {
            customSchema: [{ key: 'score', label: 'Score', value_type: 'number', required: false }],
            views: [{
              id: 'view-scores',
              name: 'By score',
              viewType: 'table',
              filters: [],
              filterLogic: 'and',
              sorts: [{ key: 'score', dir: 'desc' }],
              visibleProperties: ['score'],
            }],
          },
        }],
        page: 1,
        perPage: 50,
        totalItems: 1,
        totalPages: 1,
      }))
      return
    }
    if (url.pathname === '/api/collections/object_properties/records') {
      const filter = url.searchParams.get('filter') ?? ''
      const taskProps = tasks
        .filter((task) => filter.includes(`"${task.id}"`))
        .flatMap((task) => [
          { id: `${task.id}-s`, object_id: task.id, key: 'status', value_type: 'text', value_text: 'Todo', value_num: null, value_date: null, value_bool: null, value_ref: null, updated_at: task.updated_at },
          { id: `${task.id}-p`, object_id: task.id, key: 'priority', value_type: 'text', value_text: task.priority, value_num: null, value_date: null, value_bool: null, value_ref: null, updated_at: task.updated_at },
          { id: `${task.id}-d`, object_id: task.id, key: 'due_date', value_type: 'date', value_text: null, value_num: null, value_date: task.due_date, value_bool: null, value_ref: null, updated_at: task.updated_at },
        ])
      const rowProps = viewRows
        .filter((row) => filter.includes(`"${row.id}"`))
        .map((row) => ({
          id: `${row.id}-score`,
          object_id: row.id,
          key: 'score',
          value_type: 'number',
          value_text: null,
          value_num: row.score,
          value_date: null,
          value_bool: null,
          value_ref: null,
          updated_at: row.updated_at,
        }))
      const items = [...taskProps, ...rowProps]
      res.end(JSON.stringify({ items, page: 1, perPage: 50, totalItems: items.length, totalPages: 1 }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    // 1. list_tasks: update A, then update B (last item on page 1) beyond snapshot.
    const tPage1 = await executeToolCall('list_tasks', { limit: 2, sort: 'priority' }, 'workspace-1')
    assert.equal(tPage1.type, 'tasks')
    if (tPage1.type !== 'tasks') return
    assert.deepEqual(tPage1.tasks.map((t) => t.id), ['task-A', 'task-B'])
    assert.ok(tPage1.next_cursor)

    tasks = tasks.map((t) => (t.id === 'task-A' ? { ...t, updated_at: '2026-07-02T00:00:00.000Z' } : t))
    const tPage2AfterA = await executeToolCall('list_tasks', { limit: 2, sort: 'priority', cursor: tPage1.next_cursor }, 'workspace-1')
    assert.equal(tPage2AfterA.type, 'tasks')
    if (tPage2AfterA.type !== 'tasks') return
    assert.deepEqual(tPage2AfterA.tasks.map((t) => t.id), ['task-C', 'task-D'])
    assert.equal(tPage2AfterA.next_cursor, null)

    tasks = tasks.map((t) => (t.id === 'task-B' ? { ...t, updated_at: '2026-07-02T00:00:01.000Z' } : t))
    const tPage2AfterAB = await executeToolCall('list_tasks', { limit: 2, sort: 'priority', cursor: tPage1.next_cursor }, 'workspace-1')
    assert.equal(tPage2AfterAB.type, 'tasks')
    if (tPage2AfterAB.type !== 'tasks') return
    assert.deepEqual(tPage2AfterAB.tasks.map((t) => t.id), ['task-C', 'task-D'])
    assert.equal(tPage2AfterAB.next_cursor, null)

    // 2. list_comments: update A and B beyond snapshot.
    const cPage1 = await executeToolCall('list_comments', { id: 'page-comments', limit: 2 }, 'workspace-1')
    assert.equal(cPage1.type, 'comments')
    if (cPage1.type !== 'comments') return
    assert.deepEqual(cPage1.comments.map((c) => c.id), ['cm-A', 'cm-B'])
    assert.ok(cPage1.next_cursor)

    comments = comments.map((c) => (c.id === 'cm-A' ? { ...c, updated_at: '2026-07-02T00:00:00.000Z' } : c))
    const cPage2AfterA = await executeToolCall('list_comments', { id: 'page-comments', limit: 2, cursor: cPage1.next_cursor }, 'workspace-1')
    assert.equal(cPage2AfterA.type, 'comments')
    if (cPage2AfterA.type !== 'comments') return
    assert.deepEqual(cPage2AfterA.comments.map((c) => c.id), ['cm-C', 'cm-D'])
    assert.equal(cPage2AfterA.next_cursor, null)

    comments = comments.map((c) => (c.id === 'cm-B' ? { ...c, updated_at: '2026-07-02T00:00:01.000Z' } : c))
    const cPage2AfterAB = await executeToolCall('list_comments', { id: 'page-comments', limit: 2, cursor: cPage1.next_cursor }, 'workspace-1')
    assert.equal(cPage2AfterAB.type, 'comments')
    if (cPage2AfterAB.type !== 'comments') return
    assert.deepEqual(cPage2AfterAB.comments.map((c) => c.id), ['cm-C', 'cm-D'])
    assert.equal(cPage2AfterAB.next_cursor, null)

    // 3. run_saved_view: update A and B beyond snapshot.
    const vPage1 = await executeToolCall('run_saved_view', { view_id: 'view-scores', limit: 2 }, 'workspace-1')
    assert.equal(vPage1.type, 'saved_view_rows')
    if (vPage1.type !== 'saved_view_rows') return
    assert.deepEqual(vPage1.rows.map((r) => r.id), ['row-A', 'row-B'])
    assert.ok(vPage1.next_cursor)

    viewRows = viewRows.map((r) => (r.id === 'row-A' ? { ...r, updated_at: '2026-07-02T00:00:00.000Z' } : r))
    const vPage2AfterA = await executeToolCall('run_saved_view', { view_id: 'view-scores', limit: 2, cursor: vPage1.next_cursor }, 'workspace-1')
    assert.equal(vPage2AfterA.type, 'saved_view_rows')
    if (vPage2AfterA.type !== 'saved_view_rows') return
    assert.deepEqual(vPage2AfterA.rows.map((r) => r.id), ['row-C', 'row-D'])
    assert.equal(vPage2AfterA.next_cursor, null)

    viewRows = viewRows.map((r) => (r.id === 'row-B' ? { ...r, updated_at: '2026-07-02T00:00:01.000Z' } : r))
    const vPage2AfterAB = await executeToolCall('run_saved_view', { view_id: 'view-scores', limit: 2, cursor: vPage1.next_cursor }, 'workspace-1')
    assert.equal(vPage2AfterAB.type, 'saved_view_rows')
    if (vPage2AfterAB.type !== 'saved_view_rows') return
    assert.deepEqual(vPage2AfterAB.rows.map((r) => r.id), ['row-C', 'row-D'])
    assert.equal(vPage2AfterAB.next_cursor, null)
  })
})
