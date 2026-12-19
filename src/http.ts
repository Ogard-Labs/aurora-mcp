#!/usr/bin/env node
/**
 * Opt-in stateless Streamable HTTP MCP resource server (MCP 2026-07-28).
 *
 * Disabled by default. Used identically for both Aurora-hosted and self-hosted
 * remote MCP deployments when explicitly enabled via `aurora-mcp serve --http`
 * (or `node dist/http.js`) with `AURORA_MCP_HTTP_ENABLED=true`.
 *
 * SECURITY:
 *   - Validates Host against the explicit canonical resource URL authority.
 *   - Fails closed on browser Origin headers unless explicitly allowlisted.
 *   - Serves RFC 9728 Protected Resource Metadata only (AuroraCloud is the AS).
 *   - Exchanges each Bearer token directly with `${AURORA_API_URL}/oauth/mcp/exchange`
 *     using HTTP Basic resource-server credentials without following redirects.
 *   - Uses only the returned short-lived distinct `aur_mcp_client_` credential
 *     for one active workspace grant inside per-request isolated AsyncLocalStorage.
 *   - Disables local Obsidian vault tools, prompts, disk persistence, and ambient tokens.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync } from 'node:fs'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as NodeHttpServer,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bearerAuthChallengeResponse,
  createMcpHandler,
  isJsonContentType,
  OAuthError,
  OAuthErrorCode,
  readRequestBody,
} from '@modelcontextprotocol/server'
import {
  runWithIsolatedAuroraClient,
  runWithoutAmbientAuroraClient,
} from './auroraClient.js'
import type { AuroraConnectionContext } from './contracts.js'
import { runWithCustomDatabasePlanIsolation } from './customDatabasePlans.js'
import {
  authenticateRemoteMcpRequest,
  buildAuroraProtectedResourceMetadata,
  scopeChallengeForMcpPayload,
  validateRemoteHost,
  validateRemoteOrigin,
} from './remoteHttpAuth.js'
import {
  normalizeRemoteHttpConfig,
  RemoteHttpConfigError,
  resolveRemoteHttpConfig,
  type RemoteHttpConfig,
  type RemoteHttpConfigInput,
} from './remoteHttpConfig.js'
import { createAuroraMcpServer } from './server.js'

export type RemoteMcpHttpDependencies = {
  fetchImpl?: typeof fetch
  now?: () => number
  onError?: (error: Error) => void
}

export type RemoteMcpHttpHandler = {
  readonly config: RemoteHttpConfig
  fetch(request: Request): Promise<Response>
  close(): Promise<void>
}

export type RunningRemoteMcpHttpServer = {
  readonly config: RemoteHttpConfig
  readonly server: NodeHttpServer
  readonly handler: RemoteMcpHttpHandler
  readonly host: string
  readonly port: number
  close(): Promise<void>
}

function isNormalizedConfig(
  input: RemoteHttpConfig | RemoteHttpConfigInput,
): input is RemoteHttpConfig {
  return input.resourceUrl instanceof URL
}

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(
    {
      jsonrpc: '2.0',
      error: { code, message },
      id: null,
    },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
      },
    },
  )
}

function jsonErrorResponse(
  status: number,
  error: string,
  errorDescription: string,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(
    {
      error,
      error_description: errorDescription,
    },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
      },
    },
  )
}

function appendVaryHeader(headers: Headers, value: string): void {
  const existing = headers.get('vary')
  if (!existing) {
    headers.set('Vary', value)
    return
  }
  const tokens = existing.split(',').map((token) => token.trim().toLowerCase())
  if (!tokens.includes(value.toLowerCase())) {
    headers.set('Vary', `${existing}, ${value}`)
  }
}

function applyResponseSecurityAndCorsHeaders(
  response: Response,
  allowedOrigin: string | null,
  cacheControl: 'no-store' | 'metadata',
): Response {
  const headers = new Headers(response.headers)
  headers.set('X-Content-Type-Options', 'nosniff')
  appendVaryHeader(headers, 'Origin')

  if (cacheControl === 'metadata') {
    headers.set('Cache-Control', 'public, max-age=300')
  } else {
    const contentType = headers.get('content-type') ?? ''
    if (contentType.toLowerCase().includes('text/event-stream')) {
      headers.set('Cache-Control', 'no-store, no-cache, no-transform')
    } else {
      headers.set('Cache-Control', 'no-store')
    }
  }

  if (allowedOrigin !== null) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin)
    headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate, MCP-Protocol-Version')
  } else {
    headers.delete('Access-Control-Allow-Origin')
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function corsPreflightResponse(
  allowedOrigin: string,
  allowedMethods: string,
  allowedHeaders: string,
): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': allowedOrigin,
      'Access-Control-Allow-Methods': allowedMethods,
      'Access-Control-Allow-Headers': allowedHeaders,
      'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
    },
  })
}

/**
 * Create a Web-standard fetch handler implementing Aurora's stateless
 * Streamable HTTP MCP resource server (MCP 2026-07-28 + stateless legacy fallback).
 */
