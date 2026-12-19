import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import {
  createIsolatedAuroraClient,
  createObject,
  getAuroraClient,
  getObject,
  resetAuroraClientForTests,
  updateObjectTitle,
  uploadAuroraMcpAttachment,
} from './auroraClient.js'
import { AuroraApiError } from './errors.js'
import {
  computeRetryBudgetMs,
  computeRetryDelay,
  DEFAULT_MAX_RETRIES,
  executeWithRetry,
  isSafeToRetryRequest,
  MAX_CONFIGURED_RETRIES,
  parseRetryAfterMs,
  readMaxRetries,
  readRequestTimeoutMs,
} from './retry.js'

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

async function withServer(
  handler: (request: IncomingMessage, response: ServerResponse<IncomingMessage>) => void | Promise<void>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const previousUrl = process.env['AURORA_API_URL']
  const previousRetries = process.env['AURORA_MAX_RETRIES']
  const previousTimeout = process.env['AURORA_REQUEST_TIMEOUT_MS']
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  try {
    process.env['AURORA_API_URL'] = `http://127.0.0.1:${address.port}`
    delete process.env['AURORA_MAX_RETRIES']
    delete process.env['AURORA_REQUEST_TIMEOUT_MS']
    resetAuroraClientForTests()
    await run(process.env['AURORA_API_URL'])
  } finally {
    if (previousUrl === undefined) delete process.env['AURORA_API_URL']
    else process.env['AURORA_API_URL'] = previousUrl
    if (previousRetries === undefined) delete process.env['AURORA_MAX_RETRIES']
    else process.env['AURORA_MAX_RETRIES'] = previousRetries
    if (previousTimeout === undefined) delete process.env['AURORA_REQUEST_TIMEOUT_MS']
    else process.env['AURORA_REQUEST_TIMEOUT_MS'] = previousTimeout
    resetAuroraClientForTests()
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('retry env parsing enforces defaults, zero disable, and upper bounds', () => {
  assert.equal(readMaxRetries({}), DEFAULT_MAX_RETRIES)
  assert.equal(readMaxRetries({ AURORA_MAX_RETRIES: '0' }), 0)
  assert.equal(readMaxRetries({ AURORA_MAX_RETRIES: '3' }), 3)
  assert.equal(readMaxRetries({ AURORA_MAX_RETRIES: '99' }), MAX_CONFIGURED_RETRIES)
  assert.equal(readMaxRetries({ AURORA_MAX_RETRIES: '-1' }), DEFAULT_MAX_RETRIES)
  assert.equal(readMaxRetries({ AURORA_MAX_RETRIES: '1.5' }), DEFAULT_MAX_RETRIES)
  assert.equal(readMaxRetries({ AURORA_MAX_RETRIES: 'invalid' }), DEFAULT_MAX_RETRIES)

  assert.equal(readRequestTimeoutMs({}), 30_000)
  assert.equal(readRequestTimeoutMs({ AURORA_REQUEST_TIMEOUT_MS: '0' }), 0)
  assert.equal(readRequestTimeoutMs({ AURORA_REQUEST_TIMEOUT_MS: '500' }), 500)
  assert.equal(computeRetryBudgetMs(30_000) < 30_000, true)
  assert.equal(computeRetryBudgetMs(0), Number.POSITIVE_INFINITY)
})

test('parseRetryAfterMs handles delta-seconds, HTTP-dates, and invalid values', () => {
  const now = Date.parse('2026-10-01T12:00:00.000Z')
  assert.equal(parseRetryAfterMs('0', now), 0)
  assert.equal(parseRetryAfterMs('2', now), 2_000)
  assert.equal(parseRetryAfterMs('0.25', now), 250)
  assert.equal(parseRetryAfterMs('Thu, 01 Oct 2026 12:00:05 GMT', now), 5_000)
  assert.equal(parseRetryAfterMs('Thu, 01 Oct 2026 11:59:50 GMT', now), 0)
  assert.equal(parseRetryAfterMs('', now), null)
  assert.equal(parseRetryAfterMs('   ', now), null)
  assert.equal(parseRetryAfterMs('-5', now), null)
  assert.equal(parseRetryAfterMs('not-a-header', now), null)
})

test('safe retry classification allows GET/HEAD/OPTIONS/PUT/PATCH and keyed POST, but never plain POST creates', () => {
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH']) {
    assert.equal(isSafeToRetryRequest({ method }), true, method)
  }
  assert.equal(isSafeToRetryRequest({ method: 'POST' }), false)
  assert.equal(isSafeToRetryRequest({ method: 'POST', headers: { 'idempotency-key': '   ' } }), false)
  assert.equal(isSafeToRetryRequest({ method: 'POST', headers: { 'Idempotency-Key': 'synth-key-1' } }), true)
  assert.equal(isSafeToRetryRequest({ method: 'DELETE' }), false)
  assert.equal(isSafeToRetryRequest({ method: 'GET', retry: false }), false)
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.close() } })
  assert.equal(isSafeToRetryRequest({ method: 'PUT', rawBody: stream }), false)
})

