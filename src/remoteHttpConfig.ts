import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/server'
import { DEFAULT_TOOL_SELECTION, resolveToolSelection, type ToolSelection } from './toolSelection.js'

/**
 * Canonical AuroraCloud MCP grant scopes exposed over remote OAuth 2.1.
 * Legacy `tasks` is intentionally excluded — remote OAuth uses split
 * `read:tasks` and `write:tasks` scopes only.
 */
export const REMOTE_MCP_SCOPES = [
  'read:objects',
  'read:content',
  'write:objects',
  'write:content',
  'read:tasks',
  'write:tasks',
  'search',
] as const

export type RemoteMcpScope = (typeof REMOTE_MCP_SCOPES)[number]

const REMOTE_MCP_SCOPE_SET: ReadonlySet<string> = new Set(REMOTE_MCP_SCOPES)

export function isRemoteMcpScope(scope: string): scope is RemoteMcpScope {
  return REMOTE_MCP_SCOPE_SET.has(scope)
}

/**
 * Stdio/local environment variables that MUST NOT be configured on a remote
 * HTTP resource server process.
 */
export const FORBIDDEN_REMOTE_HTTP_ENV_VARS = [
  'AURORA_API_TOKEN',
  'AURORA_WORKSPACE_ID',
  'AURORA_API_EMAIL',
  'AURORA_API_PASSWORD',
  'AURORA_OBSIDIAN_VAULT_ROOT',
] as const

export const DEFAULT_REMOTE_HTTP_HOST = '127.0.0.1'
export const DEFAULT_REMOTE_HTTP_PORT = 8787
export const DEFAULT_REMOTE_HTTP_TIMEOUT_MS = 30_000
export const DEFAULT_REMOTE_HTTP_MAX_BODY_BYTES = 4 * 1024 * 1024
export const MAX_REMOTE_HTTP_BODY_BYTES = 16 * 1024 * 1024
export const DEFAULT_REMOTE_RESOURCE_NAME = 'Aurora MCP'

export class RemoteHttpConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteHttpConfigError'
  }
}

export type RemoteHttpConfigInput = {
  apiUrl: string
  resourceUrl: string
  resourceServerId: string
  resourceServerSecret: string
  allowedOrigins?: readonly string[]
  allowInsecureLoopbackHttp?: boolean
  bindHost?: string
  bindPort?: number
  requestTimeoutMs?: number
  maxRequestBodySize?: number
  resourceName?: string
  toolSelection?: ToolSelection
}

export type RemoteHttpConfig = {
  /** AuroraCloud API base URL (scheme + host + optional non-default port, no trailing slash). */
  readonly apiBaseUrl: string
  /** OAuth 2.1 Authorization Server issuer — strictly the configured AURORA_API_URL origin. */
  readonly issuer: string
  /** Direct issuer token-exchange endpoint (`${issuer}/oauth/mcp/exchange`). */
  readonly exchangeUrl: URL
  /** Explicit canonical RFC 8707 resource URL ending in `/mcp`. */
  readonly resourceUrl: URL
  /** Canonical RFC 9728 Protected Resource Metadata URL. */
  readonly resourceMetadataUrl: string
  /** Canonical RFC 9728 Protected Resource Metadata pathname. */
  readonly resourceMetadataPath: string
  /** Registered resource-server identifier sent via HTTP Basic to `/oauth/mcp/exchange`. */
  readonly resourceServerId: string
  /** Registered resource-server secret sent via HTTP Basic to `/oauth/mcp/exchange`. */
  readonly resourceServerSecret: string
  /** Exact allowlisted browser origins (`scheme://host[:port]`). Empty by default (fail closed). */
  readonly allowedOrigins: readonly string[]
  /** Whether loopback `http://` URLs are explicitly enabled for local development only. */
  readonly allowInsecureLoopbackHttp: boolean
  readonly bindHost: string
  readonly bindPort: number
  readonly requestTimeoutMs: number
  readonly maxRequestBodySize: number
  readonly resourceName: string
  readonly toolSelection: ToolSelection
}

export function isLoopbackUrlHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]'
}

export function isLoopbackBindHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1'
}