export function createRemoteMcpHttpHandler(
  input: RemoteHttpConfig | RemoteHttpConfigInput,
  deps: RemoteMcpHttpDependencies = {},
): RemoteMcpHttpHandler {
  const config = isNormalizedConfig(input)
    ? input
    : normalizeRemoteHttpConfig(input, { allowEphemeralPort: true })

  const requestContextStorage = new AsyncLocalStorage<AuroraConnectionContext>()
  const metadata = buildAuroraProtectedResourceMetadata(config)

  const mcpHandler = createMcpHandler(
    () => {
      const connectionContext = requestContextStorage.getStore()
      if (!connectionContext) {
        throw new Error('Missing authenticated Aurora connection context')
      }
      return createAuroraMcpServer(connectionContext, {
        remoteHttp: true,
        toolSelection: config.toolSelection,
      })
    },
    {
      legacy: 'stateless',
      responseMode: 'auto',
      maxRequestBodySize: config.maxRequestBodySize,
      onerror: deps.onError,
    },
  )

  const handleRequest = async (request: Request): Promise<Response> => {
    let pathname: string
    try {
      pathname = new URL(request.url).pathname
    } catch {
      return jsonErrorResponse(400, 'invalid_request', 'Invalid request URL')
    }

    const hostRejection = validateRemoteHost(request, config)
    if (hostRejection) return hostRejection

    const originCheck = validateRemoteOrigin(request, config)
    if (!originCheck.ok) return originCheck.response
    const { allowedOrigin } = originCheck

    const method = request.method.toUpperCase()

    // 1. RFC 9728 Protected Resource Metadata (Resource Server only)
    // Serve canonical path-inserted PRM plus root fallback when resource pathname is `/mcp`.
    const isProtectedResourceMetadataPath =
      pathname === config.resourceMetadataPath
      || (config.resourceUrl.pathname === '/mcp' && pathname === '/.well-known/oauth-protected-resource')
    if (isProtectedResourceMetadataPath) {
      if (method === 'OPTIONS') {
        if (allowedOrigin !== null) {
          return corsPreflightResponse(allowedOrigin, 'GET, HEAD, OPTIONS', 'MCP-Protocol-Version')
        }
        return applyResponseSecurityAndCorsHeaders(
          jsonErrorResponse(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET, HEAD, OPTIONS' }),
          null,
          'no-store',
        )
      }
      if (method !== 'GET' && method !== 'HEAD') {
        return applyResponseSecurityAndCorsHeaders(
          jsonErrorResponse(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET, HEAD, OPTIONS' }),
          allowedOrigin,
          'no-store',
        )
      }
      const jsonBody = method === 'HEAD' ? null : JSON.stringify(metadata)
      return applyResponseSecurityAndCorsHeaders(
        new Response(jsonBody, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
        allowedOrigin,
        'metadata',
      )
    }

    // 2. Canonical MCP Streamable HTTP endpoint
    if (pathname === config.resourceUrl.pathname) {
      if (method === 'OPTIONS') {
        if (allowedOrigin !== null) {
          return corsPreflightResponse(
            allowedOrigin,
            'POST, OPTIONS',
            'Authorization, Content-Type, Accept, MCP-Protocol-Version',
          )
        }
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(405, -32000, 'Method not allowed.', { Allow: 'POST, OPTIONS' }),
          null,
          'no-store',
        )
      }

      const auth = await authenticateRemoteMcpRequest(request, config, {
        fetchImpl: deps.fetchImpl,
        now: deps.now,
      })
      if (!auth.ok) {
        return applyResponseSecurityAndCorsHeaders(auth.response, allowedOrigin, 'no-store')
      }

      if (method !== 'POST') {
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(405, -32000, 'Method not allowed.', { Allow: 'POST' }),
          allowedOrigin,
          'no-store',
        )
      }

      if (!isJsonContentType(request.headers.get('content-type'))) {
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(415, -32000, 'Unsupported Media Type: Content-Type must be application/json'),
          allowedOrigin,
          'no-store',
        )
      }

      let bodyRead: Awaited<ReturnType<typeof readRequestBody>>
      try {
        bodyRead = await readRequestBody(request, config.maxRequestBodySize)
      } catch {
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(400, -32700, 'Parse error: the request body could not be read'),
          allowedOrigin,
          'no-store',
        )
      }

      if (bodyRead.tooLarge) {
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(
            413,
            -32000,
            `Payload Too Large: Request body must not exceed ${config.maxRequestBodySize} bytes`,
          ),
          allowedOrigin,
          'no-store',
        )
      }

      let parsedBody: unknown
      if (bodyRead.text.length === 0) {
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(400, -32700, 'Parse error: the request body is not valid JSON'),
          allowedOrigin,
          'no-store',
        )
      }
      try {
        parsedBody = JSON.parse(bodyRead.text)
      } catch {
        return applyResponseSecurityAndCorsHeaders(
          jsonRpcErrorResponse(400, -32700, 'Parse error: the request body is not valid JSON'),
          allowedOrigin,
          'no-store',
        )
      }

      const scopeChallenge = scopeChallengeForMcpPayload(parsedBody, auth.value.authInfo, config)
      if (scopeChallenge) {
        return applyResponseSecurityAndCorsHeaders(scopeChallenge, allowedOrigin, 'no-store')
      }

      const connectionContext: AuroraConnectionContext = {
        kind: 'client',
        workspaces: [auth.value.grant],
      }

      const planPrincipalKey = `${auth.value.authInfo.clientId}:${auth.value.grant.grantId}`
      const response = await runWithIsolatedAuroraClient(auth.value.client, () =>
        runWithCustomDatabasePlanIsolation(planPrincipalKey, () =>
          requestContextStorage.run(connectionContext, () =>
            mcpHandler.fetch(request, {
              authInfo: auth.value.authInfo,
              parsedBody,
            }),
          ),
        ),
      )

      return applyResponseSecurityAndCorsHeaders(response, allowedOrigin, 'no-store')
    }

    // 3. Unknown paths (including /.well-known/oauth-authorization-server)
    return applyResponseSecurityAndCorsHeaders(
      jsonErrorResponse(404, 'not_found', 'Not found'),
      allowedOrigin,
      'no-store',
    )
  }

  return {
    config,
    fetch(request: Request): Promise<Response> {
      return runWithoutAmbientAuroraClient(() => handleRequest(request))
    },
    close(): Promise<void> {
      return mcpHandler.close()
    },
  }
}

