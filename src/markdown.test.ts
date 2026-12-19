import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { resetAuroraClientForTests } from './auroraClient.js'
import { markdownToTipTapDoc, tipTapDocToMarkdown } from './markdown.js'
import { executeToolCall } from './tools.js'

const WS = 'workspace-1'
const OBJECT_UPDATED_AT = '2026-07-01T12:00:00.000Z'

// ── Markdown <-> TipTap unit round-trip & fallbacks ──────────────────────────

test('Markdown -> TipTap -> Markdown -> TipTap round-trip is stable for all supported elements', () => {
  const markdown = [
    '# Heading 1',
    '',
    '## Heading 2 with **bold** and *italic*',
    '',
    'Paragraph with **bold**, *italic*, ~~strike~~, `inline_code`, snake_case_identifier, and [Aurora](https://aurora.ink).',
    '',
    'Link with balanced parens: [Wiki](https://en.wikipedia.org/wiki/Aurora_(astronomy)) and internal [Page](/object/obj-42).',
    '',
    '- Bullet one',
    '- Bullet **two**',
    '',
    '1. First step',
    '2. Second step',
    '',
    '- [ ] Unchecked item',
    '- [x] Checked item',
    '',
    '> First quote line',
    '> Second quote line',
    '',
    '```ts',
    'const value = 42',
    'console.log(value)',
    '```',
    '',
    '| Name | Detail | Link |',
    '| --- | --- | --- |',
    '| Alpha | a \\| b | [Spec](/object/spec-1) |',
    '| Beta | `ok` | **Done** |',
    '',
    '---',
  ].join('\n')

  const first = markdownToTipTapDoc(markdown)
  assert.deepEqual(first.warnings, [])
  const types = first.document.content.map((node) => node.type)
  assert.deepEqual(types, [
    'heading', 'heading', 'paragraph', 'paragraph',
    'bulletList', 'orderedList', 'taskList',
    'blockquote', 'codeBlock', 'table', 'horizontalRule',
  ])

  const serialized = tipTapDocToMarkdown(first.document)
  assert.equal(serialized, markdown)

  const second = markdownToTipTapDoc(serialized)
  assert.deepEqual(second.document, first.document)
  assert.equal(tipTapDocToMarkdown(second.document), serialized)
})

test('adjacent bullet lists and checklists stay separate and code blocks containing triple backticks round-trip', () => {
  const markdown = [
    '- Plain bullet',
    '- [ ] Task item',
    '',
    '````markdown',
    '```js',
    'const x = 1',
    '```',
    '````',
  ].join('\n')

  const parsed = markdownToTipTapDoc(markdown)
  assert.deepEqual(parsed.document.content.map((n) => n.type), ['bulletList', 'taskList', 'codeBlock'])
  const back = tipTapDocToMarkdown(parsed.document)
  assert.deepEqual(markdownToTipTapDoc(back).document, parsed.document)
})

test('intraword underscores and spaced asterisks stay plain text without spurious marks', () => {
  const parsed = markdownToTipTapDoc('Check task_list_id and expected_updated_at with 2 * 3 * 4.')
  assert.deepEqual(parsed.document, {
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: [{ type: 'text', text: 'Check task_list_id and expected_updated_at with 2 * 3 * 4.' }],
    }],
  })

  const boldItalic = markdownToTipTapDoc('***urgent***')
  assert.equal(tipTapDocToMarkdown(boldItalic.document), '***urgent***')
  assert.deepEqual(markdownToTipTapDoc(tipTapDocToMarkdown(boldItalic.document)).document, boldItalic.document)
})

test('unsupported Markdown elements become plain paragraphs or plain text, never an error', () => {
  const unsupported = [
    '<div class="callout">Raw HTML block</div>',
    '',
    '![Architecture diagram](https://example.com/diagram.png)',
    '',
    'Footnote ref[^1] and [[Wiki Page]].',
    '',
    '[^1]: Footnote body text',
    '',
    '[unsafe](javascript:alert(1)) and [data](data:text/html,<b>x</b>)',
    '',
    '$$',
    'E = mc^2',
    '$$',
  ].join('\n')

  const parsed = markdownToTipTapDoc(unsupported)
  assert.ok(parsed.document.content.every((node) => node.type === 'paragraph'))
  const json = JSON.stringify(parsed.document)
  assert.match(json, /Raw HTML block/)
  assert.match(json, /!\[Architecture diagram\]\(https:\/\/example\.com\/diagram\.png\)/)
  assert.match(json, /Footnote body text/)
  assert.match(json, /E = mc\^2/)
  assert.doesNotMatch(json, /"type":"link"/, 'unsafe link schemes must never become link marks')
  assert.match(json, /unsafe/)
  assert.match(json, /data/)

  // Unclosed code fence never throws.
  const unclosed = markdownToTipTapDoc('```py\nprint("hi")')
  assert.equal(unclosed.document.content[0]?.type, 'codeBlock')
  assert.ok(unclosed.warnings.length > 0)
})