function hasControlOrWhitespace(value: string): boolean {
  return /[\u0000-\u0020\u007F]/.test(value)
}

function parseStrictUrl(raw: string, label: string): URL {
  const trimmed = raw.trim()
  if (!trimmed || hasControlOrWhitespace(trimmed) || trimmed.includes('\\')) {
    throw new RemoteHttpConfigError(`${label} must be a valid URL without whitespace or backslashes`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new RemoteHttpConfigError(`${label} must be a valid URL`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new RemoteHttpConfigError(`${label} must not embed credentials`)
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new RemoteHttpConfigError(`${label} must not include a query string or fragment`)
  }
  return parsed
}

function assertAllowedScheme(url: URL, label: string, allowInsecureLoopbackHttp: boolean): void {
  if (url.protocol === 'https:') return
  if (url.protocol === 'http:') {
    if (!allowInsecureLoopbackHttp) {
      throw new RemoteHttpConfigError(
        `${label} must use https:// (loopback http:// requires explicit development opt-in)`,
      )
    }
    if (!isLoopbackUrlHostname(url.hostname)) {
      throw new RemoteHttpConfigError(
        `${label} may use http:// only for loopback hosts (localhost, 127.0.0.1, or [::1])`,
      )
    }
    return
  }
  throw new RemoteHttpConfigError(`${label} must use https://`)
}

function parseCanonicalResourceUrl(raw: string, allowInsecureLoopbackHttp: boolean): URL {
  const trimmed = raw.trim()
  const parsed = parseStrictUrl(trimmed, 'AURORA_MCP_RESOURCE_URL')
  assertAllowedScheme(parsed, 'AURORA_MCP_RESOURCE_URL', allowInsecureLoopbackHttp)

  if (trimmed.endsWith('/')) {
    throw new RemoteHttpConfigError('AURORA_MCP_RESOURCE_URL must end with /mcp without a trailing slash')
  }
  if (parsed.pathname.includes('//')) {
    throw new RemoteHttpConfigError('AURORA_MCP_RESOURCE_URL must not contain empty path segments')
  }
  if (parsed.pathname !== '/mcp' && !parsed.pathname.endsWith('/mcp')) {
    throw new RemoteHttpConfigError('AURORA_MCP_RESOURCE_URL path must end with /mcp')
  }

  // Reject dot-segments that URL parsing silently normalized away.
  const schemeEnd = trimmed.indexOf('://')
  const pathStart = trimmed.indexOf('/', schemeEnd + 3)
  const rawPath = pathStart === -1 ? '' : trimmed.slice(pathStart)
  if (rawPath !== parsed.pathname) {
    throw new RemoteHttpConfigError('AURORA_MCP_RESOURCE_URL must already be in canonical path form ending with /mcp')
  }

  return parsed
}

function parseCanonicalApiUrl(raw: string, allowInsecureLoopbackHttp: boolean): { apiBaseUrl: string; issuer: string; exchangeUrl: URL } {
  const trimmed = raw.trim()
  const parsed = parseStrictUrl(trimmed, 'AURORA_API_URL')
  assertAllowedScheme(parsed, 'AURORA_API_URL', allowInsecureLoopbackHttp)
  if (parsed.pathname !== '/') {
    throw new RemoteHttpConfigError('AURORA_API_URL must be an origin URL without a path prefix in remote HTTP mode')
  }
  const issuer = parsed.origin
  return {
    apiBaseUrl: issuer,
    issuer,
    exchangeUrl: new URL('/oauth/mcp/exchange', `${issuer}/`),
  }
}

function parseAllowedOrigins(
  origins: readonly string[] | undefined,
  allowInsecureLoopbackHttp: boolean,
): readonly string[] {
  if (!origins || origins.length === 0) return []
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const entry of origins) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    if (trimmed === '*' || trimmed.toLowerCase() === 'null') {
      throw new RemoteHttpConfigError('AURORA_MCP_ALLOWED_ORIGINS must list explicit origins, never * or null')
    }
    const parsed = parseStrictUrl(trimmed, 'AURORA_MCP_ALLOWED_ORIGINS entry')
    assertAllowedScheme(parsed, 'AURORA_MCP_ALLOWED_ORIGINS entry', allowInsecureLoopbackHttp)
    if (parsed.pathname !== '/' || trimmed.endsWith('/')) {
      throw new RemoteHttpConfigError('AURORA_MCP_ALLOWED_ORIGINS entries must be exact origins without a path or trailing slash')
    }
    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin)
      normalized.push(parsed.origin)
    }
  }
  return normalized
}

