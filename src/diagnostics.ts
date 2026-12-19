import { AsyncLocalStorage } from 'node:async_hooks'

export const MCP_LOGGING_LEVELS = [
  'debug',
  'info',
  'notice',
  'warning',
  'error',
  'critical',
  'alert',
  'emergency',
] as const

export type McpLoggingLevel = (typeof MCP_LOGGING_LEVELS)[number]

/**
 * Default minimum MCP log level before a client calls `logging/setLevel`.
 * Warnings (fallbacks, skipped encrypted values, exhausted retries) are sent
 * automatically; per-retry debug events wait until the client opts into `debug`.
 */
export const DEFAULT_MCP_LOG_LEVEL: McpLoggingLevel = 'warning'

const LEVEL_SEVERITY: ReadonlyMap<McpLoggingLevel, number> = new Map<McpLoggingLevel, number>(
  MCP_LOGGING_LEVELS.map((level, index): [McpLoggingLevel, number] => [level, index]),
)

export type DiagnosticLogEntry = {
  level: McpLoggingLevel
  logger: string
  event: string
  message: string
  details?: Record<string, unknown>
}

export type HttpRequestDiagnostic = {
  method: string
  path: string
  status: number | 'timeout' | 'network_error'
  durationMs: number
  retries: number
}

type DiagnosticSink = (entry: DiagnosticLogEntry) => void | Promise<void>

type DiagnosticStore = {
  onLog?: DiagnosticSink
  debugWriter?: (line: string) => void
  pending: Promise<unknown>[]
}

const diagnosticStorage = new AsyncLocalStorage<DiagnosticStore>()

const SENSITIVE_KEY_PATTERN =
  /^(?:authorization|token|access_?token|refresh_?token|id_?token|api_?token|api_?key|password|secret|client_?secret|resource_?server_?secret|code_?verifier|code_?challenge|authorization_?code|state|email|mail|cookie|set-cookie|body|rawbody|content|content_json|plaintext|snippet|title|description|query|filter|q|upstreammessage|value_text|value_ref|value_num|value_date|value_bool)$/i

const AURORA_SECRET_TOKEN_PATTERN =
  /\b(?:aur_mcp_client_|aur_mcp_rs_|aur_oauth_mcp_|aur_oauth_rt_|aur_oauth_code_|aur_oauth_req_|aur_mcp_(?!client_\b|rs_\b))[A-Za-z0-9_-][A-Za-z0-9._-]*/gi

const AURORA_SECRET_SEGMENT_PATTERN =
  /\b(?:aur_mcp_(?:client_|rs_)?|aur_oauth_(?:mcp_|rt_|code_|req_))/i

const MAX_DIAGNOSTIC_STRING_LENGTH = 240

export function isValidLoggingLevel(value: unknown): value is McpLoggingLevel {
  return typeof value === 'string' && LEVEL_SEVERITY.has(value as McpLoggingLevel)
}

export function shouldEmitForLevel(level: McpLoggingLevel, minLevel: McpLoggingLevel): boolean {
  const levelRank = LEVEL_SEVERITY.get(level)
  const minRank = LEVEL_SEVERITY.get(minLevel)
  if (levelRank === undefined || minRank === undefined) return false
  return levelRank >= minRank
}

export function isDebugLoggingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env['AURORA_MCP_DEBUG']?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}

/**
 * Redacts credentials, tokens, emails, URL userinfo, and URL query strings from
 * any diagnostic string. Callers should also construct diagnostics from an
 * allowlist of structural metadata so private content never enters this layer.
 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(/(https?:\/\/)([^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1')
    .replace(/(^|[\s=:"'(])(\/[A-Za-z0-9._~/%-]+)\?[^\s#"')]*/g, '$1$2')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(AURORA_SECRET_TOKEN_PATTERN, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(
      /\b(authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?token|api[_-]?key|token|password|secret|client[_-]?secret|resource[_-]?server[_-]?secret|code[_-]?verifier|code[_-]?challenge|authorization[_-]?code|state|cookie|set-cookie)\s*([:=])\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\b[A-Za-z0-9._%+-]+%40[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi, '[REDACTED_EMAIL]')
}

function containsSensitiveSegment(segment: string): boolean {
  return (
    AURORA_SECRET_SEGMENT_PATTERN.test(segment)
    || /\b(Bearer|Basic)\s+/i.test(segment)
    || /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(segment)
    || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(segment)
  )
}

/**
 * Strips query strings and fragments completely and redacts any credential- or
 * email-like path segment so no query values, tokens, or emails reach logs.
 */
export function sanitizeRequestPath(rawPath: string): string {
  const withoutFragment = rawPath.split('#', 1)[0] ?? ''
  const withoutQuery = withoutFragment.split('?', 1)[0] ?? ''
  let pathname = withoutQuery
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(withoutQuery)) {
    try {
      pathname = new URL(withoutQuery).pathname
    } catch {
      return '/'
    }
  }
  pathname = pathname.replace(/[\u0000-\u001f\u007f]/g, '')
  if (!pathname.startsWith('/')) pathname = `/${pathname}`

  return pathname
    .split('/')
    .map((segment) => {
      if (!segment) return ''
      let decoded = segment
      try {
        decoded = decodeURIComponent(segment)
      } catch {
        // Keep raw segment if percent-encoding is malformed.
      }
      if (containsSensitiveSegment(decoded) || containsSensitiveSegment(segment)) return '[REDACTED]'
      return redactSensitiveText(segment)
    })
    .join('/')
}

