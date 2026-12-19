import {
  bearerAuthChallengeResponse,
  isJsonContentType,
  OAuthError,
  OAuthErrorCode,
  validateHostHeader,
  validateOriginHeader,
  verifyBearerToken,
  type AuthInfo,
  type OAuthProtectedResourceMetadata,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server'
import {
  createIsolatedAuroraClient,
  listGrantedWorkspaces,
  runWithIsolatedAuroraClient,
  type BackendClient,
} from './auroraClient.js'
import type { GrantedWorkspace } from './contracts.js'
import { AuroraApiError } from './errors.js'
import {
  isRemoteMcpScope,
  REMOTE_MCP_SCOPES,
  type RemoteHttpConfig,
  type RemoteMcpScope,
} from './remoteHttpConfig.js'
import { REMOTE_HTTP_DISABLED_TOOLS } from './server.js'
import { isToolEnabled, TOOL_TOOLSETS, type ToolSelection } from './toolSelection.js'

/** Maximum allowed lifetime for a short-lived exchanged `aur_mcp_client_` API credential (seconds). */
export const MAX_EXCHANGED_TOKEN_TTL_SECONDS = 3600

const BEARER_HEADER_PATTERN = /^Bearer ([\u0021-\u007E]{1,8192})$/i
const VISIBLE_ASCII_TOKEN_PATTERN = /^[\u0021-\u007E]{1,8192}$/
const CLIENT_CREDENTIAL_PREFIX = 'aur_mcp_client_'

export type AuthenticatedRemoteRequest = {
  authInfo: AuthInfo
  client: BackendClient
  grant: GrantedWorkspace
}

export type RemoteAuthResult =
  | { ok: true; value: AuthenticatedRemoteRequest }
  | { ok: false; response: Response }

export type RemoteOriginCheckResult =
  | { ok: true; allowedOrigin: string | null }
  | { ok: false; response: Response }

function jsonRpcForbiddenResponse(message: string): Response {
  return Response.json(
    {
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message,
      },
      id: null,
    },
    {
      status: 403,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )
}

function withNoStoreSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export function buildAuroraProtectedResourceMetadata(
  config: RemoteHttpConfig,
): OAuthProtectedResourceMetadata {
  return {
    resource: config.resourceUrl.href,
    authorization_servers: [config.issuer],
    scopes_supported: [...REMOTE_MCP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: config.resourceName,
  }
}

/**
 * Validate the request `Host` header against the canonical resource URL
 * authority (hostname + default-port-normalized port). Fails closed with 403.
 */
export function validateRemoteHost(
  request: Request,
  config: RemoteHttpConfig,
): Response | undefined {
  const hostHeader = request.headers.get('host')
  if (
    !hostHeader
    || hostHeader.trim() !== hostHeader
    || /[\u0000-\u0020\u007F,@/?#\\]/.test(hostHeader)
  ) {
    return jsonRpcForbiddenResponse('Invalid Host header')
  }

  const sdkCheck = validateHostHeader(hostHeader, [config.resourceUrl.hostname])
  if (!sdkCheck.ok) {
    return jsonRpcForbiddenResponse('Invalid Host header')
  }

  let parsed: URL
  try {
    parsed = new URL(`${config.resourceUrl.protocol}//${hostHeader}`)
  } catch {
    return jsonRpcForbiddenResponse('Invalid Host header')
  }

  if (
    parsed.username !== ''
    || parsed.password !== ''
    || parsed.pathname !== '/'
    || parsed.search !== ''
    || parsed.hash !== ''
    || parsed.host !== config.resourceUrl.host
  ) {
    return jsonRpcForbiddenResponse('Invalid Host header')
  }

  return undefined
}

/**
 * Validate the `Origin` header when present.
 * - Missing `Origin` passes (non-browser MCP clients do not send one).
 * - Present `Origin` (including empty string or `"null"`) fails closed unless
 *   its exact `scheme://hostname[:port]` matches `config.allowedOrigins`.
 */
export function validateRemoteOrigin(
  request: Request,
  config: RemoteHttpConfig,
): RemoteOriginCheckResult {
  if (!request.headers.has('origin')) {
    return { ok: true, allowedOrigin: null }
  }

  const rawOrigin = request.headers.get('origin')
  if (
    !rawOrigin
    || rawOrigin.trim() !== rawOrigin
    || rawOrigin.toLowerCase() === 'null'
    || /[\u0000-\u0020\u007F,@?#\\]/.test(rawOrigin)
  ) {
    return { ok: false, response: jsonRpcForbiddenResponse('Invalid Origin header') }
  }

  if (config.allowedOrigins.length === 0) {
    return { ok: false, response: jsonRpcForbiddenResponse('Origin is not allowed') }
  }

  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  } catch {
    return { ok: false, response: jsonRpcForbiddenResponse('Invalid Origin header') }
  }

  if (
    parsed.username !== ''
    || parsed.password !== ''
    || parsed.pathname !== '/'
    || parsed.search !== ''
    || parsed.hash !== ''
    || rawOrigin.endsWith('/')
  ) {
    return { ok: false, response: jsonRpcForbiddenResponse('Invalid Origin header') }
  }

  const allowedHostnames = [...new Set(config.allowedOrigins.map((origin) => new URL(origin).hostname))]
  const sdkCheck = validateOriginHeader(rawOrigin, allowedHostnames)
  if (!sdkCheck.ok) {
    return { ok: false, response: jsonRpcForbiddenResponse('Origin is not allowed') }
  }

  if (!config.allowedOrigins.includes(parsed.origin)) {
    return { ok: false, response: jsonRpcForbiddenResponse('Origin is not allowed') }
  }

  return { ok: true, allowedOrigin: parsed.origin }
}

function createCombinedAbortSignal(
  requestSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!requestSignal) {
    return { signal: timeoutSignal, cleanup: () => {} }
  }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([requestSignal, timeoutSignal]), cleanup: () => {} }
  }
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (requestSignal.aborted || timeoutSignal.aborted) {
    controller.abort()
    return { signal: controller.signal, cleanup: () => {} }
  }
  requestSignal.addEventListener('abort', onAbort, { once: true })
  timeoutSignal.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    cleanup: () => {
      requestSignal.removeEventListener('abort', onAbort)
      timeoutSignal.removeEventListener('abort', onAbort)
    },
  }
}