function countRawHeader(rawHeaders: readonly string[], targetLower: string): number {
  let count = 0
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === targetLower) count += 1
  }
  return count
}

async function readNodeRequestBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ tooLarge: true } | { tooLarge: false; bytes: Uint8Array<ArrayBuffer> }> {
  const rawContentLength = req.headers['content-length']
  if (typeof rawContentLength === 'string' && rawContentLength.trim() !== '') {
    const declared = Number(rawContentLength.trim())
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { tooLarge: true }
    }
  }

  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buffer.byteLength
    if (totalBytes > maxBytes) {
      return { tooLarge: true }
    }
    chunks.push(buffer)
  }

  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { tooLarge: false, bytes }
}

async function writeWebResponseToNode(
  response: Response,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })

  if (!response.body || req.method?.toUpperCase() === 'HEAD') {
    if (!res.writableEnded) res.end()
    return
  }

  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.destroyed || res.writableEnded) {
        await reader.cancel().catch(() => {})
        break
      }
      if (value && value.byteLength > 0) {
        const canContinue = res.write(value)
        if (!canContinue) {
          await new Promise<void>((resolve) => {
            const onDone = () => {
              res.off('drain', onDone)
              res.off('close', onDone)
              res.off('error', onDone)
              resolve()
            }
            res.once('drain', onDone)
            res.once('close', onDone)
            res.once('error', onDone)
          })
        }
      }
    }
  } finally {
    reader.releaseLock()
    if (!res.writableEnded) res.end()
  }
}

