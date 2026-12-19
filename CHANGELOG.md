# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

## [0.5.0] - 2026-12-19

### Added

- Visual artifacts, presentations, and canvas authoring tools (#76). Added
  `get_artifact_capabilities`, `create_artifact`, `update_artifact`,
  `create_presentation`, `update_presentation`, and `create_canvas`, along with
  the `create-visual-artifact`, `create-interactive-tool`, and
  `create-visual-deck` prompts and `aurora://guides/artifacts` /
  `aurora://workspaces/{workspaceId}/guides/artifacts` resources.

- Toolsets, read-only mode, and static documentation resources/prompts (#52).
  `AURORA_MCP_TOOLSETS` accepts a comma-separated list of toolsets (`core`,
  `tasks`, `planning`, `knowledge`, `projects`, `databases`, `templates`,
  `obsidian`, `artifacts`, `meta`; unset or `all` keeps the full catalog
  unchanged) and `AURORA_MCP_READ_ONLY=1` hides every write tool and refuses
  calls to them with `permission_denied`. Both are enforced on `tools/list` and
  `tools/call`, fail startup closed on invalid values, are exposed in
  `mcpb/manifest.json` user config, and are documented as server-enforced
  presets in `docs/agent-profiles.md` and `docs/tools.md`. Static reference
  content is now also served as `aurora://guides/tool-coverage`,
  `aurora://guides/workflow-recipes`, and
  `aurora://guides/custom-database-recipes` resources and matching prompts
  (`mcp_tool_coverage`, `mcp_workflow_recipes`, `custom_database_recipes`),
  while keeping the three tools in the `meta` toolset for clients without
  resource or prompt support.

- Install experience and `.mcpb` release attachments (#59). The release
  workflow now builds `aurora.mcpb`, generates and verifies
  `aurora.mcpb.sha256`, supports a tag-free read-only `workflow_dispatch` dry
  run that checks attachment readiness without publishing, and attaches both
  files to tagged GitHub Releases (`v*` tags remain the only publish trigger).
  `README.md` links the latest `.mcpb` download, `docs/setup.md` adds Cursor
  and VS Code sections with JSON configs and one-click install links, and
  `scripts/docsContract.test.mjs` checks the pinned package version across
  every install snippet and link.

- Cursor pagination, bounded reads, and unified cursors (#53). List, search,
  and task tools share snapshot-pinned cursor pagination past 50 results via
  AuroraCloud search and `read:objects` title-search pagination, and
  `get_object` adds `max_chars`, `offset`, `section`, and `fields` selection
  compatible with both plain text and Markdown output.

- Knowledge index health, reindex, and read context (#54, #61). Added
  `wiki_health`, `wiki_reindex`, `list_backlinks`, `list_comments`,
  `list_saved_views`, and `run_saved_view` with E2EE and teamspace safety.

- Quick capture and Markdown authoring (#55, #56). Added `quick_add_task`,
  `create_tasks`, and guarded `append_to_daily_note`, plus `format: "markdown"`
  input/output across `get_object`, `set_content`, `update_object`, and
  `append_block` with non-doc and optimistic-revision protection.

- Bounded retries, redacted diagnostics, and `aurora-mcp doctor` (#57, #58).
  Safe requests retry on `429`/`5xx` within a deadline honoring `Retry-After`
  without duplicating user writes; MCP `logging`, `AURORA_MCP_DEBUG=1`, and
  `aurora-mcp doctor` redact all Aurora and OAuth token prefixes and secrets.

- Opt-in remote Streamable HTTP transport with AuroraCloud OAuth 2.1 (#60).
  Supports both Aurora-hosted and self-hosted MCP deployments with protected
  resource metadata discovery, per-tool scope enforcement, toolset/read-only
  filtering, and per-client isolation; disabled by default
  (`AURORA_MCP_HTTP_ENABLED=false`).

- AuroraCloud drift guard (#49). Every AuroraCloud data shape the server
  relies on now lives in one contract file, `src/auroraContract.ts`, with the
  auroradocs file and source text that define it. `scripts/auroraDrift.mjs`
  checks a read-only auroradocs checkout against it and names each entry that
  drifted; run it by hand with `pnpm drift --auroradocs <checkout>`. An
  on-demand workflow runs an extended read-only live smoke
  (`list_task_lists`, `list_task_statuses`, `list_objects`, `wiki_search`) and
  reports failures in one issue, with only a sanitized summary (the
  repository is public). `pnpm check` stays offline. A knowledge answer
  without its `items` list, or with a source row the server cannot read, is
  now an error, not an empty result.

- `list_tasks` and `get_task` (#50). `list_tasks` answers "what is overdue",
  "what is assigned to me" or "what is in list Work" in one call: compact rows
  with status and its group, due date, priority, task list and assignee names,
  labels and whether the task repeats, filtered by status, status group, list,
  assignee (`me` too), label, due dates, overdue, due-date presence and
  recurrence, sorted and paged with a cursor tied to its query. Completed
  tasks (a done-group status) are left out unless asked for. The number of
  requests does not grow with the page size. `get_task` adds the description,
  the recurrence rule and the next occurrence, and its `updated_at` is the
  revision to pass to `update_task` as `expected_updated_at`. End-to-end
  encrypted values are not shown; their fields are listed in
  `encrypted_fields`. A completed repeating task still counts as repeating
  and shows the rule it ran on; a reopened one does not, and `recurring` is
  null when encryption hides the answer. A name two lists or two members
  share is refused, here and in `create_task` and `update_task`; pass the id
  or email. A list whose name is encrypted can be named
  by its exact id. `me` needs a user session: with an MCP client credential,
  pass your name, email or id.

- Safe edits over a page someone else may be changing (#51). `get_object` now
  returns `updated_at`: the latest change time of the object and its
  properties. Pass it back as `expected_updated_at` to `update_object`,
  `set_content`, `set_property` or `update_task`; if the page changed since,
  nothing is written and the call returns a `conflict` error with the
  current `current_updated_at`. The rows the write replaces are also guarded
  on AuroraCloud (`_expected_record`), so a change that lands between the
  check and the write is refused too, for each `update_task` field as well.
  An edit that writes several rows and is refused partway names the fields
  already saved in `saved_fields` (and any only partly saved in
  `partly_saved_fields`). `update_task` writes the title first and the status
  last. `get_object` reads the object again if it or its properties
  changed while being read, so its `updated_at` always matches the title,
  body and properties it returns.
- `dry_run: true` on `set_content` and `update_object` returns what would
  change (title, block and character counts, first changed lines, and the
  formatting and embeds a plain-text replacement drops) and writes nothing.

### Changed

- Tool annotations now tell clients which tools replace or remove data
  (#51). `set_content`, `update_object`, `update_object_title`,
  `set_property`, `update_task` and `schedule_task_block` are marked
  destructive, as `delete_object` already was, so clients that confirm
  destructive calls ask before they run. So are `create_template`,
  `create_from_template`, `update_object_type` and
  `apply_custom_database_plan`: a reused template or object ID rewrites its
  content and property values, and a type update can rename a type or clear
  its icon or colour. Tools that only add
  (`create_object`, `create_task`, `append_block`, `restore_object` and the
  Obsidian import) are not.
- `openWorldHint` is now `false` for every tool: each one works on the
  person's own Aurora workspace or local vault, not the open web.

### Deprecated

- `search` (alias for `search_objects`) and `update_object_title` (subset of
  `update_object`) are deprecated and scheduled for removal in the next minor
  release (#52). Both remain in the default catalog and continue to work until
  then.

### Security

- Updated `@modelcontextprotocol/server` and `@modelcontextprotocol/client` to
  `^2.3.1`, pinned `cross-spawn` to `>=7.1.1 <8`, and removed obsolete v1
  transitive override pins (#77).

## [0.4.0] - 2026-10-29

### Changed

- The package is now `@ogard-labs/aurora-mcp`; `@henrikogard/auroradocs-mcp` is
  deprecated and gets no further releases. Replace it with
  `@ogard-labs/aurora-mcp@0.4.0` in client configurations. The `aurora-mcp`
  executable, server identity and state directory are unchanged.
- The repository moved to Ogard-Labs/aurora-mcp.
- The MCP bundle is named `aurora`.
- Internal implementation plans under `docs/superpowers` are no longer included
  in the npm package. They stay in the repository.

## [0.3.1] - 2026-10-29

Brings the server in line with AuroraCloud changes since 0.3.0. The legacy
`task_lists` collection is due to be removed from AuroraCloud; 0.3.0 depends
on it, so update before then.

### Fixed

- Task lists are read from Aurora's `task_list` objects instead of the frozen
  legacy `task_lists` table, so lists created or renamed in the app since the
  switch are listed and can be used by `create_task` and `update_task`. Lists
  not yet converted are still read from the legacy table while it exists.
  `task_list_id` is written as text, as the app reads it. End-to-end encrypted
  list names are counted and explained instead of shown (#35).
- Task statuses come from the workspace's synced status settings, falling back
  to Aurora's built-ins `Backlog`, `Todo`, `In Progress` and `Done`. The wrong
  `To Do`, `In Review` and `Cancelled` are gone. `list_task_statuses` reports
  each status's group (`todo`, `inProgress`, `done`), a task counts as complete
  when its status is in the done group, and unknown statuses are rejected
  (#36).
- Completing a recurring task with `update_task` creates its next occurrence
  the same way the app does, with the same occurrence id, so the series no
  longer stops and nothing is created twice (#39).
- Aurora's hidden `workspace_config` and `task_list` objects no longer appear
  in `list_objects`, `list_recent`, search or `get_object`, and cannot be
  edited or deleted by id (#37).
- `create_object` refuses `task_list`, `workspace_config` and the retired
  Research Studio types (`research_*`), which are also no longer offered as
  custom-database relation targets (#38).
- Clear errors for an unconfirmed email address
  (`email_verification_required`), for a role that may read but not change an
  object (`write_refused`), and for retired AuroraCloud resources (410 Gone,
  no longer retried) (#40).
- Task assignees and labels are written the way the app stores them: assignees
  as comma-separated user ids in `assignee`, labels comma-separated in `tags`.
  Earlier versions wrote JSON under `assignees` and `labels`, which the app did
  not show. Values in the app's format are now read, and empty lists clear the
  field. Labels written by earlier versions are moved to `tags` the next time
  the task is changed. Assignees written by earlier versions are shown until
  assignees are next set, and are then replaced (#47).

### Changed

- `list_task_statuses` is now workspace-scoped and adds `status_definitions`
  and `source` to its result; `update_task` may return `next_occurrence`.
- Renamed the product to Aurora in descriptions, diagnostics, the desktop
  extension display name and the docs. Connection examples and the desktop
  extension default now use `https://api.aurora.ink`; configurations using
  `https://api.auroradocs.eu` keep working. The npm package, `aurora-mcp`
  executable, extension name, server identity and state directory are unchanged.
- The security and conduct contact is now `contact@aurora.ink`.
- Setup examples register the server as `aurora` instead of `auroradocs`, and
  the desktop extension pack command writes `aurora.mcpb`. Existing client
  entries named `auroradocs` keep working; the name is only a local alias.
- Pinned `zod` to 4.6.6 (GHSA-mrhx-c7xc-m3w5, memory exhaustion on oversized
  constrained collections) and moved the dependency overrides from
  `package.json` to `pnpm-workspace.yaml`, which pnpm 11 reads.

## [0.3.0] - 2026-09-05

### Added

- Speak MCP revision 2026-07-28 on stdio while still serving 2025-era clients
  from the same process.
- Persist custom-database plans in `AURORA_MCP_STATE_DIR` so apply survives an
  MCP process restart. Malformed apply `plan_id` values are non-retryable
  `invalid_input`, not internal failures.
- Re-fetch client workspace grants on `list_workspaces` and when a selector
  misses the in-process snapshot.
- Report Obsidian import progress on the originating tool call when the client
  sends a progress token.
- Ship a Claude Desktop `.mcpb` manifest and `pnpm pack:mcpb` packager.

### Changed

- Replaced `@modelcontextprotocol/sdk` 1.x with the v2 `@modelcontextprotocol/server`
  package and `serveStdio`.
- Obsidian import consent now uses Multi Round-Trip Requests (`input_required`)
  on 2026 clients. 2025 form elicitation is served by the SDK shim. Clients
  that advertise no elicitation still use `confirmed: true`.

## [0.2.1] - 2026-08-17

### Added

- Added additive custom object-type and reusable-template tools, including
  starter recipes for contacts, interests, equipment, subscriptions, and
  expenses plus arbitrary reviewable schemas.
- Added a local, analyze-first Obsidian vault importer with safe YAML/Markdown
  and JSON Canvas conversion, wiki-link and attachment mapping, bounded plans,
  explicit MCP elicitation or two-turn compatibility consent, resumable batches
  with stable destination IDs and idempotent attachment uploads, and content-free
  private journals.
- Added `custom_database_design` and `obsidian_import` prompts plus coverage and
  workflow-recipe guidance for agents.
- Added MCP prompt/resource argument completions for authorized workspaces,
  projects, custom-database recipes/object types, and templates, plus the
  approval-gated `template_instantiation` prompt.
- Added idempotent `restore_object` support for recovering soft-deleted objects
  with an explicit changed/already-active result.

### Changed

- Added MCP initialization instructions and a packaged agent guide covering
  capability discovery, explicit workspace selection, structured results,
  citations, read-before-write behavior, exact-plan approval, and untrusted
  workspace/vault content.
- Enriched machine-readable workflow recipes with approval mode, allowed write
  tools/rules, stop conditions, expected structured result types, and current
  split task scopes.
- Documented and contract-tested the release gate that requires a package/tag
  version match and creates the npm package and GitHub Release from the same
  tag.
- Updated the MCP SDK to 1.30.0 and refreshed its patched production
  transitive dependencies so the Node 20/22 CI audit is clean.
- `get_object` no longer returns legacy stored formula/rollup display strings,
  including scalar-mislabeled shadows whose keys are known-computed from the
  custom-type schema. Known computed fields are reported as unavailable because
  the remote MCP server cannot run AuroraDocs' trusted local evaluator;
  freeform database rows also expose an explicit incomplete computed-schema
  status.

### Fixed

- Kept client-grant object, content, and property operations workspace-scoped,
  treated the API's missing-record workspace response as a safe absent object,
  and made resumable Obsidian content upserts work with the documented
  least-privilege import scopes.
- Hardened Obsidian import prerequisites and recovery: failed custom types or
  parent containers no longer downgrade or flatten entries, failed entries no
  longer strand later batches, attachment failures remain retryable and prevent
  false completion, quota preflight counts only pending uploads, and approved
  plans resume from private persisted metadata after an MCP restart.
- Made `unsupported_policy: skip` omit dynamic Markdown fallbacks and unsupported
  Canvas nodes, preserved Canvas-only folder hierarchy and merged-group schemas,
  stripped Markdown image titles before attachment lookup, and marked each
  batch-advancing import call non-idempotent at the MCP tool boundary.
- Filtered templates before pagination, copied all 64 bounded template defaults,
  normalized null optional fields for stable retries, and preserved existing
  requiredness during additive schema updates.
- Skipped unimportable frontmatter keys while preserving template identity,
  bounded aggregate vault source memory, blocked ignored-path attachments,
  keyed duplicate-byte attachments by path, verified live bytes, persisted the
  canonical upload URL, stored Canvas dimensions compatibly, resolved local
  Markdown links, rejected unsupported template default types before writes,
  cleared obsolete property columns, and paged through all object types.
- Kept inferred frontmatter values out of persisted schemas, validated merged
  schemas before approval, held Canvas content until every referenced attachment
  completed, and returned an actionable stale-plan error after restart drift.
- Paged task properties and planning tasks across bounded collection pages,
  filtered templates before applying list limits, and cleared legacy property
  fallback columns when task fields are reset.
- Allowed knowledge results with unknown timestamps to satisfy their published
  output schema and kept the production live-smoke command usable outside tests.

### Security

- Resolved audited transitive `fast-uri` host-confusion and Hono static-server
  path-traversal advisories in the production dependency graph.
- Obsidian access requires one explicit absolute root, stays read-only, rejects
  symlinks/traversal/root replacement, performs no external fetches, and fails
  closed before AuroraCloud writes on stale plans, missing scopes, viewer role,
  E2EE, quota, or storage failures.

## [0.2.0] - 2026-07-16

### Added

- Added independently granted workspace discovery with explicit workspace
  selection for every multi-workspace operation.
- Added bounded `get_project_context` and `list_project_changes` Resume tools,
  the `resume_project` prompt, and the project-context resource template.
- Added read-only Hermes and OpenClaw agent profiles and packaged public setup
  documentation.

### Changed

- Added bounded integer validation and server-side pagination for list and
  search requests.
- Added structured MCP output schemas, `structuredContent`, and accurate tool
  effect annotations.
- Preserved permission, rate-limit, network, and server failures and exposed
  truthful content availability states instead of returning misleading empty
  results.
- Redacted user, workspace, credential, and upstream response details from
  normal lifecycle diagnostics.

### Upgrade notes

- Multi-workspace mode uses an `aur_mcp_client_...` credential plus explicit
  owner-approved workspace grants. Existing legacy workspace tokens remain a
  separate compatibility path; follow the migration guidance in `docs/setup.md`.
- The companion AuroraCloud policy, client/grant, migration, and
  project-context APIs are deployed, and the production grant lifecycle has
  passed end-to-end verification.