test('executeWithRetry enforces full-jitter backoff, Retry-After limits, and virtual time budgets', async () => {
  let virtualNow = 1_000
  const delays: number[] = []
  let attempts = 0
  const value = await executeWithRetry(
    async () => {
      attempts += 1
      virtualNow += 50
      if (attempts === 1) {
        return { ok: false, status: 503, retryAfterMs: null, error: new AuroraApiError(503, 'server_error', 'busy') }
      }
      if (attempts === 2) {
        return { ok: false, status: 429, retryAfterMs: 300, error: new AuroraApiError(429, 'rate_limited', 'slow', 1) }
      }
      return { ok: true, status: 200, value: 'ok' }
    },
    {
      safeToRetry: true,
      maxRetries: 2,
      timeoutMs: 5_000,
      baseDelayMs: 200,
      maxRetryAfterMs: 1_000,
      now: () => virtualNow,
      random: () => 0.5,
      sleep: async (ms) => {
        delays.push(ms)
        virtualNow += ms
      },
    },
  )
  assert.equal(value, 'ok')
  assert.equal(attempts, 3)
  assert.deepEqual(delays, [100, 300])

  // Retry-After exceeding maxRetryAfterMs is not slept or retried early.
  const limitDecision = computeRetryDelay({
    retryIndex: 0,
    retryAfterMs: 15_000,
    remainingBudgetMs: 25_000,
    totalBudgetMs: 27_000,
    baseDelayMs: 100,
    maxBackoffDelayMs: 5_000,
    maxRetryAfterMs: 10_000,
    random: () => 0.5,
  })
  assert.deepEqual(limitDecision, { retry: false, reason: 'retry_after_exceeds_limit' })

  // Retry-After exceeding remaining budget is refused.
  const budgetDecision = computeRetryDelay({
    retryIndex: 0,
    retryAfterMs: 500,
    remainingBudgetMs: 400,
    totalBudgetMs: 1_000,
    baseDelayMs: 100,
    maxBackoffDelayMs: 5_000,
    maxRetryAfterMs: 10_000,
    random: () => 0.5,
  })
  assert.deepEqual(budgetDecision, { retry: false, reason: 'retry_after_exceeds_budget' })

  // Deterministic virtual clock: once attempt 1 consumes enough of the budget that
  // backoff + minAttemptBudgetMs exceeds remainingBudgetMs, retry stops after attempt 1.
  let tightNow = 10_000
  let tightAttempts = 0
  let tightExhaustedReason: string | undefined
  await assert.rejects(
    () => executeWithRetry(
      async () => {
        tightAttempts += 1
        tightNow += 80
        return { ok: false, status: 'timeout', retryAfterMs: null, error: new AuroraApiError(0, 'timeout', 'timed out') }
      },
      {
        safeToRetry: true,
        maxRetries: 2,
        timeoutMs: 140,
        baseDelayMs: 100,
        now: () => tightNow,
        random: () => 0.5,
        sleep: async (ms) => { tightNow += ms },
        onComplete: (info) => { tightExhaustedReason = info.exhaustedReason },
      },
    ),
    (error: unknown) => error instanceof AuroraApiError && error.code === 'timeout',
  )
  assert.equal(tightAttempts, 1)
  assert.equal(tightExhaustedReason, 'budget_exhausted')
})

test('fake server: 503 followed by 200 succeeds on GET', async () => {
  let attempts = 0
  await withServer((_req, res) => {
    attempts += 1
    res.setHeader('content-type', 'application/json')
    if (attempts === 1) {
      res.statusCode = 503
      res.end(JSON.stringify({ code: 'server_error', error: 'temporarily overloaded' }))
      return
    }
    res.end(JSON.stringify({
      id: 'obj-synth-1',
      workspace_id: 'ws-synth-1',
      type: 'page',
      title: 'Synthetic Page',
      icon: null,
      parent_id: null,
      is_deleted: false,
      is_template: false,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z',
    }))
  }, async () => {
    const object = await getObject('obj-synth-1', 'ws-synth-1')
    assert.equal(object?.id, 'obj-synth-1')
    assert.equal(attempts, 2)
  })
})