test('tipTapDocToMarkdown degrades unknown and Aurora-rich nodes to readable text without throwing', () => {
  const richDoc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Notes' }] },
      { type: 'callout', attrs: { type: 'tip' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Remember offline mode' }] }] },
      { type: 'columns', content: [
        { type: 'column', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col A' }] }] },
        { type: 'column', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col B' }] }] },
      ] },
      { type: 'mathBlock', attrs: { latex: 'a^2 + b^2 = c^2' } },
      { type: 'image', attrs: { src: 'aurora-asset://img-1', alt: 'Diagram' } },
      { type: 'attachment', attrs: { id: 'att-1', href: '/api/attachments/att-1', label: 'manual.pdf' } },
      { type: 'unknownFutureBlock', attrs: { title: 'Future widget' } },
    ],
  }
  const md = tipTapDocToMarkdown(richDoc)
  assert.match(md, /^# Notes/m)
  assert.match(md, /Remember offline mode/)
  assert.match(md, /Col A/)
  assert.match(md, /Col B/)
  assert.match(md, /a\^2 \+ b\^2 = c\^2/)
  assert.match(md, /!\[Diagram\]\(aurora-asset:\/\/img-1\)/)
  assert.match(md, /\[manual\.pdf\]\(\/api\/attachments\/att-1\)/)
  assert.match(md, /Future widget/)
})

// ── Tool-level HTTP tests for set_content, update_object, append_block, get_object ──

type PageState = {
  title: string
  type: string
  contentJson: Record<string, unknown> | string | null
  contentStatus?: number
  updatedAt: string
  writes: Array<{ method: string; path: string; body: Record<string, unknown> }>
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {}
}

async function withPageBackend(state: PageState, run: () => Promise<void>): Promise<void> {
  const previousApiUrl = process.env['AURORA_API_URL']
  const server = createServer((req: IncomingMessage, res: ServerResponse<IncomingMessage>) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET' && url.pathname === '/api/collections/objects/records/obj-1') {
        res.end(JSON.stringify({
          id: 'obj-1', workspace_id: WS, type: state.type, title: state.title,
          icon: null, parent_id: null, is_deleted: false, is_template: false,
          created_at: '2026-07-01T10:00:00.000Z', updated_at: state.updatedAt,
        }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/collections/object_properties/records') {
        res.end(JSON.stringify({ items: [], page: 1, perPage: 50, totalPages: 1, totalItems: 0 }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/collections/content/records') {
        if (state.contentStatus) {
          res.statusCode = state.contentStatus
          res.end(JSON.stringify({ error: 'denied' }))
          return
        }
        const items = state.contentJson === null
          ? []
          : [{ id: 'content-1', object_id: 'obj-1', workspace_id: WS, content_json: state.contentJson, updated_at: state.updatedAt }]
        res.end(JSON.stringify({ items, page: 1, perPage: 50, totalPages: 1, totalItems: items.length }))
        return
      }
      if (req.method === 'PATCH' || req.method === 'POST') {
        const body = await readJson(req)
        state.writes.push({ method: req.method, path: url.pathname, body })
        if (url.pathname === '/api/collections/objects/records/obj-1' && typeof body['title'] === 'string') {
          state.title = body['title']
        }
        if (url.pathname.startsWith('/api/collections/content/records')) {
          state.contentJson = (body['content_json'] as Record<string, unknown> | null) ?? null
        }
        res.end(JSON.stringify({ id: 'content-1' }))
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
    await run()
  } finally {
    if (previousApiUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousApiUrl
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  }
}

test('plain text default on set_content, update_object, append_block, and get_object is unchanged', async () => {
  const state: PageState = { title: 'Plain', type: 'page', contentJson: null, updatedAt: OBJECT_UPDATED_AT, writes: [] }
  await withPageBackend(state, async () => {
    const raw = '# Literal heading\n- Literal bullet'
    const setRes = await executeToolCall('set_content', { id: 'obj-1', text: raw }, WS)
    assert.equal(setRes.type, 'content_set')
    assert.deepEqual(state.contentJson, {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '# Literal heading' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '- Literal bullet' }] },
      ],
    })

    const appendRes = await executeToolCall('append_block', { id: 'obj-1', text: '**Not bold**', format: 'text' }, WS)
    assert.equal(appendRes.type, 'content_appended')
    assert.equal(((state.contentJson as { content: unknown[] }).content).length, 3)

    const getRes = await executeToolCall('get_object', { id: 'obj-1' }, WS)
    assert.equal(getRes.type, 'object')
    if (getRes.type !== 'object') return
    assert.equal(getRes.content, '# Literal heading - Literal bullet **Not bold**')
  })
})

test('set_content, get_object, update_object, and append_block round-trip Markdown and preserve unsupported blocks', async () => {
  const state: PageState = {
    title: 'Spec',
    type: 'page',
    contentJson: {
      type: 'doc',
      content: [
        { type: 'callout', attrs: { type: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Existing callout' }] }] },
      ],
    },
    updatedAt: OBJECT_UPDATED_AT,
    writes: [],
  }

  await withPageBackend(state, async () => {
    // append_block with format: "markdown" keeps the existing callout untouched.
    const appended = await executeToolCall('append_block', {
      id: 'obj-1',
      format: 'markdown',
      text: '## Tasks\n\n- [ ] Ship Markdown\n- [x] Keep plain text',
    }, WS)
    assert.equal(appended.type, 'content_appended')
    const blocksAfterAppend = (state.contentJson as { content: Array<{ type: string }> }).content
    assert.deepEqual(blocksAfterAppend.map((b) => b.type), ['callout', 'heading', 'taskList'])

    // set_content with format: "markdown" + get_object with format: "markdown" -> edit -> update_object with format: "markdown".
    const md = '# Release Notes\n\n- **Fast** capture\n- [Docs](https://aurora.ink)\n\n> Ready for review'
    const setRes = await executeToolCall('set_content', {
      id: 'obj-1',
      text: md,
      format: 'markdown',
      expected_updated_at: OBJECT_UPDATED_AT,
    }, WS)
    assert.equal(setRes.type, 'content_set')

    const readMd = await executeToolCall('get_object', { id: 'obj-1', format: 'markdown' }, WS)
    assert.equal(readMd.type, 'object')
    if (readMd.type !== 'object') return
    assert.equal(readMd.availability, 'available')
    assert.equal(readMd.content, md)

    const updatedMd = `${readMd.content}\n\n1. Verify\n2. Ship`
    const updateRes = await executeToolCall('update_object', {
      id: 'obj-1',
      title: 'Release Notes v1',
      text: updatedMd,
      format: 'markdown',
      expected_updated_at: readMd.updated_at,
    }, WS)
    assert.equal(updateRes.type, 'object_updated')

    const readBack = await executeToolCall('get_object', { id: 'obj-1', format: 'markdown' }, WS)
    assert.equal(readBack.type, 'object')
    if (readBack.type !== 'object') return
    assert.equal(readBack.object.title, 'Release Notes v1')
    assert.equal(readBack.content, updatedMd)
  })
})

test('markdown dry_run previews without writing and flags only formatting dropped by the Markdown rewrite', async () => {
  const state: PageState = {
    title: 'Guide',
    type: 'page',
    contentJson: {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Guide', marks: [{ type: 'bold' }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'File:' }, { type: 'attachment', attrs: { id: 'att-1' } }] },
      ],
    },
    updatedAt: OBJECT_UPDATED_AT,
    writes: [],
  }

  await withPageBackend(state, async () => {
    const dryRun = await executeToolCall('set_content', {
      id: 'obj-1',
      text: '## **Guide**\n\nUpdated body',
      format: 'markdown',
      dry_run: true,
    }, WS)
    assert.equal(dryRun.type, 'dry_run')
    if (dryRun.type !== 'dry_run') return
    assert.deepEqual(dryRun.content?.replaced_formatting, ['attachment'])
    assert.equal(state.writes.length, 0)
  })
})

test('invalid format values fail before network access and E2EE / non-doc boundaries are enforced', async () => {
  const state: PageState = {
    title: 'Locked',
    type: 'page',
    contentJson: 'v2:encrypted-body',
    updatedAt: OBJECT_UPDATED_AT,
    writes: [],
  }

  await withPageBackend(state, async () => {
    for (const [tool, args] of [
      ['get_object', { id: 'obj-1', format: 'html' }],
      ['set_content', { id: 'obj-1', text: 'hi', format: 'html' }],
      ['update_object', { id: 'obj-1', text: 'hi', format: null }],
      ['append_block', { id: 'obj-1', text: 'hi', format: 123 }],
    ] as const) {
      const res = await executeToolCall(tool, args as Record<string, unknown>, WS)
      assert.equal(res.type, 'error', tool)
      if (res.type === 'error') assert.equal(res.code, 'invalid_input')
    }
    assert.equal(state.writes.length, 0)

    // E2EE get_object with format: "markdown" stays encrypted_locked.
    const lockedRead = await executeToolCall('get_object', { id: 'obj-1', format: 'markdown' }, WS)
    assert.equal(lockedRead.type, 'object')
    if (lockedRead.type === 'object') {
      assert.equal(lockedRead.availability, 'encrypted_locked')
      assert.equal(lockedRead.content, null)
    }

    // E2EE append_block with format: "markdown" refuses without writing.
    const lockedAppend = await executeToolCall('append_block', { id: 'obj-1', text: '# Fail', format: 'markdown' }, WS)
    assert.equal(lockedAppend.type, 'error')
    assert.match(lockedAppend.message, /end-to-end encrypted/i)
    assert.equal(state.writes.length, 0)
  })

  // Non-doc structured content (artifact, presentation, canvas) cannot be clobbered by append_block in EITHER text or markdown mode.
  const artifactState: PageState = {
    title: 'Deck',
    type: 'artifact',
    contentJson: { type: 'artifact', tier: 'static-design', kind: 'card', themeMode: 'aurora', frames: [{ id: 'f1', title: 'F1', html: '<p>Hi</p>' }] },
    updatedAt: OBJECT_UPDATED_AT,
    writes: [],
  }
  await withPageBackend(artifactState, async () => {
    const appendArtifactMd = await executeToolCall('append_block', { id: 'obj-1', text: '# Nope', format: 'markdown' }, WS)
    assert.equal(appendArtifactMd.type, 'error')
    assert.equal(appendArtifactMd.code, 'invalid_input')

    const appendArtifactText = await executeToolCall('append_block', { id: 'obj-1', text: 'Plain nope' }, WS)
    assert.equal(appendArtifactText.type, 'error')
    assert.equal(appendArtifactText.code, 'invalid_input')
    assert.equal(artifactState.writes.length, 0)

    // Reading an artifact with format: "markdown" still returns its safe summary.
    const readArtifact = await executeToolCall('get_object', { id: 'obj-1', format: 'markdown' }, WS)
    assert.equal(readArtifact.type, 'object')
    if (readArtifact.type === 'object') {
      assert.equal(readArtifact.availability, 'available')
      assert.match(readArtifact.content ?? '', /Artifact \(tier: static-design/)
    }
  })

  // append_block in default text mode carries optimistic _expected_record revision guard.
  const docState: PageState = {
    title: 'Guarded',
    type: 'page',
    contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Existing' }] }] },
    updatedAt: OBJECT_UPDATED_AT,
    writes: [],
  }
  await withPageBackend(docState, async () => {
    const appended = await executeToolCall('append_block', { id: 'obj-1', text: 'Added line' }, WS)
    assert.equal(appended.type, 'content_appended')
    assert.equal(docState.writes.length, 1)
    assert.deepEqual(docState.writes[0]?.body['_expected_record'], { updated_at: OBJECT_UPDATED_AT })
  })

  // Deeply nested stored TipTap doc is read without recursive stack overflow (1,200 levels over JSON HTTP).
  let nested: Record<string, unknown> = { type: 'text', text: 'deep leaf' }
  for (let i = 0; i < 1200; i += 1) {
    nested = { type: 'blockquote', content: [nested] }
  }
  const deepState: PageState = {
    title: 'Deep',
    type: 'page',
    contentJson: { type: 'doc', content: [nested] },
    updatedAt: OBJECT_UPDATED_AT,
    writes: [],
  }
  await withPageBackend(deepState, async () => {
    const readDeep = await executeToolCall('get_object', { id: 'obj-1', format: 'text' }, WS)
    assert.equal(readDeep.type, 'object')
    if (readDeep.type === 'object') {
      assert.equal(readDeep.availability, 'available')
      assert.equal(readDeep.content, 'deep leaf')
    }
  })

  // Table cells containing backslashes and pipes escape and round-trip losslessly.
  const tableDoc = {
    type: 'doc',
    content: [
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pattern' }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C:\\path\\|pipe' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a | b \\ c' }] }] },
            ],
          },
        ],
      },
    ],
  }
  const mdTable = tipTapDocToMarkdown(tableDoc)
  assert.match(mdTable, /C:\\\\path\\\\\\\|pipe/)
  assert.equal(tipTapDocToMarkdown(markdownToTipTapDoc(mdTable).document), mdTable)
})

test('tipTapDocToMarkdown escapes literal Markdown syntax and block prefixes for lossless round-trip', () => {
  const literalParagraphs = [
    '# literal heading and **literal asterisks**',
    '## second heading with *stars* and _underscores_ and __double__',
    'Literal ~~tildes~~, `backticks`, [not](https://aurora.ink), and ![not](https://example.com/a.png)',
    'Windows path C:\\path\\to\\file and \\backslash and snake_case_stays_clean',
    '> not a quote',
    '- not a bullet',
    '+ not a plus bullet',
    '* not a star bullet',
    '- [ ] not a checklist item',
    '1. not an ordered list',
    '2) not a paren list',
    '---',
    '***',
    '___',
    '```not code',
    '~~~not code',
    '| --- | --- |',
    '--- | ---',
  ]

  const literalDoc = {
    type: 'doc',
    content: literalParagraphs.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  }

  const md = tipTapDocToMarkdown(literalDoc)
  assert.match(md, /^\\# literal heading and \\\*\\\*literal asterisks\\\*\\\*/m)
  assert.match(md, /snake_case_stays_clean/)

  const reparsed = markdownToTipTapDoc(md)
  assert.deepEqual(reparsed.warnings, [])
  assert.deepEqual(reparsed.document, literalDoc)
  assert.equal(tipTapDocToMarkdown(reparsed.document), md)
})

test('marks with literal metacharacters, code spans, code blocks, and tables round-trip without over-escaping code', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: 'Release ##' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a * b \\ c', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'x * y', marks: [{ type: 'italic' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'old ~ new', marks: [{ type: 'strike' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: '*', marks: [{ type: 'bold' }, { type: 'italic' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'foo\\', marks: [{ type: 'bold' }] },
        ],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Wow!' },
          { type: 'text', text: 'See [1]', marks: [{ type: 'link', attrs: { href: 'https://aurora.ink' } }] },
          { type: 'text', text: ' and ' },
          { type: 'text', text: 'bold * link', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: '/object/obj-1' } }] },
        ],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Code: ' },
          { type: 'text', text: '**raw** _code_ \\n `tick`', marks: [{ type: 'code' }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '[ ] Not a checkbox' }] }] },
        ],
      },
      {
        type: 'codeBlock',
        attrs: { language: 'md' },
        content: [{ type: 'text', text: '# literal heading\n**not escaped** \\\\' }],
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Expr' }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Code' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '**lit** | C:\\a' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a | b \\ c', marks: [{ type: 'code' }] }] }] },
            ],
          },
        ],
      },
    ],
  }

  const md = tipTapDocToMarkdown(doc)
  // Inline code and fenced codeBlock remain unescaped verbatim (no `\*` or `\\` injected into code).
  assert.match(md, /`` \*\*raw\*\* _code_ \\n `tick` ``/)
  assert.match(md, /```md\n# literal heading\n\*\*not escaped\*\* \\\\\n```/)
  assert.match(md, /Wow\\!\[See \\\[1\\\]\]\(https:\/\/aurora\.ink\)/)

  const reparsed = markdownToTipTapDoc(md)
  assert.deepEqual(reparsed.warnings, [])
  assert.deepEqual(reparsed.document, doc)
  assert.equal(tipTapDocToMarkdown(reparsed.document), md)
})

test('read/edit/write Markdown round-trip preserves literal paragraph metacharacters through tools', async () => {
  const state: PageState = { title: 'Literal', type: 'page', contentJson: null, updatedAt: OBJECT_UPDATED_AT, writes: [] }
  await withPageBackend(state, async () => {
    const literalText = '# literal heading and **literal asterisks**'
    const setRes = await executeToolCall('set_content', { id: 'obj-1', text: literalText, format: 'text' }, WS)
    assert.equal(setRes.type, 'content_set')

    const readMd = await executeToolCall('get_object', { id: 'obj-1', format: 'markdown' }, WS)
    assert.equal(readMd.type, 'object')
    if (readMd.type !== 'object') return
    assert.equal(readMd.content, '\\# literal heading and \\*\\*literal asterisks\\*\\*')

    const updateRes = await executeToolCall('update_object', {
      id: 'obj-1',
      text: `${readMd.content}\n\n## Real Heading`,
      format: 'markdown',
      expected_updated_at: readMd.updated_at,
    }, WS)
    assert.equal(updateRes.type, 'object_updated')

    assert.deepEqual(state.contentJson, {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: literalText }] },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Real Heading' }] },
      ],
    })
  })
})
