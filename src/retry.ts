import { AuroraApiError } from './errors.js'

export const DEFAULT_MAX_RETRIES = 2
export const MAX_CONFIGURED_RETRIES = 5
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
export const DEFAULT_RETRY_BASE_DELAY_MS = 100
export const DEFAULT_MAX_BACKOFF_DELAY_MS = 5_000
export const DEFAULT_MAX_RETRY_AFTER_MS = 10_000

export const RETRYABLE_HTTP_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504])

const SAFE_RETRY_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH'])

export type RetryStatus = number | 'timeout' | 'network_error'

export type RetryAttemptOutcome<T> =
  | { ok: true; value: T; status: number }
  | { ok: false; error: unknown; status: RetryStatus; retryAfterMs: number | null }

export type RetryScheduledInfo = {
  attempt: number
  nextAttempt: number
  maxAttempts: number
  status: RetryStatus
  delayMs: number
  source: 'retry_after' | 'backoff'
}

export type RetryCompletionInfo = {
  ok: boolean
  status: RetryStatus
  attempts: number
  retries: number
  durationMs: number
  exhaustedReason?: 'max_attempts' | 'budget_exhausted' | 'retry_after_exceeds_limit' | 'retry_after_exceeds_budget'
}

export type ExecuteWithRetryOptions = {
  safeToRetry: boolean
  maxRetries: number
  timeoutMs: number
  baseDelayMs?: number
  maxBackoffDelayMs?: number
  maxRetryAfterMs?: number
  now?: () => number
  random?: () => number
  sleep?: (ms: number) => Promise<void>
  onRetry?: (info: RetryScheduledInfo) => void
  onComplete?: (info: RetryCompletionInfo) => void
}

/** Read the request timeout from env. Default 30s. 0 disables. */
export function readRequestTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['AURORA_REQUEST_TIMEOUT_MS']?.trim()
  if (!raw) return DEFAULT_REQUEST_TIMEOUT_MS
  const ms = Number(raw)
  if (!Number.isFinite(ms) || ms < 0) return DEFAULT_REQUEST_TIMEOUT_MS
  return Math.ceil(ms)
}

/** Read the retry limit from env. Default 2 (up to 3 total attempts). 0 disables. */
export function readMaxRetries(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['AURORA_MAX_RETRIES']?.trim()
  if (!raw) return DEFAULT_MAX_RETRIES
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) return DEFAULT_MAX_RETRIES
  return Math.min(MAX_CONFIGURED_RETRIES, value)
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds, or null. */
export function parseRetryAfterMs(value: string | null | undefined, nowMs = Date.now()): number | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null
  }
  // Date.parse otherwise accepts values like "-5" as calendar dates.
  if (!/^[a-z]{3,9}[ ,]/i.test(trimmed)) return null
  const retryAt = Date.parse(trimmed)
  if (Number.isNaN(retryAt)) return null
  return Math.max(0, Math.ceil(retryAt - nowMs))
}

export function hasIdempotencyKey(headers?: HeadersInit): boolean {
  if (!headers) return false
  const normalized = headers instanceof Headers ? headers : new Headers(headers)
  return Boolean(normalized.get('idempotency-key')?.trim())
}

function isRepeatableBody(body: BodyInit | undefined): boolean {
  if (body === undefined || body === null) return true
  if (typeof body === 'string') return true
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true
  if (body instanceof URLSearchParams || body instanceof Blob || body instanceof FormData) return true
  return false
}

/**
 * Only safe or idempotent requests may be retried automatically:
 * - GET, HEAD, OPTIONS, PUT, and PATCH (with the same repeatable body)
 * - POST only when an explicit non-empty Idempotency-Key header is set
 * Plain POST creates and non-repeatable stream bodies are never retried.
 */
export function isSafeToRetryRequest(options: {
  method?: string
  headers?: HeadersInit
  rawBody?: BodyInit
  retry?: boolean
}): boolean {
  if (options.retry === false) return false
  if (!isRepeatableBody(options.rawBody)) return false
  const method = (options.method ?? 'GET').trim().toUpperCase()
  if (SAFE_RETRY_METHODS.has(method)) return true
  if (method === 'POST' && hasIdempotencyKey(options.headers)) return true
  return false
}

export function isRetryableHttpStatus(status: number): boolean {
  return RETRYABLE_HTTP_STATUSES.has(status)
}

export function isRetryableOutcome(status: RetryStatus): boolean {
  if (status === 'timeout' || status === 'network_error') return true
  return isRetryableHttpStatus(status)
}

/** Total retry time budget kept strictly below AURORA_REQUEST_TIMEOUT_MS when timeouts are active. */
export function computeRetryBudgetMs(timeoutMs: number): number {
  if (timeoutMs <= 0) return Number.POSITIVE_INFINITY
  return Math.max(1, Math.floor(timeoutMs * 0.9))
}

export function computeAttemptTimeoutMs(
  remainingBudgetMs: number,
  attemptsLeft: number,
  timeoutMs: number,
  maxAttempts: number,
): number {
  if (timeoutMs <= 0) return 0
  if (maxAttempts <= 1) return timeoutMs
  if (!Number.isFinite(remainingBudgetMs)) return timeoutMs
  if (attemptsLeft <= 1) return Math.max(1, Math.floor(remainingBudgetMs))
  return Math.max(1, Math.floor(remainingBudgetMs * 0.6))
}

export type RetryDelayDecision =
  | { retry: true; delayMs: number; source: 'retry_after' | 'backoff' }
  | { retry: false; reason: 'budget_exhausted' | 'retry_after_exceeds_limit' | 'retry_after_exceeds_budget' }