test('fake server: 502 and 504 succeed within default 3-attempt limit and 429 honours Retry-After', async () => {
  let attempts = 0
  const timestamps: number[] = []
  await withServer((_req, res) => {
    attempts += 1
    timestamps.push(Date.now())
    res.setHeader('content-type', 'application/json')
    if (attempts === 1) {
      res.statusCode = 502
      res.end(JSON.stringify({ error: 'bad gateway' }))
      return
    }
    if (attempts === 2) {
      res.statusCode = 429
      res.setHeader('retry-after', '0.15')
      res.end(JSON.stringify({ error: 'rate limited' }))
      return
    }
    res.end(JSON.stringify({ ok: true }))
  }, async () => {
    const result = await getAuroraClient().request<{ ok: boolean }>('/api/mcp/workspaces', { method: 'GET' })
    assert.deepEqual(result, { ok: true })
    assert.equal(attempts, 3)
    const retryAfterGap = (timestamps[2] ?? 0) - (timestamps[1] ?? 0)
    assert.ok(retryAfterGap >= 120, `expected Retry-After delay >= 120ms, got ${retryAfterGap}ms`)
  })
})

test('fake server: Retry-After above cap does not sleep or retry early', async () => {
  let attempts = 0
  await withServer((_req, res) => {
    attempts += 1
    res.statusCode = 429
    res.setHeader('content-type', 'application/json')
    res.setHeader('retry-after', '120')
    res.end(JSON.stringify({ error: 'rate limited for two minutes' }))
  }, async () => {
    const started = Date.now()
    await assert.rejects(
      () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
      (error: unknown) => error instanceof AuroraApiError && error.status === 429 && error.retryAfterSeconds === 120,
    )
    assert.equal(attempts, 1)
    assert.ok(Date.now() - started < 1_000)
  })
})

test('fake server: AURORA_MAX_RETRIES controls attempt limit and 0 disables retries', async () => {
  let attempts = 0
  await withServer((_req, res) => {
    attempts += 1
    res.statusCode = 503
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: 'unavailable' }))
  }, async () => {
    // Default max retries = 2 => 3 total attempts.
    await assert.rejects(
      () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
      (error: unknown) => error instanceof AuroraApiError && error.status === 503,
    )
    assert.equal(attempts, 3)

    // AURORA_MAX_RETRIES=0 => 1 attempt only.
    attempts = 0
    process.env['AURORA_MAX_RETRIES'] = '0'
    await assert.rejects(
      () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
      (error: unknown) => error instanceof AuroraApiError && error.status === 503,
    )
    assert.equal(attempts, 1)

    // AURORA_MAX_RETRIES=1 => 2 attempts.
    attempts = 0
    process.env['AURORA_MAX_RETRIES'] = '1'
    await assert.rejects(
      () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
      (error: unknown) => error instanceof AuroraApiError && error.status === 503,
    )
    assert.equal(attempts, 2)
  })
})

test('fake server: total time budget stays below AURORA_REQUEST_TIMEOUT_MS and retries transient timeouts', async () => {
  // Part A: Retry-After exceeding the remaining budget deterministically stops after attempt 1
  // (300ms is well below maxRetryAfterMs=10s, so refusal is strictly due to the request budget).
  let retryAfterBudgetAttempts = 0
  await withServer((_req, res) => {
    retryAfterBudgetAttempts += 1
    res.statusCode = 503
    res.setHeader('content-type', 'application/json')
    res.setHeader('retry-after', '0.3')
    res.end(JSON.stringify({ error: 'busy beyond remaining budget' }))
  }, async () => {
    process.env['AURORA_REQUEST_TIMEOUT_MS'] = '200'
    const started = Date.now()
    await assert.rejects(
      () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
      (error: unknown) => error instanceof AuroraApiError && error.status === 503,
    )
    assert.equal(retryAfterBudgetAttempts, 1)
    assert.ok(Date.now() - started < 400)
  })

  // Part B: slow 503s / attempt timeouts stay bounded by AURORA_REQUEST_TIMEOUT_MS
  // regardless of full-jitter backoff draws.
  let slowAttempts = 0
  await withServer((_req, res) => {
    slowAttempts += 1
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.statusCode = 503
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ error: 'slow failure' }))
      }
    }, 120)
    res.on('close', () => clearTimeout(timer))
  }, async () => {
    process.env['AURORA_REQUEST_TIMEOUT_MS'] = '160'
    const started = Date.now()
    await assert.rejects(
      () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
      (error: unknown) => error instanceof AuroraApiError && (error.status === 503 || error.code === 'timeout'),
    )
    assert.ok(slowAttempts >= 1 && slowAttempts <= 3, `expected 1..3 bounded attempts, got ${slowAttempts}`)
    assert.ok(Date.now() - started < 500)
  })

  // Part C: attempt 1 times out, attempt 2 succeeds within AURORA_REQUEST_TIMEOUT_MS.
  let timeoutAttempts = 0
  await withServer((_req, res) => {
    timeoutAttempts += 1
    if (timeoutAttempts === 1) {
      // Hold open longer than attempt 1's slice; close once request aborts.
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.statusCode = 200
          res.end('{}')
        }
      }, 1_000)
      res.on('close', () => clearTimeout(timer))
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ recovered: true }))
  }, async () => {
    process.env['AURORA_REQUEST_TIMEOUT_MS'] = '700'
    const result = await getAuroraClient().request<{ recovered: boolean }>('/api/mcp/workspaces', { method: 'GET' })
    assert.deepEqual(result, { recovered: true })
    assert.equal(timeoutAttempts, 2)
  })
})

