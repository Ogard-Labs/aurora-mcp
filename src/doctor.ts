import {
  authenticate,
  getAuroraClient,
  getObject,
  getWorkspaceKnowledgeHealthServer,
  listObjectsPage,
} from './auroraClient.js'
import type { WorkspaceKnowledgeHealth } from './wikiHealth.js'
import type { AuroraConnectionContext } from './contracts.js'
import { auroraRoute } from './auroraContract.js'
import { redactSensitiveText, sanitizeApiOrigin } from './diagnostics.js'
import { AuroraApiError, EMAIL_VERIFICATION_REQUIRED_CODE } from './errors.js'
import { SERVER_VERSION } from './version.js'

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail'

export type DoctorCheck = {
  id: string
  status: DoctorCheckStatus
  summary: string
  fix?: string
  code?: string
}

export type DoctorWorkspaceReport = {
  workspaceId: string
  alias: string
  role: string | null
  scopes: string[] | null
  expiresAt: string | null
  objectRead: DoctorCheck
  knowledgeHealth: DoctorCheck
}

export type DoctorReport = {
  ok: boolean
  apiOrigin: string | null
  credentialMode: 'client' | 'legacy_workspace' | 'unknown'
  checks: DoctorCheck[]
  workspaces: DoctorWorkspaceReport[]
}

export type RunDoctorCliOptions = {
  write?: (chunk: string) => void
}

function classifyApiError(
  error: unknown,
  stage: 'auth' | 'object_read' | 'knowledge_health',
): DoctorCheck {
  if (error instanceof AuroraApiError) {
    if (error.status === 403 && error.code === EMAIL_VERIFICATION_REQUIRED_CODE) {
      return {
        id: stage,
        status: 'fail',
        code: EMAIL_VERIFICATION_REQUIRED_CODE,
        summary: 'Account email address is not confirmed.',
        fix: 'Open the confirmation link Aurora emailed you, or request a new one from the Aurora sign-in screen, then re-run doctor. No new token is needed.',
      }
    }
    if (error.status === 401) {
      return {
        id: stage,
        status: 'fail',
        code: 'authentication_failed',
        summary: 'Token was rejected by AuroraCloud (HTTP 401).',
        fix: 'Verify AURORA_API_TOKEN is valid and not expired or revoked, or create a replacement credential in Settings → Workspace → MCP Access.',
      }
    }
    if (error.status === 403) {
      const fix = stage === 'auth'
        ? 'Confirm MCP access is enabled in Settings → Workspace → MCP Access and that this credential has active grants.'
        : stage === 'object_read'
          ? 'Grant the read:objects scope for this workspace in Settings → Workspace → MCP Access.'
          : 'Grant the read:objects scope for this workspace in Settings → Workspace → MCP Access (and search if using wiki_search).'
      return {
        id: stage,
        status: 'fail',
        code: 'permission_denied',
        summary: 'AuroraCloud denied access (HTTP 403).',
        fix,
      }
    }
    if (error.status === 410) {
      return {
        id: stage,
        status: 'fail',
        code: 'resource_retired',
        summary: 'AuroraCloud retired this endpoint (HTTP 410).',
        fix: 'Update @ogard-labs/aurora-mcp to the latest version and re-run doctor.',
      }
    }
    if (error.status === 429) {
      const waitGuidance = error.retryAfterSeconds !== null
        ? `Wait ${error.retryAfterSeconds} second(s) and re-run doctor.`
        : 'Wait briefly and re-run doctor.'
      return {
        id: stage,
        status: 'fail',
        code: 'rate_limited',
        summary: 'AuroraCloud rate limit exceeded (HTTP 429).',
        fix: waitGuidance,
      }
    }
    if (error.status === 0) {
      return {
        id: stage,
        status: 'fail',
        code: error.code === 'timeout' ? 'timeout' : 'network_error',
        summary: error.code === 'timeout'
          ? 'Request to AuroraCloud timed out.'
          : 'Could not reach AuroraCloud due to a network error.',
        fix: 'Confirm AURORA_API_URL is correct, check network or proxy connectivity, and retry.',
      }
    }
    if (error.status >= 500 && error.status <= 599) {
      return {
        id: stage,
        status: 'fail',
        code: 'server_error',
        summary: `AuroraCloud returned a server error (HTTP ${error.status}).`,
        fix: 'Wait briefly and re-run doctor. If it persists, check AuroraCloud service status.',
      }
    }
    return {
      id: stage,
      status: 'fail',
      code: 'api_error',
      summary: `AuroraCloud rejected the request (HTTP ${error.status}).`,
      fix: 'Verify your configuration and package version, then re-run doctor.',
    }
  }

  if (
    stage === 'auth'
    && error instanceof Error
    && error.message === 'Authenticated user is not a member of the configured workspace'
  ) {
    return {
      id: 'auth',
      status: 'fail',
      code: 'workspace_membership_missing',
      summary: 'Credential is not a member of the configured AURORA_WORKSPACE_ID.',
      fix: 'Confirm AURORA_WORKSPACE_ID matches the workspace for this token, or switch to an aur_mcp_client_ credential.',
    }
  }

  return {
    id: stage,
    status: 'fail',
    code: stage === 'auth' ? 'authentication_failed' : 'unexpected_error',
    summary: stage === 'auth'
      ? 'Authentication check failed.'
      : stage === 'object_read'
        ? 'Object read check failed.'
        : 'Knowledge health check failed.',
    fix: 'Verify AURORA_API_URL and AURORA_API_TOKEN (and AURORA_WORKSPACE_ID for legacy tokens), then re-run doctor.',
  }
}