/** Formats an API URL as scheme + host only (no userinfo, path, query, or fragment). */
export function sanitizeApiOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '[invalid URL]'
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return '[invalid URL]'
  }
}

function sanitizeDiagnosticValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const clean = redactSensitiveText(value).replace(/[\r\n]+/g, ' ')
    return clean.length > MAX_DIAGNOSTIC_STRING_LENGTH
      ? `${clean.slice(0, MAX_DIAGNOSTIC_STRING_LENGTH)}...`
      : clean
  }
  if (depth >= 2) return undefined
  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map((item) => sanitizeDiagnosticValue(item, depth + 1))
      .filter((item) => item !== undefined)
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue
      const sanitized = sanitizeDiagnosticValue(entry, depth + 1)
      if (sanitized !== undefined) output[key] = sanitized
    }
    return output
  }
  return undefined
}

export function sanitizeDiagnosticDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!details) return undefined
  const sanitized = sanitizeDiagnosticValue(details, 0)
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return undefined
  const record = sanitized as Record<string, unknown>
  return Object.keys(record).length > 0 ? record : undefined
}

export function buildMcpLogData(entry: DiagnosticLogEntry): Record<string, unknown> {
  const details = sanitizeDiagnosticDetails(entry.details)
  return {
    event: entry.event,
    message: redactSensitiveText(entry.message).replace(/[\r\n]+/g, ' '),
    ...(details ? { details } : {}),
  }
}

export function formatDebugRequestLine(event: HttpRequestDiagnostic): string {
  const safeMethod = /^[A-Za-z]+$/.test(event.method.trim()) ? event.method.trim().toUpperCase() : 'UNKNOWN'
  const safePath = sanitizeRequestPath(event.path)
  const safeStatus = typeof event.status === 'number'
    ? String(Math.trunc(event.status))
    : event.status === 'timeout' || event.status === 'network_error'
      ? event.status
      : 'error'
  const safeDuration = Number.isFinite(event.durationMs) && event.durationMs >= 0 ? Math.round(event.durationMs) : 0
  const safeRetries = Number.isFinite(event.retries) && event.retries >= 0 ? Math.trunc(event.retries) : 0
  const line = `[aurora-mcp] method=${safeMethod} path=${safePath} status=${safeStatus} duration_ms=${safeDuration} retries=${safeRetries}`
  return `${redactSensitiveText(line).replace(/[\r\n]+/g, ' ')}\n`
}

export function recordHttpRequestDiagnostic(
  event: HttpRequestDiagnostic,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isDebugLoggingEnabled(env)) return
  const line = formatDebugRequestLine(event)
  const store = diagnosticStorage.getStore()
  if (store?.debugWriter) {
    store.debugWriter(line)
    return
  }
  process.stderr.write(line)
}

export function emitDiagnosticLog(entry: DiagnosticLogEntry): void {
  const store = diagnosticStorage.getStore()
  if (!store?.onLog) return
  const sanitized: DiagnosticLogEntry = {
    level: entry.level,
    logger: entry.logger,
    event: entry.event,
    message: redactSensitiveText(entry.message).replace(/[\r\n]+/g, ' '),
    details: sanitizeDiagnosticDetails(entry.details),
  }
  try {
    const maybePromise = store.onLog(sanitized)
    if (maybePromise && typeof maybePromise.then === 'function') {
      store.pending.push(Promise.resolve(maybePromise).catch(() => undefined))
    }
  } catch {
    // Diagnostic sinks must never break normal request or tool execution.
  }
}

export async function withDiagnosticContext<T>(
  onLog: DiagnosticSink,
  fn: () => Promise<T>,
): Promise<T> {
  const parent = diagnosticStorage.getStore()
  const store: DiagnosticStore = {
    onLog,
    debugWriter: parent?.debugWriter,
    pending: [],
  }
  return diagnosticStorage.run(store, async () => {
    try {
      return await fn()
    } finally {
      if (store.pending.length > 0) {
        await Promise.allSettled(store.pending)
      }
    }
  })
}

export async function withDebugWriter<T>(
  debugWriter: (line: string) => void,
  fn: () => Promise<T>,
): Promise<T> {
  const parent = diagnosticStorage.getStore()
  const store: DiagnosticStore = {
    onLog: parent?.onLog,
    debugWriter,
    pending: parent?.pending ?? [],
  }
  return diagnosticStorage.run(store, fn)
}
