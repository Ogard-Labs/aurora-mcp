# Remote Streamable HTTP (OAuth 2.1) — Design & Operator Note

This document describes the opt-in stateless Streamable HTTP resource server
implemented in `@ogard-labs/aurora-mcp`, its security and isolation boundaries,
the coordinated OAuth 2.1 contract with AuroraCloud, and how operators deploy
either Aurora-hosted or self-hosted endpoints.

## Implementation status vs. live service

| Component | Status | Notes |
| --- | --- | --- |
| Default local `stdio` transport (`aurora-mcp`) | Implemented & live | Unchanged default. Continues to use local `aur_mcp_client_` or legacy `aur_mcp_` credentials. |
| Opt-in Streamable HTTP resource server (`aurora-mcp serve --http`, `dist/http.js`) | **Implemented in this repository (disabled by default)** | Stateless MCP 2026-07-28 (with stateless 2025 fallback), RFC 9728 Protected Resource Metadata, Host/Origin validation, OAuth token exchange via `POST /oauth/mcp/exchange`, per-request isolation, and local-tool restrictions. |
| AuroraCloud OAuth 2.1 Authorization Server (`/oauth/...`, consent UI, `POST /oauth/mcp/exchange`) | **Tracked separately in AuroraCloud** | Required before any live Aurora-hosted or self-hosted remote MCP endpoint can accept production user tokens. |
| Live Aurora-hosted endpoint (e.g. `https://mcp.aurora.ink/mcp`) | **Not a live service until AuroraCloud rollout and production deployment complete** | Do not point production clients at a hosted remote MCP URL until Aurora publishes the live endpoint and Authorization Server support. |

## Hosting choices (one shared opt-in implementation)

Aurora supports **both** deployment models using the exact same opt-in
Streamable HTTP resource-server implementation, disabled by default:

1. **Aurora-hosted remote MCP** (for example, `https://mcp.aurora.ink/mcp`):
   - Operated by Aurora behind Aurora-managed HTTPS termination.
   - Authenticates to AuroraCloud (`https://api.aurora.ink`) as a registered
     resource server using its own deployment-specific resource-server ID and
     secret and canonical RFC 8707 `resource` (`https://mcp.aurora.ink/mcp`).
   - Allows web and mobile MCP clients (such as claude.ai or ChatGPT
     connectors) to connect without users running Node locally.
2. **Self-hosted remote MCP** (for example, `https://mcp.example.com/mcp`):
   - Operated by a workspace or organization owner on their own infrastructure
     behind an HTTPS reverse proxy.
   - Uses the exact same package (`aurora-mcp serve --http` or `node dist/http.js`),
     configured with its own explicit canonical HTTPS `AURORA_MCP_RESOURCE_URL`
     and its own registered resource-server ID and secret from AuroraCloud.
   - Tokens minted for one deployment's canonical `resource` URL cannot be
     replayed against another deployment (Aurora-hosted vs. self-hosted, or
     between two self-hosted deployments).

Both hosting models remain **disabled by default**: invoking `aurora-mcp` with
no arguments always starts local `stdio`. Starting remote HTTP requires both
explicit CLI invocation (`aurora-mcp serve --http` or `node dist/http.js`) and
`AURORA_MCP_HTTP_ENABLED=true`.

## Owner consent, trust, and isolation model

### Workspace owner consent and single-grant binding

- Remote OAuth 2.1 maps directly onto Aurora's existing workspace-grant model:
  no remote OAuth client receives account-wide access or ambient user-session
  authority.
- Workspace owners must explicitly approve access during AuroraCloud's OAuth
  consent flow for **one specific workspace** and a bounded, explicit set of
  scopes drawn from Aurora's canonical grant scopes.
- Every exchanged API credential represents **exactly one active grant**. If
  AuroraCloud returns zero grants or more than one grant for an exchanged
  credential, the resource server fails closed and refuses the request.
- Revoking a grant, revoking the OAuth client, disabling workspace MCP policy,
  or downgrading a member's role takes effect immediately because every request
  validates through the issuer exchange and AuroraCloud's server-side checks.

### Trust boundaries

- **Authorization Server (AuroraCloud at `AURORA_API_URL` origin)**:
  - Owns user authentication, OAuth client registration (pre-registered clients,
    verified Client ID Metadata Documents / CIMD, and rate-limited RFC 7591
    Dynamic Client Registration for public PKCE clients), S256 PKCE
    verification, workspace owner consent UI (displaying client registration
    provenance and redirect host), RFC 8414 Authorization Server metadata
    (`/.well-known/oauth-authorization-server`), token issuance and rotating
    single-use refresh tokens (`aur_oauth_rt_`), revocation, and
    `POST /oauth/mcp/exchange`.
  - Enforces workspace membership, member role (viewers cannot write), exact
    scopes, E2EE plaintext-write blocks, rate limits, and audit logs on every
    REST API call.