function parseExactExchangeScopes(raw: unknown): RemoteMcpScope[] {
  if (typeof raw !== 'string' || !raw || raw.trim() !== raw) {
    throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned invalid scopes')
  }
  const parts = raw.split(' ')
  const valid = new Set<RemoteMcpScope>()
  for (const part of parts) {
    if (!part || !isRemoteMcpScope(part)) {
      throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned an unsupported scope')
    }
    valid.add(part)
  }
  if (valid.size === 0) {
    throw new OAuthError(OAuthErrorCode.InvalidToken, 'Access token carries no valid scopes')
  }
  return REMOTE_MCP_SCOPES.filter((scope) => valid.has(scope))
}

async function readSafeOAuthErrorCode(response: Response): Promise<string | null> {
  if (!isJsonContentType(response.headers.get('content-type'))) return null
  try {
    const body = await response.json() as unknown
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const errorValue = (body as Record<string, unknown>)['error']
      if (typeof errorValue === 'string' && errorValue.trim()) {
        return errorValue.trim()
      }
    }
  } catch {
    // ignore malformed error payload
  }
  return null
}

/**
 * Exchange an incoming OAuth 2.1 Bearer access token directly with the
 * configured AuroraCloud issuer (`POST ${issuer}/oauth/mcp/exchange`) using
 * HTTP Basic resource-server credentials, verify the returned short-lived
 * `aur_mcp_client_` API credential, and confirm exactly one active grant.
 */
