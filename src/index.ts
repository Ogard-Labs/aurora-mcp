#!/usr/bin/env node
/**
 * Aurora MCP Server
 *
 * Exposes Aurora workspace data to Claude Desktop and other MCP clients.
 * Uses the MCP stdio transport — add it to claude_desktop_config.json.
 *
 * SECURITY:
 *   - Client credentials discover only independently granted workspaces.
 *   - Legacy credentials verify membership in AURORA_WORKSPACE_ID.
 *   - Every data tool resolves an explicit grant or the verified legacy default.
 *   - Object reads/writes verify workspace ownership before proceeding.
 *   - No cross-workspace or cross-user data leakage is possible.
 *
 * Environment variables:
 *   AURORA_WORKSPACE_ID       Required default workspace for legacy credentials
 *   AURORA_API_URL            AuroraCloud API URL, e.g. http://127.0.0.1:3000
 *   AURORA_API_TOKEN          AuroraCloud bearer token (`aur_mcp_client_...` recommended)
 *   AURORA_REQUEST_TIMEOUT_MS Request timeout budget in ms (default 30000, 0 disables)
 *   AURORA_MAX_RETRIES        Safe retry count (default 2, 0 disables, max 5)
 *   AURORA_MCP_DEBUG          Set to 1 to log redacted AuroraCloud request lines to stderr
 *   AURORA_API_EMAIL          AuroraCloud user email (legacy/dev fallback)
 *   AURORA_API_PASSWORD       AuroraCloud user password (legacy/dev fallback)
 *   AURORA_MCP_TOOLSETS  Optional comma-separated toolsets to expose (default: all)
 *   AURORA_MCP_READ_ONLY Set to 1/true to hide and refuse all write tools
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { authenticate } from './auroraClient.js'
import { runDoctorCli } from './doctor.js'
import { startupAuthFailureMessage } from './errors.js'
import { createAuroraMcpServer } from './server.js'
import { resolveToolSelection, type ToolSelection } from './toolSelection.js'

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === 'doctor') {
    process.exitCode = await runDoctorCli()
    return
  }
  if (args.length === 2 && args[0] === 'serve' && args[1] === '--http') {
    const { startRemoteMcpHttpServerFromEnv } = await import('./http.js')
    await startRemoteMcpHttpServerFromEnv()
    return
  }
  if (args.length > 0) {
    process.stderr.write('Usage: aurora-mcp [doctor | serve --http]\n')
    process.exit(1)
  }

  let toolSelection: ToolSelection
  try {
    toolSelection = resolveToolSelection(process.env)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Invalid Aurora MCP tool selection configuration.'}\n`)
    process.exit(1)
  }

  let context
  try {
    context = await authenticate({
      token: process.env['AURORA_API_TOKEN'],
      workspaceId: process.env['AURORA_WORKSPACE_ID'],
    })
  } catch (error) {
    process.stderr.write(`${startupAuthFailureMessage(error)}\n`)
    process.exit(1)
  }

  serveStdio(() => createAuroraMcpServer(context, { toolSelection }))
  process.stderr.write('Aurora MCP server running.\n')
}

main().catch(() => {
  process.stderr.write('Aurora MCP server failed to start.\n')
  process.exit(1)
})