- **Resource Server (this package in remote HTTP mode)**:
  - Serves only RFC 9728 Protected Resource Metadata and the canonical `/mcp`
    Streamable HTTP endpoint. It never serves
    `/.well-known/oauth-authorization-server`, never terminates user login, and
    never holds Aurora E2EE keys.
  - Authenticates directly to `AURORA_API_URL` using its own registered
    resource-server ID and secret via HTTP Basic to exchange each incoming
    OAuth Bearer token for a short-lived, distinct `aur_mcp_client_` API
    credential.
  - Rejects token pass-through (an exchanged token equal to the incoming token
    or missing the `aur_mcp_client_` prefix fails closed), rejects HTTP
    redirects on both exchange and AuroraCloud API calls, and never writes
    tokens, Basic headers, or secrets to logs or error responses.
- **MCP clients and untrusted workspace content**:
  - Client prompts, tool arguments, and retrieved workspace content remain
    untrusted inputs. Resource-server checks (`Host`, `Origin`, Bearer
    verification, exact `resource` audience, effective scope intersection, and
    single-grant workspace resolution) plus AuroraCloud server-side enforcement
    remain authoritative.

### Per-request isolation and disabled local surfaces

- **Stateless per-request execution**: Each HTTP `POST /mcp` request exchanges
  its Bearer token, verifies its single active grant, builds a fresh isolated
  AuroraCloud HTTP client bound strictly to that request via
  `AsyncLocalStorage`, constructs a fresh MCP `Server` instance, and discards
  the client and credential when the response completes.
- **No ambient authority**: Remote HTTP mode refuses to start if
  `AURORA_API_TOKEN`, `AURORA_WORKSPACE_ID`, `AURORA_API_EMAIL`,
  `AURORA_API_PASSWORD`, or `AURORA_OBSIDIAN_VAULT_ROOT` are set, and runtime
  guards block any fallback to the process-wide stdio client singleton.
- **No local filesystem or Obsidian vault exposure**:
  - `analyze_obsidian_vault`, `get_obsidian_import_plan`,
    `import_obsidian_vault`, and `get_obsidian_import_status` are hidden from
    `tools/list` and refused with `permission_denied` if invoked directly.
  - The `obsidian_import` prompt and its completions are hidden and refused.
  - Custom database plans (`plan_custom_database` /
    `apply_custom_database_plan`) never read or write local disk in remote HTTP
    mode and are isolated in memory by `${clientId}:${grantId}` (both OAuth
    client ID and workspace grant ID). Across multiple stateless replicas (or
    after process restart), an unfound plan fails closed and must be re-planned
    on the active instance.
  - Operator-configured `AURORA_MCP_TOOLSETS` and `AURORA_MCP_READ_ONLY` are
    validated at startup and enforced on both `tools/list` and `tools/call`
    alongside the disabled local Obsidian tools.
- **E2EE boundary**: Remote MCP never holds end-to-end encryption keys. Locked
  E2EE content continues to return explicit `encrypted_locked` / unavailable
  states, and AuroraCloud blocks plaintext writes to E2EE workspaces.

## Coordinated AuroraCloud OAuth 2.1 contract

This contract defines the wire interface between this resource server and the
separate AuroraCloud OAuth 2.1 Authorization Server implementation.

### 1. Discovery and RFC 8707 resource binding

- **OAuth issuer**: Strictly the origin of configured `AURORA_API_URL` (for
  example, `https://api.aurora.ink`).
- **Canonical resource identifier (RFC 8707 `resource`)**: The explicit
  per-deployment canonical HTTPS MCP endpoint URL ending in `/mcp`, with no
  trailing slash, query string, fragment, or embedded credentials (for example,
  `https://mcp.aurora.ink/mcp` or `https://mcp.example.com/mcp`).
- **Protected Resource Metadata (RFC 9728)**: Served by this resource server at
  the RFC 9728 path-inserted well-known URL
  (`/.well-known/oauth-protected-resource<resource-pathname>`, e.g.
  `/.well-known/oauth-protected-resource/mcp`). When `AURORA_MCP_RESOURCE_URL`
  has pathname `/mcp`, the root fallback `/.well-known/oauth-protected-resource`
  is also served for clients that probe the root PRM path:

  ```json
  {
    "resource": "https://mcp.aurora.ink/mcp",
    "authorization_servers": ["https://api.aurora.ink"],
    "scopes_supported": [
      "read:objects",
      "read:content",
      "write:objects",
      "write:content",
      "read:tasks",
      "write:tasks",
      "search"
    ],
    "bearer_methods_supported": ["header"],
    "resource_name": "Aurora MCP"
  }
  ```