export async function authenticateRemoteMcpRequest(
  request: Request,
  config: RemoteHttpConfig,
  deps: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<RemoteAuthResult> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? (() => Date.now())
  const challengeOptions = { resourceMetadataUrl: config.resourceMetadataUrl }

  const rawAuthHeader = request.headers.get('authorization')
  if (!rawAuthHeader) {
    return {
      ok: false,
      response: withNoStoreSecurityHeaders(
        bearerAuthChallengeResponse(
          new OAuthError(OAuthErrorCode.InvalidToken, 'Missing Authorization header'),
          challengeOptions,
        ),
      ),
    }
  }

  if (rawAuthHeader.includes(',') || !BEARER_HEADER_PATTERN.test(rawAuthHeader)) {
    return {
      ok: false,
      response: withNoStoreSecurityHeaders(
        bearerAuthChallengeResponse(
          new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid Authorization header format'),
          challengeOptions,
        ),
      ),
    }
  }

  const state: {
    resolved: { client: BackendClient; grant: GrantedWorkspace } | null
    rateLimited: { retryAfter: string | null } | null
  } = {
    resolved: null,
    rateLimited: null,
  }

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(incomingToken: string): Promise<AuthInfo> {
      const basicAuth = Buffer.from(
        `${config.resourceServerId}:${config.resourceServerSecret}`,
        'utf8',
      ).toString('base64')
      const formBody = new URLSearchParams({
        token: incomingToken,
        resource: config.resourceUrl.href,
      }).toString()

      const { signal, cleanup } = createCombinedAbortSignal(request.signal, config.requestTimeoutMs)
      let response: Response
      try {
        response = await fetchImpl(config.exchangeUrl, {
          method: 'POST',
          headers: {
            authorization: `Basic ${basicAuth}`,
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body: formBody,
          redirect: 'manual',
          signal,
        })
      } catch {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange unavailable')
      } finally {
        cleanup()
      }

      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange redirected unexpectedly')
      }

      if (response.status === 429) {
        const rawRetryAfter = response.headers.get('retry-after')?.trim() ?? null
        const safeRetryAfter = rawRetryAfter && /^[\u0020-\u007E]{1,128}$/.test(rawRetryAfter)
          ? rawRetryAfter
          : null
        state.rateLimited = { retryAfter: safeRetryAfter }
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange rate limit exceeded')
      }

      if (response.status !== 200) {
        const errorCode = await readSafeOAuthErrorCode(response)
        if (response.status === 400 || response.status === 401 || response.status === 403) {
          if (errorCode === 'invalid_client' || errorCode === 'unauthorized_client') {
            throw new OAuthError(OAuthErrorCode.ServerError, 'Resource server authentication failed')
          }
          if (errorCode === 'insufficient_scope') {
            throw new OAuthError(OAuthErrorCode.InsufficientScope, 'Insufficient scope')
          }
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Access token is invalid, expired, or revoked')
        }
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange unavailable')
      }

      if (!isJsonContentType(response.headers.get('content-type'))) {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned a non-JSON response')
      }

      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned invalid JSON')
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned an invalid payload')
      }

      const record = payload as Record<string, unknown>
      const exchangedToken = record['access_token']
      const tokenType = record['token_type']
      const expiresIn = record['expires_in']
      const returnedResource = record['resource']
      const returnedScope = record['scope']

      if (tokenType !== 'Bearer') {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned an unsupported token type')
      }

      if (
        typeof exchangedToken !== 'string'
        || !VISIBLE_ASCII_TOKEN_PATTERN.test(exchangedToken)
        || !exchangedToken.startsWith(CLIENT_CREDENTIAL_PREFIX)
        || exchangedToken.length <= CLIENT_CREDENTIAL_PREFIX.length
        || exchangedToken === incomingToken
      ) {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Authorization exchange returned an invalid API credential')
      }

      if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Exchanged credential is expired')
      }
      if (expiresIn > MAX_EXCHANGED_TOKEN_TTL_SECONDS) {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Exchanged credential lifetime exceeds maximum bound')
      }

      if (typeof returnedResource !== 'string' || returnedResource !== config.resourceUrl.href) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token was not issued for this resource')
      }

      const exchangeScopes = parseExactExchangeScopes(returnedScope)

      const client = createIsolatedAuroraClient({
        apiUrl: config.apiBaseUrl,
        token: exchangedToken,
        timeoutMs: config.requestTimeoutMs,
        fetchImpl,
      })

      let grants: GrantedWorkspace[]
      try {
        grants = await runWithIsolatedAuroraClient(client, () => listGrantedWorkspaces())
      } catch (error) {
        if (error instanceof AuroraApiError && error.status === 429) {
          state.rateLimited = {
            retryAfter: error.retryAfterSeconds !== null ? String(error.retryAfterSeconds) : null,
          }
          throw new OAuthError(OAuthErrorCode.ServerError, 'Workspace grant lookup rate limit exceeded')
        }
        if (error instanceof AuroraApiError && (error.status === 401 || error.status === 403)) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Workspace grant is invalid, expired, or revoked')
        }
        throw new OAuthError(OAuthErrorCode.ServerError, 'Unable to verify active workspace grant')
      }

      if (grants.length === 0) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'No active workspace grant for token')
      }
      if (grants.length > 1) {
        throw new OAuthError(OAuthErrorCode.ServerError, 'Exchanged credential must represent exactly one workspace grant')
      }

      const liveGrant = grants[0]!
      const nowMs = now()
      let expiresAt = nowMs / 1000 + expiresIn
      if (liveGrant.expiresAt !== null) {
        const grantExpiryMs = Date.parse(liveGrant.expiresAt)
        if (!Number.isFinite(grantExpiryMs) || grantExpiryMs <= nowMs) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Workspace grant has expired')
        }
        expiresAt = Math.min(expiresAt, grantExpiryMs / 1000)
      }

      const liveScopeSet = new Set(liveGrant.scopes)
      const effectiveScopes = exchangeScopes.filter((scope) => liveScopeSet.has(scope))
      if (effectiveScopes.length === 0) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'No effective scopes remain on the active workspace grant')
      }

      const effectiveGrant: GrantedWorkspace = {
        ...liveGrant,
        scopes: effectiveScopes,
      }
      state.resolved = { client, grant: effectiveGrant }

      const clientIdRaw = record['client_id']
      const clientId = typeof clientIdRaw === 'string' && clientIdRaw.trim()
        ? clientIdRaw.trim()
        : config.resourceServerId

      return {
        // Never keep raw OAuth tokens or exchanged credentials on AuthInfo.
        token: '',
        clientId,
        scopes: effectiveScopes,
        expiresAt,
        resource: new URL(config.resourceUrl.href),
        resourceMetadataUrl: config.resourceMetadataUrl,
      }
    },
  }

  try {
    const authInfo = await verifyBearerToken(rawAuthHeader, {
      verifier,
      expectedResource: config.resourceUrl,
      resourceMetadataUrl: config.resourceMetadataUrl,
    })
    const resolved = state.resolved
    if (!resolved) {
      return {
        ok: false,
        response: withNoStoreSecurityHeaders(
          bearerAuthChallengeResponse(
            new OAuthError(OAuthErrorCode.ServerError, 'Authorization state unavailable'),
            challengeOptions,
          ),
        ),
      }
    }
    return { ok: true, value: { authInfo, client: resolved.client, grant: resolved.grant } }
  } catch (error) {
    if (state.rateLimited) {
      const headers: Record<string, string> = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      }
      if (state.rateLimited.retryAfter) headers['Retry-After'] = state.rateLimited.retryAfter
      return {
        ok: false,
        response: Response.json(
          {
            error: 'rate_limited',
            error_description: 'Too many requests. Retry after the indicated delay.',
          },
          { status: 429, headers },
        ),
      }
    }
    return {
      ok: false,
      response: withNoStoreSecurityHeaders(bearerAuthChallengeResponse(error, challengeOptions)),
    }
  }
}

