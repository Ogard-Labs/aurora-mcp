# Aurora MCP Server

`@ogard-labs/aurora-mcp` connects a local MCP client to independently
granted AuroraCloud workspaces. It runs on your computer over stdio and sends
authenticated requests to `https://api.aurora.ink`.

The public package is `@ogard-labs/aurora-mcp` and the executable is
`aurora-mcp`. The latest published package and current source version are
`0.4.0`.

For an end-to-end installation walkthrough, use the dedicated
[Setup guide](docs/setup.md). AI assistants and client integrators should start
with the [Agent guide](docs/agent-guide.md); Hermes and OpenClaw users should
also apply the bounded [read-only agent profiles](docs/agent-profiles.md).

## Requirements

- Node.js 20 or newer
- an Aurora account with an AuroraCloud-backed workspace
- permission to create an MCP token for that workspace
- a supported local MCP client: Claude Desktop, Claude Code, Codex, Cursor, VS
  Code, or another client that can start a stdio server. Claude Desktop can also
  install the `.mcpb` bundle from the
  [latest GitHub Release](https://github.com/Ogard-Labs/aurora-mcp/releases/latest)
  instead of editing JSON.

Browser-only workspaces and Local folders workspaces are not AuroraCloud MCP
destinations. By default the server does not read a browser tab or local
folder. The optional Obsidian importer reads only one explicitly configured
vault root for analysis and import; it never turns that folder into a workspace.

## Create an MCP credential

New multi-workspace installations should use an `aur_mcp_client_` credential
with owner-approved, independently revocable workspace grants. Follow the
[Setup guide](docs/setup.md) for that flow. The workspace-scoped `aur_mcp_`
steps below remain available during the legacy migration window.

### Legacy workspace token

1. Sign in to Aurora and open the AuroraCloud workspace you want to use.
2. Go to **Settings → Workspace → MCP Access**.
3. Enter a label that identifies the client, such as `Personal laptop — Codex`.
4. Select the minimum scopes the client needs. Start with `read:objects`; add
   `read:content` only when the client must read document bodies.
5. Choose a bounded expiry: 30, 60, 90, 180, or 365 days. The default is
   **90 days**. Prefer a bounded expiry even if your role offers a no-expiry
   option.
6. Select **Create token**.
7. Copy the raw `aur_mcp_` token immediately. It is **shown only once** and
   cannot be recovered later. Store it in the local client configuration or a
   trusted secret manager; never paste it into an issue, pull request, chat, or
   screenshot.
8. Copy the workspace ID from the configuration snippet on the same MCP Access
   page. You will use it as `AURORA_WORKSPACE_ID`.

Only workspace owners and admins can create tokens. A token is a
workspace-scoped service credential, not an account-wide API key.

### Choose least-privilege scopes

Scopes are independent: `read:objects` does not include `read:content`, and a
write scope does not imply its read counterpart.

| Goal | Start with these scopes |
| --- | --- |
| Confirm the connection and list titles | `read:objects` |
| Read page or Canvas content | `read:objects`, `read:content` |
| Search and read workspace knowledge | `read:objects`, `read:content`, `search` |
| Review tasks and week planning | `read:objects`, `read:tasks` |
| Update task metadata after confirmation | `read:objects`, `read:tasks`, `write:tasks`, `write:objects` |
| Create or rename non-task objects | `read:objects`, `write:objects` |
| Replace or append document content | `read:objects`, `read:content`, `write:content` |
| Design custom types and reusable templates | `read:objects`; add `write:objects` and `write:content` only for an approved apply |
| Import an authorized Obsidian vault | `read:objects`, `write:objects`, `write:content` |

`read:objects` is the practical baseline because the server verifies workspace
membership at startup and most tools operate on object metadata. Add
`write:objects` or `write:content` only when you intend to let the client modify
the workspace. See the complete [scope and tool reference](docs/tools.md).

New client grants use separate `read:tasks` and `write:tasks` scopes. The legacy
`tasks` scope permits both reading and writing task metadata; it is
compatibility-only and cannot be selected for new grants.

`search_objects` and its `search` alias search object titles with `read:objects` only.
`wiki_search` searches workspace knowledge and requires `read:objects` plus `search`.
Add `read:content` when the workflow will open and read the matching pages, as
in the knowledge-search recipe above.

## Configure a client

All examples below use the production AuroraCloud API, a new client credential,
and package version `0.4.0`. Replace `REDACTED` locally. Do not commit the
resulting configuration. The examples store the token in the client's saved
configuration, so protect that file as a credential.

New client credentials require these environment variables:

| Variable | Value |
| --- | --- |
| `AURORA_API_URL` | `https://api.aurora.ink` |
| `AURORA_API_TOKEN` | the one-time `aur_mcp_client_` credential |
| `AURORA_OBSIDIAN_VAULT_ROOT` | optional absolute path authorizing read-only analysis of one Obsidian vault |
| `AURORA_MCP_STATE_DIR` | optional private plan/journal directory outside that vault |
| `AURORA_MCP_TOOLSETS` | optional comma-separated toolsets (`core`, `tasks`, `planning`, `knowledge`, `projects`, `databases`, `templates`, `obsidian`, `artifacts`, `meta`); unset enables all |
| `AURORA_MCP_READ_ONLY` | optional `1` (or `true`) to hide and refuse all write tools; unset or `0` allows configured writes |
| `AURORA_REQUEST_TIMEOUT_MS` | optional request timeout budget in ms (default `30000`, `0` disables) |
| `AURORA_MAX_RETRIES` | optional safe retry count (default `2`, `0` disables, max `5`) |
| `AURORA_MCP_DEBUG` | optional; set `1` for redacted per-request stderr diagnostics |

Do not set `AURORA_WORKSPACE_ID` for a client credential. The server discovers
only its owner-approved grants with `list_workspaces`; each data call then
selects a workspace explicitly. A legacy `aur_mcp_` token still requires
`AURORA_WORKSPACE_ID` during the migration window.

Do not configure an Aurora email or password. Public onboarding supports
MCP-token authentication only.

### Claude Desktop

For one-click install, download
[`aurora.mcpb`](https://github.com/Ogard-Labs/aurora-mcp/releases/latest/download/aurora.mcpb)
(with checksum
[`aurora.mcpb.sha256`](https://github.com/Ogard-Labs/aurora-mcp/releases/latest/download/aurora.mcpb.sha256))
from the [latest GitHub Release](https://github.com/Ogard-Labs/aurora-mcp/releases/latest),
or pack it locally from a checkout with `pnpm pack:mcpb`. Install `aurora.mcpb`
from Claude Desktop **Settings → Extensions → Advanced settings → Install
Extension…**. The extension asks for the AuroraCloud API URL and the MCP token
(the token is stored in the OS keychain). Optional fields authorize one Obsidian
vault, set a private plan/journal directory, select `AURORA_MCP_TOOLSETS`, and
enable `AURORA_MCP_READ_ONLY`.

To configure it by hand, open Claude Desktop's developer settings and edit its
MCP configuration. Add this server under `mcpServers`, preserving any servers
already present:

```json
{
  "mcpServers": {
    "aurora": {
      "command": "npx",
      "args": ["-y", "@ogard-labs/aurora-mcp@0.4.0"],
      "env": {
        "AURORA_API_URL": "https://api.aurora.ink",
        "AURORA_API_TOKEN": "REDACTED"
      }
    }
  }
}
```

Save the file and restart Claude Desktop. Anthropic's current
[local MCP server guide](https://support.anthropic.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)
describes how to reach the configuration screen.

### Claude Code

Current Claude Code accepts local stdio servers through `claude mcp add`.
Options must appear before the server name:

```bash
claude mcp add --transport stdio --scope user \
  --env AURORA_API_URL=https://api.aurora.ink \
  --env AURORA_API_TOKEN=REDACTED \
  aurora -- npx -y @ogard-labs/aurora-mcp@0.4.0
```

Run `claude mcp get aurora` to inspect the saved entry, then use `/mcp` in
Claude Code to check its connection. See Anthropic's current
[Claude Code MCP documentation](https://code.claude.com/docs/en/mcp).

### Codex

The installed Codex CLI accepts `--env` for local stdio servers:

```bash
codex mcp add \
  --env AURORA_API_URL=https://api.aurora.ink \
  --env AURORA_API_TOKEN=REDACTED \
  aurora -- npx -y @ogard-labs/aurora-mcp@0.4.0
```

Run `codex mcp get aurora` to inspect the saved entry.

### Cursor and VS Code

See [Setup guide — Cursor](docs/setup.md#cursor) and
[Setup guide — VS Code](docs/setup.md#vs-code) for one-click install links,
`mcp.json` snippets pinned to `@ogard-labs/aurora-mcp@0.4.0`, password-prompted
VS Code token inputs, and optional `AURORA_MCP_TOOLSETS` /
`AURORA_MCP_READ_ONLY` configuration.

### Other stdio clients

Use this valid generic JSON shape when a client accepts an MCP server object:

```json
{
  "command": "npx",
  "args": ["-y", "@ogard-labs/aurora-mcp@0.4.0"],
  "env": {
    "AURORA_API_URL": "https://api.aurora.ink",
    "AURORA_API_TOKEN": "REDACTED"
  }
}
```

The client must launch the process locally and communicate over stdio. Do not
configure `https://api.aurora.ink` as an MCP HTTP/SSE URL; it is the API the
local server calls, not a hosted MCP endpoint.

## Agent discovery and recovery

The server sends initialization instructions, exposes machine-readable workflow
recipes with approval/write/stop/result contracts, and advertises MCP
completions for authorized workspace, project, object-type, recipe, and template
prompt/resource arguments. The `template_instantiation` prompt guides an exact
template selection before creation. `restore_object` recovers an explicitly
identified soft-deleted object and safely reports when it was already active.

MCP completions apply to prompt and resource-template arguments; direct tool
inputs continue to use the bounded discovery tools documented in the
[Agent guide](docs/agent-guide.md).

## Custom databases and templates

Aurora MCP can discover existing object types/templates, offer starter
recipes for contacts, interests, equipment, subscriptions, and expenses, and
plan an arbitrary special-purpose schema. Use `plan_custom_database` first,
review the exact plan ID/hash, then call `apply_custom_database_plan` only after
approval. Updates are additive: they cannot remove a property, change its value
type or storage mapping, weaken requiredness, or silently retarget relations.

The `custom_database_design` prompt teaches the same recipe-first,
plan-before-apply flow. Templates can include a starter body and schema-declared
defaults, but should never contain real credentials, payment data, or sensitive
personal records.

## Obsidian vault import

Set `AURORA_OBSIDIAN_VAULT_ROOT` to one absolute local vault path only when you
want to authorize read-only analysis. Import is a separate action: the server
first returns a reviewable plan, then asks through MCP form elicitation when the
client supports it. A compatibility client must wait for a later user message
and send the exact plan ID/hash with `confirmed: true`. Decline, cancel,
malformed confirmation, stale source state, missing scopes, viewer access, and
E2EE all stop before Aurora writes.

Imports run in resume-safe batches, keep private plan metadata plus a
content-free progress journal outside the vault, survive MCP process restarts,
and never modify the source. Custom-database plans use the same private state
directory. `list_workspaces` re-reads the current grant set from AuroraCloud, so
a new or revoked grant is visible without restarting the MCP process. Back up
both systems first and start with a small test workspace. See
[Obsidian import](docs/obsidian-import.md) for configuration, mapping, consent,
recovery, and fidelity limits.

Analysis rejects more than 256 MiB of eligible Markdown/Canvas source files,
and hidden, plugin, Git, cache, trash, and other ignored paths cannot be read as
attachments even when vault content links to them.

## Verify read-only access first

1. Grant the client one workspace with only `read:objects`.
2. Start or restart the client.
3. Ask the client to call `list_workspaces` and confirm only the expected grant
   is visible.
4. Call `get_project_context` for one explicit workspace and project ID.
5. Only then extend that workspace grant with any optional read scopes the
   workflow genuinely needs.

If the connection fails, run `npx -y @ogard-labs/aurora-mcp@0.4.0 doctor` and
see [Troubleshooting](docs/troubleshooting.md). Never paste the raw token into
logs or bug reports.

## Manage and revoke access

Return to **Settings → Workspace → MCP Access** to manage credentials.

- Review each token's fingerprint, scopes, expiry, last-used time, status, and
  activity.
- Open a token's activity view to review allowed requests and denials.
- Revoke one token when a client is retired, a device is lost, or a replacement
  token is working.
- Only workspace owners can use **Revoke all active tokens** in the UI.
- Admins should revoke each affected token individually and contact a workspace owner for emergency bulk revocation.
- After emergency revocation, create fresh least-privilege tokens only for
  trusted clients.

Revocation is immediate. To renew access, create a new token before the old one
expires, update the local client, verify a read-only request, and then revoke
the old token. Tokens cannot be extended or recovered.

## Security model

- By default the MCP protocol process is local over stdio and does not listen
  on a network port. An opt-in stateless Streamable HTTP resource server
  (`aurora-mcp serve --http`, disabled by default with
  `AURORA_MCP_HTTP_ENABLED=false`) is also available for Aurora-hosted and
  self-hosted deployments backed by AuroraCloud OAuth 2.1 (see
  [Remote Streamable HTTP](docs/remote-http.md)). The server speaks MCP
  2026-07-28 and still serves 2025-era stdio clients.
- AuroraCloud checks workspace membership, token scopes, the member's current
  role, expiry, revocation, rate limits, and audit events on requests.
- E2EE content that is locked or unavailable is reported that way. The server
  does not return encrypted ciphertext as readable content.
- The package sends no product telemetry. Network requests are the AuroraCloud
  API calls required by the selected tools.

Read [Security boundaries](docs/security.md) before granting write scopes. To
report a vulnerability, follow [SECURITY.md](SECURITY.md).

## Reference

- [Agent guide](docs/agent-guide.md)
- [Tools and scopes](docs/tools.md)
- [Obsidian import](docs/obsidian-import.md)
- [Hermes and OpenClaw agent profiles](docs/agent-profiles.md)
- [Agent planning and knowledge roadmap](docs/agent-planning-knowledge-roadmap.md)
- [Security boundaries](docs/security.md)
- [Remote Streamable HTTP (OAuth 2.1)](docs/remote-http.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## Development

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm check
```

The live AuroraCloud smoke test is intentionally separate because it requires a
real owner-approved workspace grant. Prefer `AURORA_API_TOKEN=aur_mcp_client_...`
with `AURORA_API_URL`; a legacy `aur_mcp_...` token additionally requires
`AURORA_WORKSPACE_ID`. Grant only `read:objects`; add `read:content` only when
the selected project's readable brief or citations must be included.

The smoke always calls `list_workspaces`. Set `AURORA_SMOKE_PROJECT_ID` to add
one bounded `get_project_context` request; omit it to verify discovery without
guessing a project. When a client credential has multiple grants, also set
`AURORA_SMOKE_WORKSPACE_ID` for that project check. The dispatcher verifies the
catalog's authoritative read-only classification and never dispatches a write
tool. Keep `AURORA_API_TOKEN` out of commands, logs, and committed files by
providing it through your local secret environment. See
[CONTRIBUTING.md](CONTRIBUTING.md) before using the smoke.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Aurora uses `https://api.aurora.ink` in new connection examples and the desktop
extension default. Existing configurations using `https://api.auroradocs.eu`
remain valid. The executable `aurora-mcp`, MCP server identity, resource URIs,
and private state directory are unchanged.

Earlier versions were published as `@henrikogard/auroradocs-mcp`. That package
is deprecated and gets no further releases. To move over, replace it with
`@ogard-labs/aurora-mcp@0.4.0` in your client configuration.