- **Authorization Server expectations (AuroraCloud)**:
  - Advertises RFC 8414 metadata at `/.well-known/oauth-authorization-server`
    including `registration_endpoint`,
    `client_id_metadata_document_supported: true`, and
    `grant_types_supported: ["authorization_code", "refresh_token"]`.
  - Supports pre-registered OAuth clients, verified HTTPS Client ID Metadata
    Documents (CIMD), and rate-limited RFC 7591 Dynamic Client Registration
    (DCR, public PKCE-only clients).
  - Authorization Code grant with mandatory `S256` PKCE plus rotating,
    single-use, family-tracked refresh tokens (`aur_oauth_rt_`) whose replay
    revokes the entire token family.
  - Exact canonical grant scopes only: `read:objects`, `read:content`,
    `write:objects`, `write:content`, `read:tasks`, `write:tasks`, `search`.
    Legacy `tasks` is not supported for remote OAuth.
  - Mandatory RFC 8707 `resource` parameter matching a registered deployment
    canonical `/mcp` endpoint URL.
  - Unauthenticated or invalid requests to `/mcp` receive `401 Unauthorized`
    with `WWW-Authenticate: Bearer error="invalid_token", ..., resource_metadata="<metadataUrl>"`.
    Requests lacking required scopes for a tool or workspace resource receive
    `403 Forbidden` with `WWW-Authenticate: Bearer error="insufficient_scope", ..., scope="<scopes>", resource_metadata="<metadataUrl>"`.

### 2. Direct token exchange (`POST /oauth/mcp/exchange`)

On every incoming `/mcp` request carrying a valid `Authorization: Bearer <token>`
header, the resource server calls `${AURORA_API_URL}/oauth/mcp/exchange`
directly (`redirect: 'manual'`):

- **Method & URL**: `POST ${issuer}/oauth/mcp/exchange`
- **Authentication**: HTTP Basic (RFC 7617):
  `Authorization: Basic base64("<resourceServerId>:<resourceServerSecret>")`
- **Request Content-Type**: `application/x-www-form-urlencoded`
- **Request body parameters**:
  - `token`: the incoming OAuth 2.1 Bearer access token presented to `/mcp`
  - `resource`: the canonical per-deployment `AURORA_MCP_RESOURCE_URL`
- **Issuer validation responsibilities**:
  - Authenticate the resource server's Basic credentials and verify it is
    authorized for the submitted `resource`.
  - Validate that the OAuth `token` exists, is bound to that exact `resource`
    audience, has not expired, has not been revoked, and maps to one active,
    non-revoked, non-expired workspace grant whose workspace MCP policy permits
    the granted scopes.
- **Success response (`200 OK`, `application/json`)**:

  ```json
  {
    "access_token": "aur_mcp_client_<short-lived-distinct-secret>",
    "token_type": "Bearer",
    "expires_in": 60,
    "scope": "read:objects read:content",
    "resource": "https://mcp.aurora.ink/mcp",
    "client_id": "oauth-client-id"
  }
  ```

  Resource-server fail-closed invariants on `200 OK`:
  - `token_type` must be `"Bearer"`.
  - `access_token` must start with `aur_mcp_client_`, must be non-empty after
    the prefix, and **must not equal** the incoming OAuth token (no token
    pass-through).
  - `expires_in` must be a finite number `> 0` and `<= 3600` (short-lived;
    60–300 seconds recommended).
  - `resource` must match `AURORA_MCP_RESOURCE_URL` exactly.
  - `scope` must be a non-empty space-delimited subset of the 7 canonical MCP
    scopes (unknown scopes and legacy `tasks` are rejected).
  - Calling `GET /api/mcp/workspaces` with `Authorization: Bearer <access_token>`
    must return **exactly one** unexpired grant; effective scopes are the
    intersection of `exchange.scope` and `grant.scopes`.
- **Error responses**:
  - `400` / `401` / `403` with `error: "invalid_client"` or
    `"unauthorized_client"` → resource server fails closed with `500`
    (`server_error`) without leaking resource-server credentials.
  - `400` / `401` / `403` with `error: "insufficient_scope"` → `403` with
    `WWW-Authenticate: Bearer error="insufficient_scope", ...`.
  - Other `400` / `401` / `403` (invalid, expired, revoked, wrong audience,
    disabled policy) → `401` with `WWW-Authenticate: Bearer error="invalid_token", ...`.
  - `429 Too Many Requests` → preserved as HTTP `429` with the upstream
    `Retry-After` header (when present) and `Cache-Control: no-store`.
  - Any `3xx` redirect, `5xx`, timeout, or malformed payload → fail closed with
    `500` (`server_error`), never following redirects.

## Operator guide

### Starting the resource server

Run either:

```bash
aurora-mcp serve --http
```

