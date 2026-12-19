import {
  inputRequired,
  inputResponse,
  type LoggingLevel,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { listGrantedWorkspaces } from './auroraClient.js'
import {
  buildMcpLogData,
  DEFAULT_MCP_LOG_LEVEL,
  isValidLoggingLevel,
  shouldEmitForLevel,
  withDiagnosticContext,
} from './diagnostics.js'
import { ToolInputError, toSafeToolError } from './errors.js'
import {
  getAuroraPromptDefinitions,
  getAuroraPrompt,
  getAuroraResources,
  getAuroraResourceTemplates,
  getAuroraServerInstructions,
  completeAuroraArgument,
  readAuroraResource,
} from './mcpSurfaces.js'
import { executeToolCall, toMcpToolCallResult } from './tools.js'
import { getToolDefinitions } from './toolCatalog.js'
import { filterToolDefinitions, resolveToolSelection, type ToolSelection } from './toolSelection.js'
import { SERVER_VERSION } from './version.js'
import type { AuroraConnectionContext } from './contracts.js'
import { buildObsidianConsentElicitation, ObsidianElicitationRequired } from './obsidian/consent.js'

const LIST_CACHE = { ttlMs: 300_000, cacheScope: 'private' as const }
const READ_CACHE = { ttlMs: 0, cacheScope: 'private' as const }

function clientSupportsFormElicitation(ctx: ServerContext, server: Server): boolean {
  const envelope = ctx.mcpReq.envelope as { clientCapabilities?: { elicitation?: { form?: unknown } } } | undefined
  const elicitation = envelope?.clientCapabilities?.elicitation ?? server.getClientCapabilities()?.elicitation
  if (!elicitation) return false
  if (Object.hasOwn(elicitation, 'form')) return Boolean(elicitation.form)
  return Object.keys(elicitation).length === 0
}

function withCacheHint<T extends object>(
  result: T,
  ctx: ServerContext,
  hint: { ttlMs: number; cacheScope: 'private' | 'public' },
): T {
  if (!ctx.mcpReq.envelope) return result
  return { ...result, ...hint }
}

function loggingSessionKey(ctx: ServerContext): string | undefined {
  return ctx.sessionId ?? ctx.http?.req?.headers.get('mcp-session-id') ?? undefined
}

export type AuroraMcpServerOptions = {
  toolSelection?: ToolSelection
  env?: Record<string, string | undefined>
}

export function createAuroraMcpServer(
  context: AuroraConnectionContext,
  options: AuroraMcpServerOptions = {},
): Server {
  const toolSelection = options.toolSelection ?? resolveToolSelection(options.env ?? process.env)
  const server = new Server(
    { name: 'auroradocs-mcp', version: SERVER_VERSION },
    {
      capabilities: { tools: {}, prompts: {}, resources: {}, completions: {}, logging: {} },
      instructions: getAuroraServerInstructions(toolSelection),
      cacheHints: {
        'tools/list': LIST_CACHE,
        'prompts/list': LIST_CACHE,
        'resources/list': LIST_CACHE,
        'resources/templates/list': LIST_CACHE,
        'resources/read': READ_CACHE,
        'server/discover': LIST_CACHE,
      },
    },
  )

  const loggingLevels = new Map<string | undefined, LoggingLevel>()

  server.setRequestHandler('logging/setLevel', async (request, ctx) => {
    const level = request.params.level
    if (!isValidLoggingLevel(level)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid logging level')
    }
    loggingLevels.set(loggingSessionKey(ctx), level)
    return {}
  })

  const withMcpLogging = <T>(ctx: ServerContext, run: () => Promise<T>): Promise<T> =>
    withDiagnosticContext((entry) => {
      const payload = buildMcpLogData(entry)
      if (ctx.mcpReq.envelope) {
        return ctx.mcpReq.log(entry.level, payload, entry.logger).catch(() => undefined)
      }
      const sessionKey = loggingSessionKey(ctx)
      const minLevel = loggingLevels.get(sessionKey) ?? loggingLevels.get(undefined) ?? DEFAULT_MCP_LOG_LEVEL
      if (!shouldEmitForLevel(entry.level, minLevel)) return undefined
      return ctx.mcpReq.notify({
        method: 'notifications/message',
        params: {
          level: entry.level,
          logger: entry.logger,
          data: payload,
        },
      }).catch(() => undefined)
    }, run)

  const refreshClientGrants = context.kind === 'client'
    ? () => listGrantedWorkspaces()
    : undefined

  server.setRequestHandler('tools/list', async (_request, ctx) => withCacheHint({
    tools: filterToolDefinitions(getToolDefinitions(), toolSelection),
  }, ctx, LIST_CACHE))

  server.setRequestHandler('completion/complete', async (request, ctx) => withMcpLogging(ctx, async () => {
    try {
      return await completeAuroraArgument(request.params, context)
    } catch (error) {
      if (error instanceof ToolInputError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message)
      throw new ProtocolError(ProtocolErrorCode.InternalError, toSafeToolError(error).message)
    }
  }))

  server.setRequestHandler('tools/call', async (request, ctx) => withMcpLogging(ctx, async () => {
    const { name, arguments: args } = request.params
    const formElicitation = clientSupportsFormElicitation(ctx, server)
    const progressToken = ctx.mcpReq._meta?.progressToken
    try {
      const result = await executeToolCall(name, (args ?? {}) as Record<string, unknown>, context, {
        toolSelection,
        refreshClientGrants,
        reportProgress: progressToken === undefined
          ? undefined
          : async (progress) => {
              await ctx.mcpReq.notify({
                method: 'notifications/progress',
                params: {
                  progressToken,
                  progress: progress.completed,
                  total: progress.total,
                },
              })
            },
        requestObsidianImportConsent: formElicitation
          ? async (preview) => {
              const view = inputResponse(ctx.mcpReq.inputResponses, 'consent')
              if (view.kind === 'missing') throw new ObsidianElicitationRequired(preview)
              if (view.kind === 'elicit') {
                return {
                  action: view.action === 'accept' ? 'accept' : view.action === 'decline' ? 'decline' : 'cancel',
                  content: view.content,
                }
              }
              throw new ObsidianElicitationRequired(preview)
            }
          : undefined,
      })
      const definition = getToolDefinitions().find((tool) => tool.name === name)
      return server.projectCallToolResult(toMcpToolCallResult(result), definition?.outputSchema)
    } catch (error) {
      if (error instanceof ObsidianElicitationRequired) {
        return inputRequired({
          inputRequests: {
            consent: inputRequired.elicit(buildObsidianConsentElicitation(error.preview)),
          },
        })
      }
      throw error
    }
  }))

  server.setRequestHandler('prompts/list', async (_request, ctx) => withCacheHint({
    prompts: getAuroraPromptDefinitions(),
  }, ctx, LIST_CACHE))

  server.setRequestHandler('prompts/get', async (request) => {
    try {
      return getAuroraPrompt(request.params.name, request.params.arguments ?? {})
    } catch (error) {
      if (error instanceof ToolInputError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message)
      throw error
    }
  })

  server.setRequestHandler('resources/list', async (_request, ctx) => withCacheHint({
    resources: getAuroraResources(),
  }, ctx, LIST_CACHE))

  server.setRequestHandler('resources/templates/list', async (_request, ctx) => withCacheHint({
    resourceTemplates: getAuroraResourceTemplates(),
  }, ctx, LIST_CACHE))

  server.setRequestHandler('resources/read', async (request, ctx) => withMcpLogging(ctx, async () => {
    try {
      return withCacheHint(await readAuroraResource(request.params.uri, context), ctx, READ_CACHE)
    } catch (error) {
      if (error instanceof ToolInputError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message)
      const safeError = toSafeToolError(error)
      const code = safeError.code === 'not_found'
        ? ProtocolErrorCode.InvalidParams
        : ProtocolErrorCode.InternalError
      throw new ProtocolError(code, safeError.message)
    }
  }))

  return server
}