test('fake server: network reset on attempt 1 retries safely and succeeds on attempt 2', async () => {
  let attempts = 0
  await withServer((req, res) => {
    attempts += 1
    if (attempts === 1) {
      req.socket.destroy()
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: true }))
  }, async () => {
    const result = await getAuroraClient().request<{ ok: boolean }>('/api/mcp/workspaces', { method: 'GET' })
    assert.deepEqual(result, { ok: true })
    assert.equal(attempts, 2)
  })
})

test('fake server: PATCH and PUT retry with the exact same body, and keyed POST attachment upload retries safely', async () => {
  const patchBodies: Record<string, unknown>[] = []
  const putBodies: Record<string, unknown>[] = []
  const uploadKeys: Array<string | undefined> = []

  await withServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')

    if (req.method === 'GET' && url.pathname === '/api/collections/objects/records/obj-patch') {
      res.end(JSON.stringify({
        id: 'obj-patch',
        workspace_id: 'ws-synth-1',
        type: 'page',
        title: 'Before',
        icon: null,
        parent_id: null,
        is_deleted: false,
        is_template: false,
        created_at: '2026-10-01T00:00:00.000Z',
        updated_at: '2026-10-01T00:00:00.000Z',
      }))
      return
    }

    if (req.method === 'PATCH' && url.pathname === '/api/collections/objects/records/obj-patch') {
      patchBodies.push(await readJsonBody(req))
      if (patchBodies.length === 1) {
        res.statusCode = 503
        res.end(JSON.stringify({ error: 'transient' }))
        return
      }
      res.end(JSON.stringify({ id: 'obj-patch', title: 'After' }))
      return
    }

    if (req.method === 'PUT' && url.pathname === '/api/test/idempotent-put') {
      putBodies.push(await readJsonBody(req))
      if (putBodies.length === 1) {
        res.statusCode = 504
        res.end(JSON.stringify({ error: 'gateway timeout' }))
        return
      }
      res.end(JSON.stringify({ saved: true }))
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/mcp/workspaces/ws-synth-1/objects/obj-patch/attachments') {
      for await (const _chunk of req) {
        // drain multipart body
      }
      uploadKeys.push(req.headers['idempotency-key'] as string | undefined)
      if (uploadKeys.length === 1) {
        res.statusCode = 503
        res.end(JSON.stringify({ error: 'transient storage error' }))
        return
      }
      res.end(JSON.stringify({
        id: 'att-synth-1',
        workspaceId: 'ws-synth-1',
        objectId: 'obj-patch',
        fileName: 'note.txt',
        mimeType: 'text/plain',
        sizeBytes: 5,
        url: '/api/files/attachments/att-synth-1/note.txt',
      }))
      return
    }

    res.statusCode = 404
    res.end(JSON.stringify({ error: 'not found' }))
  }, async () => {
    await updateObjectTitle('obj-patch', 'After', 'ws-synth-1')
    assert.deepEqual(patchBodies, [{ title: 'After' }, { title: 'After' }])

    const putResult = await getAuroraClient().request<{ saved: boolean }>('/api/test/idempotent-put', {
      method: 'PUT',
      body: { revision: 2 },
    })
    assert.deepEqual(putResult, { saved: true })
    assert.deepEqual(putBodies, [{ revision: 2 }, { revision: 2 }])

    const uploaded = await uploadAuroraMcpAttachment({
      workspaceId: 'ws-synth-1',
      objectId: 'obj-patch',
      fileName: 'note.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('hello'),
      idempotencyKey: 'synth-upload-key-1',
    })
    assert.equal(uploaded.id, 'att-synth-1')
    assert.deepEqual(uploadKeys, ['synth-upload-key-1', 'synth-upload-key-1'])
  })
})