or directly against the compiled build:

```bash
node dist/http.js
```

### Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `AURORA_MCP_HTTP_ENABLED` | Yes | `false` | Must be `true` to opt in. Disabled by default. |
| `AURORA_API_URL` | Yes | — | AuroraCloud origin URL (`https://api.aurora.ink`). Used as both the OAuth issuer and MCP REST API base URL; must not include a path prefix. |
| `AURORA_MCP_RESOURCE_URL` | Yes | — | Explicit canonical external HTTPS endpoint ending in `/mcp` (e.g. `https://mcp.aurora.ink/mcp` or `https://mcp.example.com/mcp`). |
| `AURORA_MCP_OAUTH_RESOURCE_SERVER_ID` | Yes | — | Registered resource-server ID issued by AuroraCloud (no `:` or spaces). |
| `AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET` | Yes | — | Registered resource-server secret issued by AuroraCloud. Store in a secret manager; never commit or log. |
| `AURORA_MCP_ALLOWED_ORIGINS` | No | *(empty)* | Comma-separated exact browser origins (e.g. `https://claude.ai,https://chatgpt.com`). Empty fails closed for all requests carrying an `Origin` header; non-browser clients without `Origin` are allowed. Never accepts `*` or `null`. |
| `AURORA_MCP_HTTP_HOST` | No | `127.0.0.1` | Local bind address behind your TLS reverse proxy. |
| `AURORA_MCP_HTTP_PORT` | No | `8787` | Local listen port (`1`–`65535`). |
| `AURORA_REQUEST_TIMEOUT_MS` | No | `30000` | Upstream timeout (ms) for `/oauth/mcp/exchange` and AuroraCloud REST calls (`50`–`120000`). |
| `AURORA_MCP_MAX_BODY_BYTES` | No | `4194304` | Maximum JSON-RPC request body size in bytes (`1024`–`16777216`). |
| `AURORA_MCP_RESOURCE_NAME` | No | `Aurora MCP` | Display name advertised in RFC 9728 metadata. |
| `AURORA_MCP_TOOLSETS` | No | *(all)* | Optional comma-separated toolsets to expose over remote HTTP (same names as stdio; invalid names fail startup closed; `obsidian` remains disabled over HTTP). |
| `AURORA_MCP_READ_ONLY` | No | `false` | Optional `1` or `true` to hide and refuse all write tools over remote HTTP on both `tools/list` and `tools/call`. |
| `AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP` | No | `false` | **Local development only.** Allows `http://` URLs strictly on loopback (`localhost`, `127.0.0.1`, `[::1]`) and requires `AURORA_MCP_HTTP_HOST` to bind to loopback. Never enable in production. |

Do **not** set `AURORA_API_TOKEN`, `AURORA_WORKSPACE_ID`, `AURORA_API_EMAIL`,
`AURORA_API_PASSWORD`, or `AURORA_OBSIDIAN_VAULT_ROOT` on a remote HTTP
process; startup fails closed if any of them are present.

### Reverse proxy and TLS requirements

- Terminate TLS at your reverse proxy (Caddy, nginx, Envoy, cloud load
  balancer) and forward the canonical `Host` header unchanged so it matches
  `AURORA_MCP_RESOURCE_URL`.
- Forward only the canonical `/mcp` path and the RFC 9728 metadata path
  (`/.well-known/oauth-protected-resource/mcp`, or the path-inserted variant
  for prefixed deployments).
- Disable proxy response caching on `/mcp` and preserve `WWW-Authenticate` and
  `MCP-Protocol-Version` headers.
- Because the resource server is stateless:
  - `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed` after
    authentication.
  - Multiple replicas may run behind a load balancer without sticky sessions
    for normal MCP tool, resource, prompt, and completion calls (note that
    in-memory custom-database plans are instance-local and fail closed if
    `apply_custom_database_plan` lands on a different replica).

### Local loopback development only

For local integration testing against a local AuroraCloud instance or synthetic
issuer:

```bash
AURORA_MCP_HTTP_ENABLED=true \
AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP=true \
AURORA_API_URL=http://127.0.0.1:3000 \
AURORA_MCP_RESOURCE_URL=http://127.0.0.1:8787/mcp \
AURORA_MCP_HTTP_HOST=127.0.0.1 \
AURORA_MCP_HTTP_PORT=8787 \
AURORA_MCP_OAUTH_RESOURCE_SERVER_ID=local-dev-rs \
AURORA_MCP_OAUTH_RESOURCE_SERVER_SECRET=local-dev-secret \
aurora-mcp serve --http
```

Plaintext HTTP is rejected for any non-loopback host or non-loopback bind
address even when `AURORA_MCP_ALLOW_INSECURE_LOOPBACK_HTTP=true`.