export function computeRetryDelay(input: {
  retryIndex: number
  retryAfterMs: number | null
  remainingBudgetMs: number
  totalBudgetMs: number
  baseDelayMs: number
  maxBackoffDelayMs: number
  maxRetryAfterMs: number
  random: () => number
}): RetryDelayDecision {
  const minAttemptBudgetMs = Number.isFinite(input.totalBudgetMs)
    ? Math.min(50, Math.max(1, Math.floor(input.totalBudgetMs / 4)))
    : 0

  if (input.remainingBudgetMs <= minAttemptBudgetMs) {
    return { retry: false, reason: 'budget_exhausted' }
  }

  if (input.retryAfterMs !== null) {
    if (input.retryAfterMs > input.maxRetryAfterMs) {
      return { retry: false, reason: 'retry_after_exceeds_limit' }
    }
    if (input.retryAfterMs + minAttemptBudgetMs > input.remainingBudgetMs) {
      return { retry: false, reason: 'retry_after_exceeds_budget' }
    }
    return { retry: true, delayMs: Math.max(0, input.retryAfterMs), source: 'retry_after' }
  }

  const backoffCapMs = Math.min(input.maxBackoffDelayMs, input.baseDelayMs * (2 ** input.retryIndex))
  const sample = Math.min(1, Math.max(0, input.random()))
  const delayMs = Math.floor(sample * backoffCapMs)
  if (delayMs + minAttemptBudgetMs > input.remainingBudgetMs) {
    return { retry: false, reason: 'budget_exhausted' }
  }
  return { retry: true, delayMs, source: 'backoff' }
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export async function executeWithRetry<T>(
  runAttempt: (context: { attempt: number; attemptTimeoutMs: number }) => Promise<RetryAttemptOutcome<T>>,
  options: ExecuteWithRetryOptions,
): Promise<T> {
  const now = options.now ?? Date.now
  const random = options.random ?? Math.random
  const sleep = options.sleep ?? defaultSleep
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
  const maxBackoffDelayMs = options.maxBackoffDelayMs ?? DEFAULT_MAX_BACKOFF_DELAY_MS
  const maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS

  const boundedMaxRetries = Math.max(0, Math.min(MAX_CONFIGURED_RETRIES, Math.floor(options.maxRetries)))
  const maxAttempts = options.safeToRetry ? 1 + boundedMaxRetries : 1
  const totalBudgetMs = maxAttempts > 1 ? computeRetryBudgetMs(options.timeoutMs) : options.timeoutMs > 0 ? options.timeoutMs : Number.POSITIVE_INFINITY
  const startedAt = now()
  let lastError: unknown = null
  let lastStatus: RetryStatus = 'network_error'

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const elapsedBefore = Math.max(0, now() - startedAt)
    const remainingBefore = totalBudgetMs - elapsedBefore
    if (attempt > 1 && Number.isFinite(totalBudgetMs) && remainingBefore <= 0) {
      options.onComplete?.({
        ok: false,
        status: lastStatus,
        attempts: attempt - 1,
        retries: attempt - 2,
        durationMs: Math.max(0, Math.round(elapsedBefore)),
        exhaustedReason: 'budget_exhausted',
      })
      throw lastError
    }
    const attemptTimeoutMs = computeAttemptTimeoutMs(
      remainingBefore,
      maxAttempts - attempt + 1,
      options.timeoutMs,
      maxAttempts,
    )

    const outcome = await runAttempt({ attempt, attemptTimeoutMs })
    if (outcome.ok) {
      options.onComplete?.({
        ok: true,
        status: outcome.status,
        attempts: attempt,
        retries: attempt - 1,
        durationMs: Math.max(0, Math.round(now() - startedAt)),
      })
      return outcome.value
    }

    lastError = outcome.error
    lastStatus = outcome.status

    const canRetryThisFailure = options.safeToRetry && isRetryableOutcome(outcome.status)
    if (!canRetryThisFailure) {
      options.onComplete?.({
        ok: false,
        status: outcome.status,
        attempts: attempt,
        retries: attempt - 1,
        durationMs: Math.max(0, Math.round(now() - startedAt)),
      })
      throw outcome.error
    }

    if (attempt >= maxAttempts) {
      options.onComplete?.({
        ok: false,
        status: outcome.status,
        attempts: attempt,
        retries: attempt - 1,
        durationMs: Math.max(0, Math.round(now() - startedAt)),
        exhaustedReason: 'max_attempts',
      })
      throw outcome.error
    }

    const elapsedAfter = Math.max(0, now() - startedAt)
    const remainingBudgetMs = totalBudgetMs - elapsedAfter
    const decision = computeRetryDelay({
      retryIndex: attempt - 1,
      retryAfterMs: outcome.retryAfterMs,
      remainingBudgetMs,
      totalBudgetMs,
      baseDelayMs,
      maxBackoffDelayMs,
      maxRetryAfterMs,
      random,
    })

    if (!decision.retry) {
      options.onComplete?.({
        ok: false,
        status: outcome.status,
        attempts: attempt,
        retries: attempt - 1,
        durationMs: Math.max(0, Math.round(now() - startedAt)),
        exhaustedReason: decision.reason,
      })
      throw outcome.error
    }

    options.onRetry?.({
      attempt,
      nextAttempt: attempt + 1,
      maxAttempts,
      status: outcome.status,
      delayMs: decision.delayMs,
      source: decision.source,
    })

    await sleep(decision.delayMs)
  }

  throw new AuroraApiError(0, 'network_error', 'Request failed without an attempt outcome')
}