function summarizeKnowledgeHealth(health: WorkspaceKnowledgeHealth): DoctorCheck {
  const counts = `${health.indexedObjectCount}/${health.eligibleObjectCount} indexed`
  switch (health.status) {
    case 'current':
      return {
        id: 'knowledge_health',
        status: 'pass',
        code: 'current',
        summary: `Knowledge index is current (${counts}).`,
      }
    case 'indexing':
      return {
        id: 'knowledge_health',
        status: 'warn',
        code: 'indexing',
        summary: `Knowledge index is still catching up (${counts}).`,
        fix: 'Wait for background indexing to finish or trigger a workspace reindex in Aurora.',
      }
    case 'stale':
      return {
        id: 'knowledge_health',
        status: 'warn',
        code: 'stale',
        summary: `Knowledge index has ${health.staleObjectCount} stale object(s) (${counts}).`,
        fix: 'Trigger a workspace knowledge reindex in Aurora so wiki_search returns fresh results.',
      }
    case 'encrypted_locked':
      return {
        id: 'knowledge_health',
        status: 'warn',
        code: 'encrypted_locked',
        summary: 'Workspace is end-to-end encrypted; server-side knowledge index is locked.',
        fix: 'Expected for E2EE workspaces. Do not add scopes; search or unlock content in Aurora.',
      }
    case 'disabled':
      return {
        id: 'knowledge_health',
        status: 'warn',
        code: 'disabled',
        summary: 'Workspace knowledge indexing is disabled.',
        fix: 'Enable semantic knowledge indexing in Aurora workspace settings if you want wiki_search.',
      }
    case 'provider_missing':
      return {
        id: 'knowledge_health',
        status: 'warn',
        code: 'provider_missing',
        summary: 'Knowledge embedding provider is unavailable on AuroraCloud.',
        fix: 'Review embedding provider settings in Aurora workspace or server settings.',
      }
    case 'offline_unavailable':
    case 'unsupported':
    default:
      return {
        id: 'knowledge_health',
        status: 'warn',
        code: health.status,
        summary: `Knowledge index reported status "${health.status}".`,
        fix: 'Review workspace knowledge settings in Aurora.',
      }
  }
}

function computeOk(checks: readonly DoctorCheck[], workspaces: readonly DoctorWorkspaceReport[]): boolean {
  if (checks.some((check) => check.status === 'fail')) return false
  for (const workspace of workspaces) {
    if (workspace.objectRead.status === 'fail' || workspace.knowledgeHealth.status === 'fail') return false
  }
  return true
}