test('fake server: plain POST creates are never retried (no repeated creates)', async () => {
  for (const statusCode of [429, 502, 503, 504]) {
    let creates = 0
    await withServer(async (req, res) => {
      if (req.method === 'POST') {
        creates += 1
        await readJsonBody(req)
      }
      res.statusCode = statusCode
      res.setHeader('content-type', 'application/json')
      if (statusCode === 429) res.setHeader('retry-after', '0')
      res.end(JSON.stringify({ error: 'transient failure' }))
    }, async () => {
      await assert.rejects(
        () => createObject('ws-synth-1', 'page', 'Do Not Duplicate'),
        (error: unknown) => error instanceof AuroraApiError && error.status === statusCode,
      )
      assert.equal(creates, 1, `plain POST create must never retry on HTTP ${statusCode}`)
    })
  }
})

test('fake server: 410 Gone, 4xx responses, and 500 are never retried', async () => {
  for (const statusCode of [400, 401, 403, 404, 409, 410, 422, 500]) {
    let attempts = 0
    await withServer((_req, res) => {
      attempts += 1
      res.statusCode = statusCode
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: statusCode === 403 ? 'email_verification_required' : 'err', error: 'fail' }))
    }, async () => {
      await assert.rejects(
        () => getAuroraClient().request('/api/mcp/workspaces', { method: 'GET' }),
        (error: unknown) => error instanceof AuroraApiError && error.status === statusCode,
      )
      assert.equal(attempts, 1, `HTTP ${statusCode} must never be retried`)
    })
  }
})

test('isolated client never retries 3xx redirects and classifies safe GET body TimeoutError as timeout', async () => {
  // 1. 3xx redirect rejected on attempt 1 with zero retries.
  let redirectAttempts = 0
  const redirectClient = createIsolatedAuroraClient({
    apiUrl: 'https://api.example.invalid',
    token: 'aur_mcp_client_synth_redirect',
    timeoutMs: 5_000,
    fetchImpl: async () => {
      redirectAttempts += 1
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })
    },
  })
  await assert.rejects(
    () => redirectClient.request('/api/mcp/workspaces', { method: 'GET' }),
    (error: unknown) => error instanceof AuroraApiError && error.code === 'network_error',
  )
  assert.equal(redirectAttempts, 1)

  // 2. response.json() TimeoutError on safe GET is classified as retryable 'timeout'.
  let getAttempts = 0
  const getTimeoutClient = createIsolatedAuroraClient({
    apiUrl: 'https://api.example.invalid',
    token: 'aur_mcp_client_synth_timeout',
    timeoutMs: 5_000,
    fetchImpl: async () => {
      getAttempts += 1
      if (getAttempts === 1) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          type: 'basic',
          headers: new Headers({ 'content-type': 'application/json' }),
          async json() {
            const err = new Error('body read timed out')
            err.name = 'TimeoutError'
            throw err
          },
        } as unknown as Response
      }
      return Response.json({ items: [] })
    },
  })
  const ok = await getTimeoutClient.request<{ items: unknown[] }>('/api/mcp/workspaces', { method: 'GET' })
  assert.deepEqual(ok, { items: [] })
  assert.equal(getAttempts, 2)

  // 3. response.json() TimeoutError on PATCH is NOT retried (status stays 200).
  let patchAttempts = 0
  const patchTimeoutClient = createIsolatedAuroraClient({
    apiUrl: 'https://api.example.invalid',
    token: 'aur_mcp_client_synth_patch_timeout',
    timeoutMs: 5_000,
    fetchImpl: async () => {
      patchAttempts += 1
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        type: 'basic',
        headers: new Headers({ 'content-type': 'application/json' }),
        async json() {
          const err = new Error('body read timed out')
          err.name = 'TimeoutError'
          throw err
        },
      } as unknown as Response
    },
  })
  await assert.rejects(
    () => patchTimeoutClient.request('/api/collections/objects/records/obj-1', { method: 'PATCH', body: { title: 'x' } }),
    (error: unknown) => error instanceof AuroraApiError && error.code === 'timeout',
  )
  assert.equal(patchAttempts, 1)
})