export function createRemoteMcpNodeServer(
  input: RemoteHttpConfig | RemoteHttpConfigInput,
  deps: RemoteMcpHttpDependencies = {},
): { server: NodeHttpServer; handler: RemoteMcpHttpHandler; config: RemoteHttpConfig } {
  const handler = createRemoteMcpHttpHandler(input, deps)
  const { config } = handler

  const server = createHttpServer((req, res) => {
    void (async () => {
      const abortController = new AbortController()
      const onDisconnect = () => {
        if (!res.writableEnded) abortController.abort()
      }
      res.on('close', onDisconnect)
      req.on('aborted', onDisconnect)

      try {
        // Reject ambiguous duplicate security-sensitive headers before parsing.
        if (countRawHeader(req.rawHeaders, 'host') !== 1) {
          await writeWebResponseToNode(jsonRpcErrorResponse(403, -32000, 'Invalid Host header'), req, res)
          return
        }
        if (countRawHeader(req.rawHeaders, 'origin') > 1) {
          await writeWebResponseToNode(jsonRpcErrorResponse(403, -32000, 'Invalid Origin header'), req, res)
          return
        }
        if (countRawHeader(req.rawHeaders, 'authorization') > 1) {
          const duplicateAuth = bearerAuthChallengeResponse(
            new OAuthError(OAuthErrorCode.InvalidToken, 'Duplicate Authorization header'),
            { resourceMetadataUrl: config.resourceMetadataUrl },
          )
          await writeWebResponseToNode(
            applyResponseSecurityAndCorsHeaders(duplicateAuth, null, 'no-store'),
            req,
            res,
          )
          return
        }

        const rawTarget = req.url ?? ''
        if (!rawTarget.startsWith('/') || rawTarget.startsWith('//')) {
          await writeWebResponseToNode(
            jsonErrorResponse(400, 'invalid_request', 'Invalid request target'),
            req,
            res,
          )
          return
        }

        const requestUrl = new URL(rawTarget, config.resourceUrl.origin)
        const headers = new Headers()
        for (let index = 0; index < req.rawHeaders.length; index += 2) {
          const name = req.rawHeaders[index]
          const value = req.rawHeaders[index + 1]
          if (name && value !== undefined) {
            try {
              headers.append(name, value)
            } catch {
              // ignore malformed header names
            }
          }
        }

        const method = (req.method ?? 'GET').toUpperCase()
        const headerOnlyRequest = new Request(requestUrl, {
          method: 'GET',
          headers,
        })
        const earlyHostRejection = validateRemoteHost(headerOnlyRequest, config)
        if (earlyHostRejection) {
          await writeWebResponseToNode(earlyHostRejection, req, res)
          return
        }
        const earlyOriginCheck = validateRemoteOrigin(headerOnlyRequest, config)
        if (!earlyOriginCheck.ok) {
          await writeWebResponseToNode(earlyOriginCheck.response, req, res)
          return
        }

        let body: Uint8Array<ArrayBuffer> | undefined
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
          const read = await readNodeRequestBody(req, config.maxRequestBodySize)
          if (read.tooLarge) {
            await writeWebResponseToNode(
              jsonRpcErrorResponse(
                413,
                -32000,
                `Payload Too Large: Request body must not exceed ${config.maxRequestBodySize} bytes`,
              ),
              req,
              res,
            )
            return
          }
          if (read.bytes.byteLength > 0) body = read.bytes
        }

        const webRequest = new Request(requestUrl, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: abortController.signal,
        })

        const webResponse = await handler.fetch(webRequest)
        await writeWebResponseToNode(webResponse, req, res)
      } catch {
        if (!res.headersSent) {
          await writeWebResponseToNode(
            jsonRpcErrorResponse(500, -32603, 'Internal server error'),
            req,
            res,
          ).catch(() => {})
        } else if (!res.writableEnded) {
          res.end()
        }
      } finally {
        res.off('close', onDisconnect)
        req.off('aborted', onDisconnect)
      }
    })()
  })

  server.keepAliveTimeout = 5_000
  server.headersTimeout = 15_000
  server.requestTimeout = Math.max(config.requestTimeoutMs + 5_000, 35_000)

  return { server, handler, config }
}

export async function startRemoteMcpHttpServer(
  input: RemoteHttpConfig | RemoteHttpConfigInput,
  deps: RemoteMcpHttpDependencies = {},
): Promise<RunningRemoteMcpHttpServer> {
  const { server, handler, config } = createRemoteMcpNodeServer(input, deps)

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(config.bindPort, config.bindHost)
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    await handler.close().catch(() => {})
    server.close()
    throw new Error('Unable to determine bound HTTP server address')
  }

  const bound = address as AddressInfo
  return {
    config,
    server,
    handler,
    host: bound.address,
    port: bound.port,
    async close(): Promise<void> {
      await handler.close()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeIdleConnections()
      })
    },
  }
}

export async function startRemoteMcpHttpServerFromEnv(
  env: Record<string, string | undefined> = process.env,
): Promise<RunningRemoteMcpHttpServer> {
  let config: RemoteHttpConfig
  try {
    config = resolveRemoteHttpConfig(env)
  } catch (error) {
    const message = error instanceof RemoteHttpConfigError
      ? error.message
      : 'Invalid remote HTTP MCP configuration.'
    process.stderr.write(`Aurora MCP remote HTTP startup failed: ${message}\n`)
    process.exit(1)
  }

  const running = await startRemoteMcpHttpServer(config)
  process.stderr.write(
    `Aurora MCP remote HTTP resource server running on ${running.host}:${running.port} (resource ${config.resourceUrl.href}).\n`,
  )

  const shutdown = () => {
    void running.close().finally(() => {
      process.exit(0)
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  return running
}

function isDirectExecution(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url)
  }
}

if (isDirectExecution()) {
  startRemoteMcpHttpServerFromEnv().catch(() => {
    process.stderr.write('Aurora MCP remote HTTP server failed to start.\n')
    process.exit(1)
  })
}