function parseResourceServerId(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 256) {
    throw new RemoteHttpConfigError('AURORA_MCP_OAUTH_RESOURCE_SERVER_ID is required')
  }
  if (trimmed !== raw || !/^[\u0021-\u0039\u003B-\u007E]+$/.test(trimmed)) {
    throw new RemoteHttpConfigError(
      'AURORA_MCP_OAUTH_RESOURCE_SERVER_ID must contain only printable ASCII characters without spaces or ":"',
    )
  }
  return trimmed
}

function parseResourceServerSecret(raw: string): string {
  if (!raw || raw.length > 1024 || raw.trim() !== raw || !/^[\u0020-\u007E]+$/.test(raw)) {
    throw new RemoteHttpConfigError(
      'AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET is required and must contain printable ASCII without leading/trailing whitespace',
    )
  }
  return raw
}

function parseBindHost(raw: string | undefined): string {
  const host = (raw ?? DEFAULT_REMOTE_HTTP_HOST).trim()
  if (!host || hasControlOrWhitespace(host)) {
    throw new RemoteHttpConfigError('AURORA_MCP_HTTP_HOST must be a valid host or IP address')
  }
  return host
}

function parseBindPort(port: number | undefined, allowEphemeralZero: boolean): number {
  const value = port ?? DEFAULT_REMOTE_HTTP_PORT
  const min = allowEphemeralZero ? 0 : 1
  if (!Number.isInteger(value) || value < min || value > 65_535) {
    throw new RemoteHttpConfigError(`AURORA_MCP_HTTP_PORT must be an integer between ${min} and 65535`)
  }
  return value
}

function parsePositiveInteger(value: number | undefined, defaultValue: number, min: number, max: number, label: string): number {
  const resolved = value ?? defaultValue
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
    throw new RemoteHttpConfigError(`${label} must be an integer between ${min} and ${max}`)
  }
  return resolved
}

export function normalizeRemoteHttpConfig(
  input: RemoteHttpConfigInput,
  options: { allowEphemeralPort?: boolean } = {},
): RemoteHttpConfig {
  const allowInsecureLoopbackHttp = input.allowInsecureLoopbackHttp === true
  const bindHost = parseBindHost(input.bindHost)
  const bindPort = parseBindPort(input.bindPort, options.allowEphemeralPort === true)
  const resourceUrl = parseCanonicalResourceUrl(input.resourceUrl, allowInsecureLoopbackHttp)
  const { apiBaseUrl, issuer, exchangeUrl } = parseCanonicalApiUrl(input.apiUrl, allowInsecureLoopbackHttp)

  if (resourceUrl.protocol === 'http:' && !isLoopbackBindHost(bindHost)) {
    throw new RemoteHttpConfigError(
      'Loopback HTTP development mode requires AURORA_MCP_HTTP_HOST to bind to loopback (127.0.0.1, localhost, or ::1)',
    )
  }

  const resourceServerId = parseResourceServerId(input.resourceServerId)
  const resourceServerSecret = parseResourceServerSecret(input.resourceServerSecret)
  const allowedOrigins = parseAllowedOrigins(input.allowedOrigins, allowInsecureLoopbackHttp)
  const requestTimeoutMs = parsePositiveInteger(
    input.requestTimeoutMs,
    DEFAULT_REMOTE_HTTP_TIMEOUT_MS,
    50,
    120_000,
    'AURORA_REQUEST_TIMEOUT_MS',
  )
  const maxRequestBodySize = parsePositiveInteger(
    input.maxRequestBodySize,
    DEFAULT_REMOTE_HTTP_MAX_BODY_BYTES,
    1024,
    MAX_REMOTE_HTTP_BODY_BYTES,
    'AURORA_MCP_MAX_BODY_BYTES',
  )
  const resourceName = (input.resourceName ?? DEFAULT_REMOTE_RESOURCE_NAME).trim() || DEFAULT_REMOTE_RESOURCE_NAME
  const toolSelection = input.toolSelection ?? DEFAULT_TOOL_SELECTION

  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resourceUrl)
  const resourceMetadataPath = new URL(resourceMetadataUrl).pathname

  return {
    apiBaseUrl,
    issuer,
    exchangeUrl,
    resourceUrl,
    resourceMetadataUrl,
    resourceMetadataPath,
    resourceServerId,
    resourceServerSecret,
    allowedOrigins,
    allowInsecureLoopbackHttp,
    bindHost,
    bindPort,
    requestTimeoutMs,
    maxRequestBodySize,
    resourceName,
    toolSelection,
  }
}