function hasNonEmptyProperty(args: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(args, key) && args[key] !== undefined
}

/**
 * Explicit required-scope mapping for every catalog tool over remote HTTP.
 * Returns `null` when a tool name is unmapped so callers and tests can fail closed.
 */
export function lookupRequiredScopesForToolCall(
  name: string,
  rawArgs: unknown = {},
): readonly RemoteMcpScope[] | null {
  if (REMOTE_HTTP_DISABLED_TOOLS.has(name)) return []
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
    ? rawArgs as Record<string, unknown>
    : {}

  switch (name) {
    case 'list_workspaces':
    case 'get_mcp_tool_coverage':
    case 'get_mcp_workflow_recipes':
    case 'get_custom_database_recipes':
      return []

    case 'search_objects':
    case 'search':
    case 'list_objects':
    case 'list_recent':
    case 'wiki_recent':
    case 'wiki_health':
    case 'get_object':
    case 'list_workspace_members':
    case 'list_task_statuses':
    case 'get_project_context':
    case 'list_project_changes':
    case 'list_object_types':
    case 'plan_custom_database':
    case 'list_templates':
    case 'get_artifact_capabilities':
      return ['read:objects']

    case 'read_canvas':
    case 'wiki_get_page':
    case 'list_backlinks':
    case 'list_comments':
    case 'list_saved_views':
    case 'run_saved_view':
      return ['read:objects', 'read:content']

    case 'wiki_search':
    case 'wiki_related':
      return ['read:objects', 'search']

    case 'list_task_lists':
    case 'list_tasks':
    case 'get_task':
    case 'list_week_plan':
      return ['read:objects', 'read:tasks']

    case 'create_object':
    case 'update_object_title':
    case 'set_property':
    case 'delete_object':
    case 'restore_object':
    case 'update_object_type':
    case 'apply_custom_database_plan':
    case 'wiki_reindex':
      return ['read:objects', 'write:objects']

    case 'create_template': {
      const scopes: RemoteMcpScope[] = ['read:objects', 'write:objects']
      if (typeof args['body'] === 'string' && args['body'].length > 0) {
        scopes.push('write:content')
      }
      return scopes
    }

    case 'update_object': {
      const dryRun = args['dry_run'] === true
      const hasTitle = hasNonEmptyProperty(args, 'title')
      const hasContent = hasNonEmptyProperty(args, 'text') || hasNonEmptyProperty(args, 'content')
      const scopes: RemoteMcpScope[] = ['read:objects']
      if (dryRun) {
        if (hasContent) scopes.push('read:content')
        return scopes
      }
      if (hasTitle) scopes.push('write:objects')
      if (hasContent) scopes.push('read:content', 'write:content')
      return scopes
    }

    case 'set_content':
      return args['dry_run'] === true
        ? ['read:objects', 'read:content']
        : ['read:objects', 'read:content', 'write:content']

    case 'append_block':
    case 'append_to_daily_note':
      return ['read:objects', 'read:content', 'write:content']

    case 'create_artifact':
    case 'create_presentation':
    case 'create_canvas':
    case 'create_from_template':
      return ['read:objects', 'write:objects', 'write:content']

    case 'update_artifact':
    case 'update_presentation': {
      const scopes: RemoteMcpScope[] = ['read:objects', 'read:content', 'write:content']
      if (hasNonEmptyProperty(args, 'title')) scopes.push('write:objects')
      return scopes
    }

    case 'create_task':
      return ['read:objects', 'write:objects', 'write:tasks']

    case 'quick_add_task':
      return args['dry_run'] === true
        ? ['read:objects', 'read:tasks']
        : ['read:objects', 'read:tasks', 'write:objects', 'write:tasks']

    case 'create_tasks':
      return ['read:objects', 'read:tasks', 'write:objects', 'write:tasks']

    case 'update_task': {
      const scopes: RemoteMcpScope[] = ['read:objects', 'read:tasks', 'write:tasks']
      if (hasNonEmptyProperty(args, 'title')) scopes.push('write:objects')
      return scopes
    }

    case 'schedule_task_block':
      return ['read:objects', 'read:tasks', 'write:tasks', 'write:objects']

    default:
      return null
  }
}

