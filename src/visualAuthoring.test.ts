import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
import {
  ARTIFACT_THEME_TOKENS,
  MAX_ARTIFACT_FRAMES,
  MAX_ARTIFACT_SAVED_STATE_BYTES,
  PRESENTATION_LAYOUTS,
} from './auroraContract.js'
import { executeToolCall, formatToolResult } from './tools.js'
import {
  applyArtifactPatch,
  applyPresentationOperations,
  buildArtifactContent,
  buildCanvasContent,
  buildPresentationContent,
} from './visualAuthoring.js'

async function withMockApi(
  handler: RequestListener,
  run: (requests: Array<{ method: string; url: string; body: unknown }>) => Promise<void>,
): Promise<void> {
  const previousApiUrl = process.env['AURORA_API_URL']
  const requests: Array<{ method: string; url: string; body: unknown }> = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += String(chunk) })
    req.on('end', () => {
      let body: unknown = undefined
      if (raw) {
        try { body = JSON.parse(raw) } catch { body = raw }
      }
      requests.push({ method: req.method ?? 'GET', url: req.url ?? '', body })
      // Stash parsed body on req so handlers can inspect it synchronously.
      ;(req as unknown as { parsedBody?: unknown }).parsedBody = body
      handler(req, res)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    resetAuroraClientForTests()
    await run(requests)
  } finally {
    if (previousApiUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousApiUrl
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  }
}

test('buildArtifactContent validates tiers, strips unsafe static-design tags, and enforces caps', () => {
  const staticArtifact = buildArtifactContent({
    tier: 'static-design',
    kind: 'infographic',
    theme_mode: 'aurora',
    css: '.card { background: var(--surface); }',
    frames: [
      {
        id: 'overview',
        title: 'Overview',
        html: '<base href="https://evil.test"><meta http-equiv="refresh" content="0;url=https://evil.test"><div class="card">Hello</div><script>alert(1)</script>',
        viewport: { width: 1200, height: 800 },
      },
      {
        id: 'overview',
        title: 'Duplicate ID frame',
        html: '<p>Second frame</p>',
      },
    ],
  })

  assert.equal(staticArtifact.type, 'artifact')
  assert.equal(staticArtifact.version, 1)
  assert.equal(staticArtifact.tier, 'static-design')
  assert.equal(staticArtifact.themeMode, 'aurora')
  assert.equal(staticArtifact.frames.length, 2)
  assert.equal(staticArtifact.frames[0]?.id, 'overview')
  assert.equal(staticArtifact.frames[1]?.id, 'overview-2')
  assert.equal(staticArtifact.frames[0]?.html, '<div class="card">Hello</div>')
  assert.equal(staticArtifact.script, undefined)

  // Verify fixpoint HTML tag stripping catches weird closing tags, nested tag-splicing, and unclosed tags.
  const hardened = buildArtifactContent({
    tier: 'static-design',
    frames: [{
      id: 'hardened',
      html: '<meta charset="utf-8"><scr<script></script>ipt>alert(1)</script\t\n bar><ba<base href="x">se href="https://evil.test"><p>Safe</p><script>unclosed',
    }],
  })
  assert.equal(hardened.frames[0]?.html, '<meta charset="utf-8"><p>Safe</p>')

  assert.throws(
    () => buildArtifactContent({
      tier: 'static-design',
      script: 'console.log("nope")',
      frames: [{ html: '<p>Hi</p>' }],
    }),
    /script is only supported when tier is "running-design"/,
  )

  const interactive = buildArtifactContent({
    tier: 'running-design',
    script: 'window.aurora.saveState({ count: 1 })',
    runtime_libs: ['charts', 'charts'],
    saved_state: { count: 0 },
    frames: [{ id: 'app', title: 'Calculator', html: '<canvas id="c"></canvas>' }],
  })
  assert.equal(interactive.tier, 'running-design')
  assert.equal(interactive.kind, 'tool')
  assert.deepEqual(interactive.runtimeLibs, ['charts'])
  assert.deepEqual(interactive.savedState, { count: 0 })

  assert.throws(
    () => buildArtifactContent({
      tier: 'running-design',
      saved_state: { blob: 'x'.repeat(MAX_ARTIFACT_SAVED_STATE_BYTES + 10) },
      frames: [{ html: '<p>Too big</p>' }],
    }),
    /saved_state exceeds/,
  )

  assert.throws(
    () => buildArtifactContent({
      frames: Array.from({ length: MAX_ARTIFACT_FRAMES + 1 }, (_, i) => ({ html: `<p>${i}</p>` })),
    }),
    /at most/,
  )
})

test('applyArtifactPatch upserts and removes frames, downgrades tier cleanly, and refuses removing last frame', () => {
  const existing = buildArtifactContent({
    tier: 'running-design',
    theme_mode: 'aurora',
    script: 'window.aurora.saveState({ ok: true })',
    frames: [
      { id: 'f1', title: 'First', html: '<p>One</p>' },
      { id: 'f2', title: 'Second', html: '<p>Two</p>' },
    ],
  })

  const patched = applyArtifactPatch(existing as unknown as Record<string, unknown>, {
    tier: 'static-design',
    theme_mode: 'fixed',
    remove_frame_ids: ['f2'],
    upsert_frames: [
      { id: 'f1', html: '<p>Updated</p><script>bad()</script>' },
      { id: 'f3', title: 'Third', html: '<p>Three</p>' },
    ],
  })
  assert.equal(patched.content.tier, 'static-design')
  assert.equal(patched.content.themeMode, 'fixed')
  assert.equal(patched.content.script, undefined)
  assert.deepEqual(patched.content.frames.map((frame) => frame.id), ['f1', 'f3'])
  assert.equal(patched.content.frames[0]?.html, '<p>Updated</p>')
  assert.deepEqual(patched.changedFields, ['tier', 'theme_mode', 'frames'])

  assert.throws(
    () => applyArtifactPatch(existing as unknown as Record<string, unknown>, {
      remove_frame_ids: ['f1', 'f2'],
    }),
    /keep at least one frame/,
  )

  const noOp = applyArtifactPatch(existing as unknown as Record<string, unknown>, {})
  assert.deepEqual(noOp.changedFields, [])
})

test('buildPresentationContent supports all 14 layouts, sanitizes custom-html, and validates image sources', () => {
  const slides = PRESENTATION_LAYOUTS.map((layout, index) => {
    const base: Record<string, unknown> = { id: `s-${index + 1}`, layout, title: `Slide ${layout}` }
    if (layout === 'title-bullets') base['bullets'] = ['First point', 'Second point']
    if (layout === 'two-columns') {
      base['left'] = { heading: 'Before', bullets: ['Manual'] }
      base['right'] = { heading: 'After', bullets: ['Automated'] }
    }
    if (layout === 'image' || layout === 'split-image') {
      base['image'] = { src: 'aurora-asset://att-123', alt: 'Chart', caption: 'Q3' }
    }
    if (layout === 'chart') base['chart'] = { kind: 'bar', data: [{ label: 'Q1', value: 12 }] }
    if (layout === 'table') base['table'] = { headers: ['Metric', 'Value'], rows: [['NPS', '72']] }
    if (layout === 'diagram') base['diagram'] = { kind: 'mermaid', source: 'graph TD; A-->B;' }
    if (layout === 'kpi-grid') base['kpis'] = [{ label: 'ARR', value: '$1.2M', delta: '+18%' }]
    if (layout === 'timeline') base['timeline'] = [{ date: '2026-Q3', title: 'Launch' }]
    if (layout === 'custom-html') {
      base['customHtml'] = {
        html: '<section>Hero</section><script>alert(1)</script><meta http-equiv="refresh" content="0">',
        css: 'section { color: var(--text-1); }',
      }
    }
    return base
  })

  const deck = buildPresentationContent({ theme: 'midnight', slides })
  assert.equal(deck.type, 'presentation')
  assert.equal(deck.theme, 'midnight')
  assert.equal(deck.slides.length, 14)
  assert.equal(deck.slides.find((s) => s.layout === 'custom-html')?.customHtml?.html, '<section>Hero</section>')

  assert.throws(
    () => buildPresentationContent({
      slides: [{ layout: 'image', image: { src: 'javascript:alert(1)' } }],
    }),
    /aurora-asset:\/\//,
  )
})

test('applyPresentationOperations executes multi-op updates and fails atomically on invalid ops', () => {
  const existing = buildPresentationContent({
    theme: 'aurora',
    slides: [
      { id: 's1', layout: 'title', title: 'Intro' },
      { id: 's2', layout: 'title-body', title: 'Body', body: 'Old body' },
    ],
  })

  const updated = applyPresentationOperations(existing as unknown as Record<string, unknown>, [
    { op: 'set_theme', theme: 'paper' },
    { op: 'update_slide', slide_id: 's2', slide: { body: 'New body' } },
    { op: 'add_slide', position: 1, slide: { id: 's-kpi', layout: 'kpi-grid', kpis: [{ label: 'Users', value: '50k' }] } },
    { op: 'move_slide', slide_id: 's-kpi', position: 2 },
    { op: 'remove_slide', slide_id: 's1' },
  ])
  assert.equal(updated.content.theme, 'paper')
  assert.deepEqual(updated.content.slides.map((s) => s.id), ['s2', 's-kpi'])
  assert.equal(updated.content.slides[0]?.body, 'New body')
  assert.deepEqual(updated.applied, ['set_theme', 'update_slide', 'add_slide', 'move_slide', 'remove_slide'])

  assert.throws(
    () => applyPresentationOperations(existing as unknown as Record<string, unknown>, [
      { op: 'set_theme', theme: 'sunset' },
      { op: 'remove_slide', slide_id: 'missing-slide' },
    ]),
    /Slide "missing-slide" not found/,
  )
  // Original input must remain untouched when a later op fails.
  assert.equal(existing.theme, 'aurora')
  assert.equal(existing.slides.length, 2)
})

test('buildCanvasContent auto-lays out cards, validates edge endpoints, and auto-fits frames around cardIds', () => {
  const canvas = buildCanvasContent({
    cards: [
      { id: 'c1', type: 'text', text: 'Problem' },
      { id: 'c2', type: 'object', object_id: 'obj-1', object_title: 'Spec' },
      { id: 'c3', type: 'image', src: 'aurora-asset://img-1', x: 900, y: 120, w: 320, h: 200 },
    ],
    edges: [{ from_card: 'c1', to_card: 'c2', label: 'informs' }],
    frames: [{ id: 'grp-1', title: 'Discovery', card_ids: ['c1', 'c2'] }],
  })

  assert.equal(canvas.cards.length, 3)
  assert.equal(canvas.cards[0]?.x, 0)
  assert.equal(canvas.cards[1]?.x, 360)
  assert.equal(canvas.cards[2]?.x, 900)
  assert.equal(canvas.edges[0]?.fromCard, 'c1')
  assert.equal(canvas.edges[0]?.toCard, 'c2')
  // Frame auto-fit wraps c1 (0..300, 0..180) and c2 (360..660, 0..180) with padding.
  assert.equal(canvas.frames[0]?.x, -28)
  assert.equal(canvas.frames[0]?.y, -48)
  assert.equal(canvas.frames[0]?.w, 660 + 56)
  assert.equal(canvas.frames[0]?.h, 180 + 48 + 28)

  assert.throws(
    () => buildCanvasContent({
      cards: [{ id: 'c1', type: 'text', text: 'Only one' }],
      edges: [{ fromCard: 'c1', toCard: 'missing' }],
    }),
    /does not match any card/,
  )
})

test('get_artifact_capabilities returns server capabilities and falls back for older servers', async () => {
  let includeArtifacts = true
  await withMockApi((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (req.method === 'GET' && url.pathname === '/api/mcp/workspaces/workspace-1/import-capabilities') {
      res.end(JSON.stringify({
        workspaceId: 'workspace-1',
        role: 'editor',
        scopes: ['read:objects', 'write:objects', 'write:content'],
        e2ee: { enabled: false, importBlocked: false, reason: null },
        upload: { maxBytes: 67108864, mimePolicy: null, limitBytes: 1000, usedBytes: 0, remainingBytes: 1000 },
        storage: { available: true, backend: 'server-local' },
        ...(includeArtifacts ? {
          artifacts: {
            supported: true,
            e2eeBlocked: false,
            tiers: ['static-design', 'running-design'],
            themeModes: ['aurora', 'fixed'],
            runtimeLibs: ['charts'],
            maxFrames: 20,
            themeTokens: [...ARTIFACT_THEME_TOKENS],
            presentationLayouts: [...PRESENTATION_LAYOUTS],
            presentationThemes: ['aurora', 'midnight', 'paper', 'sunset'],
            assetUriScheme: 'aurora-asset://',
          },
        } : {}),
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ code: 'not_found' }))
  }, async () => {
    const rich = await executeToolCall('get_artifact_capabilities', {}, 'workspace-1')
    assert.equal(rich.type, 'artifact_capabilities')
    assert.equal(rich.e2eeBlocked, false)
    assert.equal(rich.themeTokens.length, 24)
    assert.equal(rich.presentationLayouts.length, 14)
    assert.match(formatToolResult(rich), /Artifact capabilities for workspace workspace-1:/)

    includeArtifacts = false
    const fallback = await executeToolCall('get_artifact_capabilities', {}, 'workspace-1')
    assert.equal(fallback.type, 'artifact_capabilities')
    assert.equal(fallback.supported, true)
    assert.equal(fallback.assetUriScheme, 'aurora-asset://')
  })
})

test('create_artifact cleans up orphan object when setContent fails with E2EE write refusal', async () => {
  let deletedId: string | null = null
  await withMockApi((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (req.method === 'POST' && url.pathname === '/api/collections/objects/records') {
      res.end(JSON.stringify({
        id: 'art-orphan',
        workspace_id: 'workspace-1',
        type: 'artifact',
        title: 'Blocked artifact',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00Z',
        updated_at: '2026-07-01T10:00:00Z',
      }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/collections/content/records') {
      res.end(JSON.stringify({ items: [], totalPages: 1 }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/collections/content/records') {
      res.statusCode = 422
      res.end(JSON.stringify({ code: 'E2EE_CIPHERTEXT_REQUIRED', error: 'Encrypted workspace writes require client-encrypted protected fields.' }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/collections/objects/records/art-orphan') {
      res.end(JSON.stringify({
        id: 'art-orphan',
        workspace_id: 'workspace-1',
        type: 'artifact',
        title: 'Blocked artifact',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00Z',
        updated_at: '2026-07-01T10:00:00Z',
      }))
      return
    }
    if (req.method === 'PATCH' && url.pathname === '/api/collections/objects/records/art-orphan') {
      const body = (req as unknown as { parsedBody?: Record<string, unknown> }).parsedBody
      if (body?.['is_deleted'] === true) deletedId = 'art-orphan'
      res.end(JSON.stringify({ id: 'art-orphan', is_deleted: true }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ code: 'not_found' }))
  }, async () => {
    const result = await executeToolCall('create_artifact', {
      title: 'Blocked artifact',
      frames: [{ html: '<div>Test</div>' }],
    }, 'workspace-1')
    assert.equal(result.type, 'error')
    assert.equal(result.code, 'invalid_input')
    assert.equal(deletedId, 'art-orphan')
  })
})

test('update_artifact and update_presentation block E2EE writes atomically and enforce expected_updated_at', async () => {
  let titlePatches = 0
  let objectType: 'artifact' | 'presentation' = 'artifact'
  let isEncrypted = true
  const currentUpdatedAt = '2026-07-01T12:00:00.000Z'

  await withMockApi((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (req.method === 'GET' && url.pathname === '/api/collections/objects/records/obj-1') {
      res.end(JSON.stringify({
        id: 'obj-1',
        workspace_id: 'workspace-1',
        type: objectType,
        title: 'Original',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00.000Z',
        updated_at: currentUpdatedAt,
      }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/collections/object_properties/records') {
      res.end(JSON.stringify({ items: [], totalPages: 1 }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/collections/content/records') {
      res.end(JSON.stringify({
        items: [{
          id: 'cnt-1',
          object_id: 'obj-1',
          updated_at: currentUpdatedAt,
          content_json: isEncrypted
            ? { __e2ee__: '__e2ee__{"v":2,"iv":"AAAAAAAAAAAAAAAA","ct":"BBBBBBBBBBBBBBBBBBBBBBBB"}' }
            : objectType === 'artifact'
              ? { type: 'artifact', version: 1, tier: 'static-design', kind: 'infographic', themeMode: 'aurora', css: '', frames: [{ id: 'f1', title: 'One', html: '<p>Hi</p>' }] }
              : { type: 'presentation', theme: 'aurora', slides: [{ id: 's1', layout: 'title', title: 'Deck' }], autoplay: { enabled: false, secondsPerSlide: 8, loop: false } },
        }],
        totalPages: 1,
      }))
      return
    }
    if (req.method === 'PATCH' && url.pathname === '/api/collections/objects/records/obj-1') {
      titlePatches += 1
      res.end(JSON.stringify({ id: 'obj-1', title: 'Renamed' }))
      return
    }
    if (req.method === 'PATCH' && url.pathname === '/api/collections/content/records/cnt-1') {
      res.end(JSON.stringify({ id: 'cnt-1' }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ code: 'not_found' }))
  }, async () => {
    // 1. E2EE pre-check refuses mixed title+content write without patching title.
    const e2eeArtifact = await executeToolCall('update_artifact', {
      id: 'obj-1',
      title: 'Should not write',
      css: 'body {}',
    }, 'workspace-1')
    assert.equal(e2eeArtifact.type, 'error')
    assert.equal(e2eeArtifact.code, 'invalid_input')
    assert.match(e2eeArtifact.message, /end-to-end encrypted/)
    assert.equal(titlePatches, 0)

    objectType = 'presentation'
    const e2eeDeck = await executeToolCall('update_presentation', {
      id: 'obj-1',
      title: 'Should not write',
      operations: [{ op: 'set_theme', theme: 'midnight' }],
    }, 'workspace-1')
    assert.equal(e2eeDeck.type, 'error')
    assert.equal(e2eeDeck.code, 'invalid_input')
    assert.equal(titlePatches, 0)

    // 2. Stale expected_updated_at triggers conflict before writing anything.
    isEncrypted = false
    objectType = 'artifact'
    const stale = await executeToolCall('update_artifact', {
      id: 'obj-1',
      title: 'Updated title',
      css: '.box { color: var(--text-1); }',
      expected_updated_at: '2026-07-01T11:00:00.000Z',
    }, 'workspace-1')
    assert.equal(stale.type, 'error')
    assert.equal(stale.code, 'conflict')
    assert.equal(titlePatches, 0)

    // 3. Matching expected_updated_at succeeds and formats cleanly.
    const ok = await executeToolCall('update_artifact', {
      id: 'obj-1',
      title: 'Updated title',
      css: '.box { color: var(--text-1); }',
      expected_updated_at: currentUpdatedAt,
    }, 'workspace-1')
    assert.equal(ok.type, 'artifact_updated')
    assert.deepEqual(ok.changed_fields, ['title', 'css'])
    assert.equal(titlePatches, 1)
    assert.match(formatToolResult(ok), /Artifact updated: "Updated title" \(obj-1\)/)
  })
})

test('create_presentation, create_canvas, and get_object readable summaries work end-to-end', async () => {
  const storedContent = new Map<string, Record<string, unknown>>()
  const storedObjects = new Map<string, { id: string; type: string; title: string }>()
  let nextId = 1

  await withMockApi((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (req.method === 'POST' && url.pathname === '/api/collections/objects/records') {
      const body = (req as unknown as { parsedBody?: Record<string, unknown> }).parsedBody ?? {}
      const id = `${String(body['type'] ?? 'obj')}-${nextId++}`
      const record = { id, type: String(body['type'] ?? 'page'), title: String(body['title'] ?? '') }
      storedObjects.set(id, record)
      res.end(JSON.stringify({
        ...record,
        workspace_id: 'workspace-1',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00.000Z',
        updated_at: '2026-07-01T10:00:00.000Z',
      }))
      return
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/collections/objects/records/')) {
      const id = url.pathname.split('/').pop() ?? ''
      const record = storedObjects.get(id)
      if (!record) {
        res.statusCode = 404
        res.end(JSON.stringify({ code: 'not_found' }))
        return
      }
      res.end(JSON.stringify({
        ...record,
        workspace_id: 'workspace-1',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-07-01T10:00:00.000Z',
        updated_at: '2026-07-01T10:00:00.000Z',
      }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/collections/object_properties/records') {
      res.end(JSON.stringify({ items: [], totalPages: 1 }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/collections/content/records') {
      const filter = url.searchParams.get('filter') ?? ''
      const match = /object_id = "([^"]+)"/.exec(filter)
      const content = match?.[1] ? storedContent.get(match[1]) : undefined
      res.end(JSON.stringify({
        items: content ? [{ id: `cnt-${match![1]}`, object_id: match![1], content_json: content }] : [],
        totalPages: 1,
      }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/collections/content/records') {
      const body = (req as unknown as { parsedBody?: Record<string, unknown> }).parsedBody ?? {}
      const objectId = String(body['object_id'] ?? '')
      storedContent.set(objectId, (body['content_json'] ?? {}) as Record<string, unknown>)
      res.end(JSON.stringify({ id: `cnt-${objectId}`, object_id: objectId }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ code: 'not_found' }))
  }, async () => {
    const artifactRes = await executeToolCall('create_artifact', {
      title: 'Q3 Scorecard',
      tier: 'static-design',
      frames: [{ id: 'main', title: 'Metrics', html: '<h1>99.9% uptime</h1>' }],
    }, 'workspace-1')
    assert.equal(artifactRes.type, 'artifact_created')
    assert.match(formatToolResult(artifactRes), /Artifact created: "Q3 Scorecard"/)

    const readArtifact = await executeToolCall('get_object', { id: artifactRes.id }, 'workspace-1')
    assert.equal(readArtifact.type, 'object')
    assert.match(readArtifact.content ?? '', /Artifact \(tier: static-design, kind: infographic, themeMode: aurora\)/)
    assert.match(readArtifact.content ?? '', /Frames \(1\): main \(Metrics\)/)

    const deckRes = await executeToolCall('create_presentation', {
      title: 'Board Update',
      theme: 'aurora',
      slides: [
        { id: 's1', layout: 'title', title: 'Q3 Review', subtitle: 'Strong growth' },
        { id: 's2', layout: 'kpi-grid', title: 'Key Metrics', kpis: [{ label: 'ARR', value: '$2.4M', delta: '+22%' }] },
      ],
    }, 'workspace-1')
    assert.equal(deckRes.type, 'presentation_created')
    assert.deepEqual(deckRes.slide_ids, ['s1', 's2'])
    assert.match(formatToolResult(deckRes), /Presentation created: "Board Update"/)

    const readDeck = await executeToolCall('get_object', { id: deckRes.id }, 'workspace-1')
    assert.equal(readDeck.type, 'object')
    assert.match(readDeck.content ?? '', /Presentation \(theme: aurora, slides: 2\)/)
    assert.match(readDeck.content ?? '', /Slide 2 \[s2\] \(kpi-grid\): Key Metrics/)

    const canvasRes = await executeToolCall('create_canvas', {
      title: 'System Map',
      cards: [
        { id: 'api', type: 'text', text: 'API' },
        { id: 'db', type: 'text', text: 'Database' },
      ],
      edges: [{ from_card: 'api', to_card: 'db', label: 'queries' }],
      frames: [{ id: 'backend', title: 'Backend', card_ids: ['api', 'db'] }],
    }, 'workspace-1')
    assert.equal(canvasRes.type, 'canvas_created')
    assert.deepEqual(canvasRes.card_ids, ['api', 'db'])
    assert.deepEqual(canvasRes.edge_ids, ['edge-1'])
    assert.deepEqual(canvasRes.frame_ids, ['backend'])
    assert.match(formatToolResult(canvasRes), /Canvas created: "System Map"/)
  })
})