function parseStrictBooleanEnv(raw: string | undefined, name: string): boolean {
  if (raw === undefined || raw.trim() === '') return false
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  throw new RemoteHttpConfigError(`${name} must be "true" or "false"`)
}

function parseOptionalIntEnv(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  if (!/^\d+$/.test(raw.trim())) {
    throw new RemoteHttpConfigError(`${name} must be a positive integer`)
  }
  return Number.parseInt(raw.trim(), 10)
}

/**
 * Parse and validate remote HTTP resource-server configuration from process
 * environment variables. Fails closed when remote HTTP is not explicitly
 * opted in or when forbidden stdio/local credential variables are present.
 */
export function resolveRemoteHttpConfig(
  env: Record<string, string | undefined> = process.env,
): RemoteHttpConfig {
  const enabled = parseStrictBooleanEnv(env['AURORA_MCP_HTTP_ENABLED'], 'AURORA_MCP_HTTP_ENABLED')
  if (!enabled) {
    throw new RemoteHttpConfigError(
      'Remote Streamable HTTP transport is disabled by default; set AURORA_MCP_HTTP_ENABLED=true to opt in.',
    )
  }

  const forbiddenPresent = FORBIDDEN_REMOTE_HTTP_ENV_VARS.filter((name) => {
    const value = env[name]
    return typeof value === 'string' && value.trim().length > 0
  })
  if (forbiddenPresent.length > 0) {
    throw new RemoteHttpConfigError(
      `Remote HTTP mode cannot run with local/stdio variables set (${forbiddenPresent.join(', ')}). Remove them and configure OAuth resource-server credentials instead.`,
    )
  }

  const allowInsecureLoopbackHttp = parseStrictBooleanEnv(
    env['AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP'],
    'AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP',
  )
  const rawOrigins = env['AURORA_MCP_ALLOWED_ORIGINS']?.trim()
  const allowedOrigins = rawOrigins
    ? rawOrigins.split(',').map((entry) => entry.trim())
    : []

  let toolSelection: ToolSelection
  try {
    toolSelection = resolveToolSelection(env)
  } catch (error) {
    throw new RemoteHttpConfigError(
      error instanceof Error ? error.message : 'Invalid Aurora MCP tool selection configuration.',
    )
  }

  return normalizeRemoteHttpConfig({
    apiUrl: env['AURORA_API_URL'] ?? '',
    resourceUrl: env['AURORA_MCP_RESOURCE_URL'] ?? '',
    resourceServerId: env['AURORA_MCP_OAUTH_RESOURCE_SERVER_ID'] ?? '',
    resourceServerSecret: env['AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET'] ?? '',
    allowedOrigins,
    allowInsecureLoopbackHttp,
    bindHost: env['AURORA_MCP_HTTP_HOST'],
    bindPort: parseOptionalIntEnv(env['AURORA_MCP_HTTP_PORT'], 'AURORA_MCP_HTTP_PORT'),
    requestTimeoutMs: parseOptionalIntEnv(env['AURORA_REQUEST_TIMEOUT_MS'], 'AURORA_REQUEST_TIMEOUT_MS'),
    maxRequestBodySize: parseOptionalIntEnv(env['AURORA_MCP_MAX_BODY_BYTES'], 'AURORA_MCP_MAX_BODY_BYTES'),
    resourceName: env['AURORA_MCP_RESOURCE_NAME'],
    toolSelection,
  })
}