export function checkDoctorConfig(env: NodeJS.ProcessEnv): DoctorReport {
  const checks: DoctorCheck[] = []
  const workspaces: DoctorWorkspaceReport[] = []

  const rawApiUrl = env['AURORA_API_URL']?.trim() ?? ''
  const token = env['AURORA_API_TOKEN']?.trim() ?? ''
  const workspaceId = env['AURORA_WORKSPACE_ID']?.trim() ?? ''
  const hasLegacyPassword = Boolean(env['AURORA_API_EMAIL']?.trim() && env['AURORA_API_PASSWORD'])

  let apiOrigin: string | null = null
  let credentialMode: DoctorReport['credentialMode'] = 'unknown'

  if (!rawApiUrl) {
    checks.push({
      id: 'config',
      status: 'fail',
      code: 'missing_api_url',
      summary: 'AURORA_API_URL is not set.',
      fix: 'Set AURORA_API_URL=https://api.aurora.ink (without /mcp).',
    })
  } else {
    let parsedUrl: URL | null = null
    try {
      parsedUrl = new URL(rawApiUrl)
    } catch {
      parsedUrl = null
    }
    if (!parsedUrl || (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:')) {
      checks.push({
        id: 'config',
        status: 'fail',
        code: 'invalid_api_url',
        summary: 'AURORA_API_URL is not a valid http(s) URL.',
        fix: 'Set AURORA_API_URL to an http(s) AuroraCloud REST API URL such as https://api.aurora.ink (without /mcp).',
      })
    } else {
      apiOrigin = sanitizeApiOrigin(rawApiUrl)
      if (/\/mcp\/?$/i.test(parsedUrl.pathname)) {
        checks.push({
          id: 'api_url_path',
          status: 'warn',
          code: 'mcp_path_in_api_url',
          summary: 'AURORA_API_URL ends with /mcp.',
          fix: 'Use the AuroraCloud REST API base URL (for example https://api.aurora.ink) without /mcp.',
        })
      }
    }
  }

  if (token) {
    if (/^aur_oauth_/i.test(token)) {
      credentialMode = 'unknown'
      checks.push({
        id: 'config',
        status: 'fail',
        code: 'oauth_token_not_supported_in_stdio',
        summary: 'AURORA_API_TOKEN appears to be a remote OAuth token, which cannot be used with local stdio mode.',
        fix: 'OAuth tokens are for remote Streamable HTTP MCP clients. For local stdio, create an aur_mcp_client_ credential in Settings → Workspace → MCP Access.',
      })
    } else if (token.startsWith('aur_mcp_rs_')) {
      credentialMode = 'unknown'
      checks.push({
        id: 'config',
        status: 'fail',
        code: 'resource_server_secret_not_supported_in_stdio',
        summary: 'AURORA_API_TOKEN appears to be a remote HTTP resource-server secret, not a stdio client credential.',
        fix: 'For local stdio, create an aur_mcp_client_ credential in Settings → Workspace → MCP Access. Resource-server secrets belong in AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET for remote HTTP.',
      })
    } else if (token.startsWith('aur_mcp_client_')) {
      credentialMode = 'client'
      if (workspaceId) {
        checks.push({
          id: 'legacy_workspace_id',
          status: 'warn',
          code: 'unused_workspace_id',
          summary: 'AURORA_WORKSPACE_ID is set with an aur_mcp_client_ credential.',
          fix: 'Remove AURORA_WORKSPACE_ID; client credentials discover owner-approved grants automatically.',
        })
      }
    } else {
      credentialMode = 'legacy_workspace'
      if (!workspaceId) {
        checks.push({
          id: 'config',
          status: 'fail',
          code: 'missing_workspace_id',
          summary: 'AURORA_WORKSPACE_ID is required for legacy aur_mcp_ tokens.',
          fix: 'Set AURORA_WORKSPACE_ID from Settings → Workspace → MCP Access, or switch to an aur_mcp_client_ credential.',
        })
      }
    }
  } else if (hasLegacyPassword) {
    credentialMode = 'legacy_workspace'
    checks.push({
      id: 'credential_mode',
      status: 'warn',
      code: 'password_auth_deprecated',
      summary: 'Using email/password fallback instead of AURORA_API_TOKEN.',
      fix: 'Create a least-privilege aur_mcp_client_ credential in Settings → Workspace → MCP Access.',
    })
    if (!workspaceId) {
      checks.push({
        id: 'config',
        status: 'fail',
        code: 'missing_workspace_id',
        summary: 'AURORA_WORKSPACE_ID is required for email/password credentials.',
        fix: 'Set AURORA_WORKSPACE_ID or switch to an aur_mcp_client_ credential.',
      })
    }
  } else {
    checks.push({
      id: 'config',
      status: 'fail',
      code: 'missing_token',
      summary: 'AURORA_API_TOKEN is not set.',
      fix: 'Create an aur_mcp_client_ credential in Settings → Workspace → MCP Access and set AURORA_API_TOKEN.',
    })
  }

  if (checks.some((check) => check.status === 'fail')) {
    return { ok: false, apiOrigin, credentialMode, checks, workspaces }
  }

  checks.push({
    id: 'config',
    status: 'pass',
    summary: 'Configuration is valid.',
  })

  return { ok: true, apiOrigin, credentialMode, checks, workspaces }
}

export async function runDoctor(): Promise<DoctorReport> {
  // Use the same environment for config validation, HTTP and authentication.
  const config = checkDoctorConfig(process.env)
  if (!config.ok) return config
  const { apiOrigin, credentialMode, checks, workspaces } = config
  const token = process.env['AURORA_API_TOKEN']?.trim()
  const workspaceId = process.env['AURORA_WORKSPACE_ID']?.trim()

  // Check reachability without sending credentials to /health.
  try {
    const healthPayload = await getAuroraClient().request<Record<string, unknown>>(
      auroraRoute('apiHealth'),
      { method: 'GET', auth: false },
    )
    const healthStatus = typeof healthPayload?.['status'] === 'string' ? healthPayload['status'] : 'healthy'
    if (healthStatus === 'degraded') {
      checks.push({
        id: 'reachability',
        status: 'warn',
        code: 'api_degraded',
        summary: `AuroraCloud API is reachable at ${apiOrigin} (status: degraded).`,
        fix: 'AuroraCloud reported degraded health; retry later if requests fail.',
      })
    } else {
      checks.push({
        id: 'reachability',
        status: 'pass',
        summary: `AuroraCloud API is reachable at ${apiOrigin}.`,
      })
    }
  } catch (error) {
    if (error instanceof AuroraApiError) {
      if (error.status === 404 || error.status === 405) {
        checks.push({
          id: 'reachability',
          status: 'pass',
          summary: `AuroraCloud API host responded at ${apiOrigin}.`,
        })
      } else if (error.status === 0) {
        checks.push({
          id: 'reachability',
          status: 'fail',
          code: error.code === 'timeout' ? 'timeout' : 'network_error',
          summary: `Could not reach AuroraCloud API at ${apiOrigin}.`,
          fix: 'Confirm AURORA_API_URL is correct (for example https://api.aurora.ink), check network or proxy access, and retry.',
        })
        return { ok: false, apiOrigin, credentialMode, checks, workspaces }
      } else if (error.status >= 500 && error.status <= 599) {
        checks.push({
          id: 'reachability',
          status: 'fail',
          code: 'api_unhealthy',
          summary: `AuroraCloud API health check failed (HTTP ${error.status}).`,
          fix: 'Wait briefly and re-run doctor, or check AuroraCloud service status.',
        })
        return { ok: false, apiOrigin, credentialMode, checks, workspaces }
      } else {
        checks.push({
          id: 'reachability',
          status: 'warn',
          code: 'health_unexpected_status',
          summary: `API health endpoint responded with HTTP ${error.status}.`,
          fix: 'Confirm AURORA_API_URL points to the AuroraCloud REST API base URL.',
        })
      }
    } else {
      checks.push({
        id: 'reachability',
        status: 'fail',
        code: 'unexpected_response',
        summary: 'API URL returned an unexpected non-JSON health response.',
        fix: 'Confirm AURORA_API_URL points to the AuroraCloud REST API (for example https://api.aurora.ink), not a web page or /mcp URL.',
      })
      return { ok: false, apiOrigin, credentialMode, checks, workspaces }
    }
  }

  // Step 3: Authenticate and confirm email verification.
  let context: AuroraConnectionContext
  try {
    context = await authenticate({
      token: token || undefined,
      workspaceId: workspaceId || undefined,
      silent: true,
    })
  } catch (error) {
    checks.push(classifyApiError(error, 'auth'))
    return { ok: false, apiOrigin, credentialMode, checks, workspaces }
  }

  checks.push({
    id: 'auth',
    status: 'pass',
    summary: 'Token authenticated and email verification passed.',
  })

  // Step 4: Inspect granted workspaces and scopes.
  type WorkspaceTarget = {
    workspaceId: string
    alias: string
    role: string | null
    scopes: string[] | null
    expiresAt: string | null
  }
  const targets: WorkspaceTarget[] = []

  if (context.kind === 'client') {
    if (context.workspaces.length === 0) {
      checks.push({
        id: 'grants',
        status: 'fail',
        code: 'no_workspace_grants',
        summary: 'No workspaces are currently granted to this client credential.',
        fix: 'In Aurora, open Settings → Workspace → MCP Access as a workspace owner, enable MCP access, and grant at least one workspace starting with read:objects.',
      })
      return { ok: false, apiOrigin, credentialMode, checks, workspaces }
    }
    checks.push({
      id: 'grants',
      status: 'pass',
      summary: `Found ${context.workspaces.length} granted workspace(s).`,
    })
    for (const grant of context.workspaces) {
      targets.push({
        workspaceId: grant.workspaceId,
        alias: grant.alias,
        role: grant.role,
        scopes: [...grant.scopes],
        expiresAt: grant.expiresAt,
      })
    }
  } else {
    checks.push({
      id: 'grants',
      status: 'warn',
      code: 'legacy_token_mode',
      summary: 'Connected with a legacy single-workspace credential (scopes are not enumerated by /auth/me).',
      fix: 'Consider migrating to an aur_mcp_client_ credential with owner-approved workspace grants.',
    })
    targets.push({
      workspaceId: context.defaultWorkspaceId,
      alias: context.defaultWorkspaceId,
      role: null,
      scopes: null,
      expiresAt: null,
    })
  }

  // Steps 5 & 6: Read one object and check knowledge health per granted workspace.
  for (const target of targets) {
    let objectRead: DoctorCheck
    try {
      const page = await listObjectsPage(target.workspaceId, undefined, 1, 1)
      const sample = page.items[0]
      if (sample) {
        const fetched = await getObject(sample.id, target.workspaceId)
        if (fetched) {
          const safeType = /^[A-Za-z0-9:_-]+$/.test(fetched.type) ? fetched.type : 'object'
          objectRead = {
            id: 'object_read',
            status: 'pass',
            summary: `Read 1 object successfully (type: ${safeType}).`,
          }
        } else {
          objectRead = {
            id: 'object_read',
            status: 'fail',
            code: 'object_read_not_found',
            summary: 'Listed an object but could not read it back in the same workspace.',
            fix: 'Verify workspace grant permissions and re-run doctor.',
          }
        }
      } else {
        objectRead = {
          id: 'object_read',
          status: 'pass',
          summary: page.totalItems > 0
            ? 'Object read succeeded (no visible content object on sample page).'
            : 'Object read succeeded (workspace has 0 objects).',
        }
      }
    } catch (error) {
      objectRead = classifyApiError(error, 'object_read')
    }

    let knowledgeHealth: DoctorCheck
    try {
      const health = await getWorkspaceKnowledgeHealthServer(target.workspaceId)
      knowledgeHealth = summarizeKnowledgeHealth(health)
    } catch (error) {
      if (error instanceof AuroraApiError && error.status === 404) {
        knowledgeHealth = {
          id: 'knowledge_health',
          status: 'warn',
          code: 'knowledge_health_unavailable',
          summary: 'Knowledge health endpoint is not available on this server (HTTP 404).',
          fix: 'Update AuroraCloud or confirm AURORA_API_URL if you expect workspace knowledge health.',
        }
      } else {
        knowledgeHealth = classifyApiError(error, 'knowledge_health')
      }
    }

    workspaces.push({
      workspaceId: target.workspaceId,
      alias: target.alias,
      role: target.role,
      scopes: target.scopes,
      expiresAt: target.expiresAt,
      objectRead,
      knowledgeHealth,
    })
  }

  return {
    ok: computeOk(checks, workspaces),
    apiOrigin,
    credentialMode,
    checks,
    workspaces,
  }
}

function formatCheckLine(check: DoctorCheck, indent = ''): string[] {
  const tag = check.status.toUpperCase()
  const code = check.code ? ` (${check.code})` : ''
  const lines = [`${indent}[${tag}] ${check.id}${code}: ${check.summary}`]
  if (check.fix) {
    lines.push(`${indent}       Fix: ${check.fix}`)
  }
  return lines
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    `Aurora MCP Doctor (v${SERVER_VERSION})`,
    `API: ${report.apiOrigin ?? '(not configured)'}`,
    `Mode: ${report.credentialMode}`,
    '',
  ]

  for (const check of report.checks) {
    lines.push(...formatCheckLine(check))
  }

  if (report.workspaces.length > 0) {
    lines.push('', 'Workspaces:')
    for (const workspace of report.workspaces) {
      const scopeText = workspace.scopes === null
        ? 'not reported'
        : workspace.scopes.length > 0
          ? workspace.scopes.join(', ')
          : 'none'
      const roleText = workspace.role ? `, role=${workspace.role}` : ''
      const expiryText = workspace.expiresAt ? `, expires=${workspace.expiresAt}` : ''
      lines.push(`  - alias=${workspace.alias} (id=${workspace.workspaceId}${roleText}, scopes=${scopeText}${expiryText})`)
      lines.push(...formatCheckLine(workspace.objectRead, '    '))
      lines.push(...formatCheckLine(workspace.knowledgeHealth, '    '))
    }
  }

  const allChecks = [
    ...report.checks,
    ...report.workspaces.flatMap((workspace) => [workspace.objectRead, workspace.knowledgeHealth]),
  ]
  const failures = allChecks.filter((check) => check.status === 'fail').length
  const warnings = allChecks.filter((check) => check.status === 'warn').length

  lines.push('')
  if (report.ok) {
    lines.push(
      warnings > 0
        ? `Result: PASS with ${warnings} warning(s)`
        : 'Result: PASS (all checks passed)',
    )
  } else {
    lines.push(`Result: FAIL (${failures} check(s) failed${warnings > 0 ? `, ${warnings} warning(s)` : ''})`)
  }

  return `${redactSensitiveText(lines.join('\n'))}\n`
}

export async function runDoctorCli(options: RunDoctorCliOptions = {}): Promise<number> {
  const write = options.write ?? ((chunk: string) => {
    process.stdout.write(chunk)
  })
  try {
    const report = await runDoctor()
    write(formatDoctorReport(report))
    return report.ok ? 0 : 1
  } catch {
    write(
      `Aurora MCP Doctor (v${SERVER_VERSION})\n`
      + '[FAIL] doctor (unexpected_error): Self-check failed unexpectedly.\n'
      + '       Fix: Verify AURORA_API_URL and AURORA_API_TOKEN, then re-run doctor.\n'
      + '\nResult: FAIL (1 check(s) failed)\n',
    )
    return 1
  }
}