export function requiredScopesForToolCall(
  name: string,
  rawArgs: unknown = {},
): readonly RemoteMcpScope[] {
  const mapped = lookupRequiredScopesForToolCall(name, rawArgs)
  // Fail closed for any unmapped tool name so a new tool can never bypass scope checks.
  return mapped ?? REMOTE_MCP_SCOPES
}

export function requiredScopesForMcpPayload(
  parsedBody: unknown,
  toolSelection?: ToolSelection,
): RemoteMcpScope[] {
  const messages = Array.isArray(parsedBody) ? parsedBody : [parsedBody]
  const required = new Set<RemoteMcpScope>()

  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue
    const record = message as Record<string, unknown>
    const method = record['method']
    const params = record['params']
    if (typeof method !== 'string' || !params || typeof params !== 'object' || Array.isArray(params)) {
      continue
    }
    const paramsRecord = params as Record<string, unknown>

    if (method === 'tools/call') {
      const name = paramsRecord['name']
      if (typeof name === 'string') {
        if (toolSelection && Object.hasOwn(TOOL_TOOLSETS, name) && !isToolEnabled(name, toolSelection)) {
          continue
        }
        for (const scope of requiredScopesForToolCall(name, paramsRecord['arguments'])) {
          required.add(scope)
        }
      }
      continue
    }

    if (method === 'resources/read') {
      const uri = paramsRecord['uri']
      if (typeof uri === 'string' && uri.startsWith('aurora://workspaces/')) {
        required.add('read:objects')
      }
    }
  }

  return REMOTE_MCP_SCOPES.filter((scope) => required.has(scope))
}

export function scopeChallengeForMcpPayload(
  parsedBody: unknown,
  authInfo: AuthInfo,
  config: RemoteHttpConfig,
): Response | undefined {
  const requiredScopes = requiredScopesForMcpPayload(parsedBody, config.toolSelection)
  if (requiredScopes.length === 0) return undefined
  const granted = new Set(authInfo.scopes)
  if (requiredScopes.every((scope) => granted.has(scope))) return undefined

  return withNoStoreSecurityHeaders(
    bearerAuthChallengeResponse(
      new OAuthError(OAuthErrorCode.InsufficientScope, 'Insufficient scope'),
      {
        requiredScopes,
        resourceMetadataUrl: config.resourceMetadataUrl,
      },
    ),
  )
}
