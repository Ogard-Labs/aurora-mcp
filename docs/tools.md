# Tools and scopes

Aurora MCP `0.5.0` exposes the tools below to a connected client. An
`aur_mcp_client_` credential can discover its independently granted workspaces
with `list_workspaces`; every workspace data call then selects one grant with
`workspace_id` or an unambiguous `workspace_alias`. A legacy `aur_mcp_` token
is pinned to its configured `AURORA_WORKSPACE_ID`.

Agents should start with the [Agent guide](agent-guide.md) for capability
selection, read/write boundaries, structured-result handling, citations, and
the approval-gated custom-database and Obsidian workflows.

## Prompts, resources, and completions

The server exposes static reference resources for visual authoring and catalog
documentation:

- `aurora://guides/artifacts` (and the workspace-scoped template
  `aurora://workspaces/{workspaceId}/guides/artifacts`) for Aurora's visual
  authoring contract (24 host CSS tokens such as `--content-bg` and
  `--surface`, artifact tiers `static-design` and `running-design`, zero-egress
  sandbox rules, 14 presentation layouts, and live E2EE status)
- `aurora://guides/tool-coverage` for implemented tool coverage and gaps
- `aurora://guides/workflow-recipes` for machine-readable workflow recipes
- `aurora://guides/custom-database-recipes` for starter custom-database schemas

Alongside `aurora://workspaces/{workspaceId}/projects/{projectId}/context` for
project context, these static reference resources remain readable even when the
`meta` toolset is excluded from `AURORA_MCP_TOOLSETS`. Guided prompts cover
project resumption (`resume_project`), custom databases
(`custom_database_design`), templates (`template_instantiation`), Obsidian
imports (`obsidian_import`), visual authoring (`create-visual-artifact`,
`create-interactive-tool`, `create-visual-deck`), and static reference lookup
(`mcp_tool_coverage`, `mcp_workflow_recipes`, `custom_database_recipes`).

The server advertises MCP argument completions for prompt and resource-template
arguments. Supported suggestions include granted workspace IDs/aliases,
project IDs/titles, custom-database recipe IDs, workflow/database `recipe_id`
values, existing object-type IDs/names, template IDs/titles, artifact
`theme_mode` values, and presentation `theme` values. Dynamic suggestions
require a previously resolved workspace argument in completion context and never
cross workspace grants. Results are filtered and capped at 100 values.
When a bounded backend page is not exhaustive, the completion sets `hasMore`
and omits an unknowable exact total so the client can ask the user to narrow the
typed fragment.

The protocol does not define completion requests for raw tool input schemas.
Direct tool callers should use `list_workspaces`, `list_object_types`,
`list_templates`, and bounded project discovery instead.

## Toolsets and read-only mode

By default the server exposes every toolset so existing configurations keep
working unchanged. To shrink the catalog sent to an agent or enforce a
read-only boundary at the server process:

- `AURORA_MCP_TOOLSETS`: comma-separated list of toolset names below (or `all`;
  unset or empty enables all toolsets). Unknown names or empty entries fail
  startup before connecting to AuroraCloud.
- `AURORA_MCP_READ_ONLY`: set to `1` (or `true`) to hide every write tool from
  `tools/list` and refuse calls to write tools with `permission_denied`. Set to
  `0` (or `false`, or leave unset) for normal read/write tool exposure.

Both settings are enforced on `tools/list` and `tools/call`: calling a hidden or
read-only-blocked tool returns a clear `permission_denied` error before any
workspace lookup or AuroraCloud request. Static reference resources
(`aurora://guides/tool-coverage`, `aurora://guides/workflow-recipes`,
`aurora://guides/custom-database-recipes`) and prompts remain available even
when `meta` is excluded.

| Toolset | Purpose | Tools |
| --- | --- | --- |
| `core` | Workspace discovery, members, object search, lookup, and object CRUD | `list_workspaces`, `list_workspace_members`, `search_objects`, `search`, `list_objects`, `list_recent`, `get_object`, `create_object`, `update_object`, `update_object_title`, `set_content`, `append_block`, `append_to_daily_note`, `set_property`, `delete_object`, `restore_object` |
| `tasks` | Task lists, statuses, filtered task queries, and task mutations | `list_task_lists`, `list_task_statuses`, `list_tasks`, `get_task`, `create_task`, `quick_add_task`, `create_tasks`, `update_task` |
| `planning` | Week planning and Canvas reading/creation | `list_week_plan`, `schedule_task_block`, `read_canvas`, `create_canvas` |
| `knowledge` | Workspace wiki search and source lookup | `wiki_search`, `wiki_get_page`, `wiki_related`, `wiki_recent`, `wiki_health`, `wiki_reindex`, `list_backlinks`, `list_comments` |
| `projects` | Bounded project resume packets and change cursors | `get_project_context`, `list_project_changes` |
| `databases` | Custom object types and additive schema planning | `list_object_types`, `plan_custom_database`, `apply_custom_database_plan`, `update_object_type`, `list_saved_views`, `run_saved_view` |
| `templates` | Reusable workspace templates | `list_templates`, `create_template`, `create_from_template` |
| `obsidian` | Local read-only Obsidian vault analysis and consent-gated import | `analyze_obsidian_vault`, `get_obsidian_import_plan`, `import_obsidian_vault`, `get_obsidian_import_status` |
| `artifacts` | ADR-46 visual artifacts and presentation decks | `get_artifact_capabilities`, `create_artifact`, `update_artifact`, `create_presentation`, `update_presentation` |
| `meta` | Static documentation tools for clients without MCP resource or prompt support | `get_mcp_tool_coverage`, `get_mcp_workflow_recipes`, `get_custom_database_recipes` |

## Scope catalog

| Scope | Permission |
| --- | --- |
| `read:objects` | Read object metadata, properties, types, and the token workspace's member records. This is the startup baseline. |
| `read:content` | Read object content and content-backed Canvas data. It does not grant object metadata access. |
| `search` | Use workspace knowledge search and related-source discovery. Combine it with the read scopes needed for returned data. |
| `read:tasks` | Read task lists, task metadata, week planning, and project task context. |
| `write:tasks` | Create or update task metadata and scheduling. It does not imply `read:tasks`. |
| `tasks` | Legacy compatibility scope that combines task reads and writes. It is not offered for new client grants. |
| `write:objects` | Create, rename, update properties on, or soft-delete objects. It does not grant reads. |
| `write:content` | Create or modify object content. It does not grant content reads. |

Scopes do not imply one another. AuroraCloud also enforces current workspace
membership and role. A viewer cannot write even if a token carries a write
scope.

The legacy `tasks` scope is compatibility-only and cannot be selected for new grants.
New grants use `read:tasks` and `write:tasks` so read-only agents never receive
task mutation permission accidentally.

`search_objects` and its `search` alias search object titles with `read:objects` only.
`wiki_search` searches workspace knowledge and requires `read:objects` plus `search`.
Use `read:content` as well when the workflow will open matching pages or read
their full text.

## Tool reference

The scope column lists the practical minimum for the tool's complete operation,
including object lookup and startup membership verification.

| Tool | What it does | Scopes |
| --- | --- | --- |
| `list_workspaces` | List only the workspaces independently granted to a client credential. Re-reads the live grant set from AuroraCloud. | Client credential; no workspace selector |
| `search_objects` | Search object titles, optionally by type. Supports opaque cursor pagination (`cursor`, `next_cursor`). | `read:objects` |
| `search` | **Deprecated** (scheduled for removal in the next minor release). Use `search_objects` instead. Supports opaque cursor pagination (`cursor`, `next_cursor`). | `read:objects` |
| `list_objects` | List object metadata, optionally by type. Internal `task_list`/`workspace_config` objects are never listed. Supports stable cursor pagination (`cursor`, `next_cursor`). | `read:objects` |
| `list_recent` | List recently updated objects. Supports stable cursor pagination (`cursor`, `next_cursor`). | `read:objects` |
| `wiki_search` | Search workspace knowledge and return source records. Supports cursor pagination (`cursor`, `next_cursor`) and adds a `note` pointing to `wiki_health` when empty/sparse and the index is stale or unavailable. | `read:objects`, `search` |
| `wiki_get_page` | Read one source; the client can omit full text from its result. | `read:objects`, `read:content` |
| `wiki_related` | Find sources related to an object. | `read:objects`, `search` |
| `wiki_recent` | List recently updated readable sources. Adds a `note` pointing to `wiki_health` when empty/sparse and the index is stale or unavailable. | `read:objects` |
| `wiki_health` | Inspect workspace knowledge-index health (status, indexed/eligible/stale counts, embedding state) and plain-language recovery advice for each recovery action. | `read:objects` |
| `wiki_reindex` | Repair stale or unindexed workspace knowledge documents (up to 25 per call) and return the reindexed count with refreshed health. Safe to repeat (`idempotentHint: true`, non-destructive). | `write:objects` (non-viewer role) |
| `list_backlinks` | List readable objects that link to a target object, with a short snippet around each link and cursor pagination. Flags encrypted linking pages without exposing ciphertext. | `read:objects`, `read:content` |
| `list_comments` | List comments on an object with author, timestamps, thread resolution state, and anchored block text. Flags encrypted comment bodies and anchors without exposing ciphertext. Supports cursor pagination. | `read:objects`, `read:content` |
| `list_saved_views` | List saved views configured on workspace database and collection objects with cursor pagination. Flags encrypted view configs without exposing ciphertext. | `read:objects`, `read:content` |
| `run_saved_view` | Execute a saved database or collection view query (filters, relative date tokens, sorts) and return bounded matching rows with cursor pagination. Flags encrypted values and suppresses stored computed shadows. | `read:objects`, `read:content` |
| `get_object` | Return one object's metadata, stored properties, bounded readable content (plain text or `format: "markdown"`, `max_chars`, `offset`, `section`, `fields`), and explicit unavailable states for computed fields that require trusted local evaluation. Its `updated_at` is the revision to pass back as `expected_updated_at` (include `properties` when using it for guarded writes). | `read:objects`; add `read:content` when reading content |
| `list_workspace_members` | List members and roles in the token workspace. | `read:objects` |
| `list_task_lists` | List task lists (Aurora's `task_list` objects, plus lists not yet converted from the legacy table). End-to-end encrypted list names are counted, not shown. | `read:objects`, `read:tasks` |
| `list_task_statuses` | Return the workspace's task statuses with their group (`todo`, `inProgress`, `done`), or Aurora's built-ins when the workspace's own cannot be read. | `read:objects`, `read:tasks` |
| `get_mcp_tool_coverage` | Describe implemented tool coverage and known gaps. | `read:objects` startup baseline |
| `get_mcp_workflow_recipes` | Return built-in workflow recipes and their scopes. | `read:objects` startup baseline |
| `list_object_types` | List custom object types and bounded schemas. | `read:objects` |
| `get_custom_database_recipes` | Return starter recipes for contacts, interests, equipment, subscriptions, and expenses. | `read:objects` startup baseline |
| `plan_custom_database` | Build a write-free, expiring, exact-hash plan for a recipe or arbitrary schema. | `read:objects` |
| `apply_custom_database_plan` | Apply the exact approved additive plan, reusing an exact type when possible. | `read:objects`, `write:objects`; add `write:content` when creating template content |
| `update_object_type` | Apply a validated additive object-type update. | `read:objects`, `write:objects` |
| `list_templates` | List reusable templates, optionally by object type. | `read:objects` |
| `create_template` | Create a reusable template with validated defaults and optional content. | `read:objects`, `write:objects`; add `write:content` for body content |
| `create_from_template` | Create an object and copy approved template content/defaults. | `read:objects`, `write:objects`, `write:content` |
| `analyze_obsidian_vault` | Read only the configured vault and create a reviewable import plan; no AuroraCloud writes. | `read:objects` plus local vault-root authorization |
| `get_obsidian_import_plan` | Read one bounded plan section; after restart, revalidate the authorized vault against private persisted plan metadata without writing. | `read:objects` plus local vault-root authorization |
| `import_obsidian_vault` | After explicit acceptance, advance one additive batch and never modify the source. Destination writes use stable IDs, but the batch-advancing tool call is non-idempotent. | `read:objects`, `write:objects`, `write:content` plus local vault-root authorization |
| `get_obsidian_import_status` | Read content-free journal progress, warning codes, and the next action. | `read:objects` plus local vault-root authorization |
| `list_tasks` | List tasks with status, status group, due date, priority, task list, assignees and labels, filtered by status, group, list, assignee (or `me`, which needs a user session; with an MCP client credential pass a name, email or id), label, due dates, overdue, due-date presence and recurrence. Completed tasks are left out unless asked for. Sorted by due date, update time or priority; pages with `next_cursor`. Searches the 500 most recently updated tasks with a fixed number of requests. | `read:objects`, `read:tasks` |
| `get_task` | Read one task with every field, names resolved, its description, recurrence rule and next occurrence (for a completed repeating task, the rule it ran on and the occurrence its completion created). Its `updated_at` is the revision to pass back to `update_task` as `expected_updated_at`, like `get_object`'s. | `read:objects`, `read:tasks` |
| `list_week_plan` | Read the Monday-start planning week and optional unscheduled tasks. | `read:objects`, `read:tasks` |
| `read_canvas` | Read Canvas cards, edges, references, frames, and warnings. | `read:objects`, `read:content` |
| `get_artifact_capabilities` | Read workspace visual artifact and presentation capabilities (tiers, theme modes, 24 host CSS tokens, 14 presentation layouts, runtime libraries, asset URI scheme, and E2EE status). | `read:objects` |
| `create_artifact` | Create a sandboxed `static-design` or `running-design` visual artifact with validated frames, HTML/CSS, optional JS (`running-design`), and optional `saved_state`. | `read:objects`, `write:objects`, `write:content` |
| `update_artifact` | Patch an existing artifact's title, `theme_mode`, `runtime_libs`, frames, or `saved_state`. Accepts `expected_updated_at`. | `read:objects`, `read:content`, `write:content`; add `write:objects` when renaming |
| `create_presentation` | Create a presentation deck using Aurora's 14 slide layouts (including `custom-html` sandboxed HTML/CSS slides) and 4 themes (`aurora`, `midnight`, `paper`, `sunset`). | `read:objects`, `write:objects`, `write:content` |
| `update_presentation` | Apply atomic slide operations (`add_slide`, `update_slide`, `remove_slide`, `move_slide`, `set_theme`) and optional rename to an existing presentation. Accepts `expected_updated_at`. | `read:objects`, `read:content`, `write:content`; add `write:objects` when renaming |
| `create_canvas` | Create a visual Canvas board with auto-laid-out or positioned cards, edges, and frames. | `read:objects`, `write:objects`, `write:content` |
| `get_project_context` | Load a bounded, citation-ready project resume packet. | `read:objects`; add `read:content`, `read:tasks`, and `search` for all optional sections |
| `list_project_changes` | Read bounded project changes after a required cursor. | `read:objects` |
| `schedule_task_block` | Schedule a task or create a task-backed time block. | `read:objects`, `read:tasks`, `write:tasks`, `write:objects` |
| `create_object` | Create a non-task object. Refuses `task`, internal `task_list`/`workspace_config` and retired `research_*` types. | `read:objects`, `write:objects` |
| `create_task` | Create a task and its task properties. | `read:objects`, `write:tasks`, `write:objects` |
| `quick_add_task` | Parse a one-line quick-add task string (dates, times, `#tags`, `@assignee`, `!priority`, `/list`, `*status`) in English (`en`) or Norwegian (`nb`), resolve workspace lists/members/statuses, and create the task. Pass `dry_run: true` to return only the parsed fields without writing. | `read:objects`, `read:tasks`, `write:tasks`, `write:objects` (`read:objects`, `read:tasks` for `dry_run: true`) |
| `create_tasks` | Create up to 25 tasks in one call. Prevalidates every item before writing anything and returns per-item results (`created`, `error`, or `skipped`). | `read:objects`, `read:tasks`, `write:tasks`, `write:objects` |
| `update_task` | Update fields on an existing task. Completing a recurring task creates its next occurrence, as Aurora does. | `read:objects`, `read:tasks`, `write:tasks`, `write:objects` |
| `update_object_title` | **Deprecated** (scheduled for removal in the next minor release): rename an object. Use `update_object` instead. | `read:objects`, `write:objects` |
| `update_object` | Rename an object and/or replace its content (plain text by default, or Markdown with `format: "markdown"`). | `read:objects`, `write:objects`; also `read:content`, `write:content` when replacing content |
| `set_content` | Replace an object's content from plain text (default) or Markdown (`format: "markdown"`). | `read:objects`, `read:content`, `write:content` |
| `append_block` | Append plain-text paragraphs (default) or Markdown blocks (`format: "markdown"`) to an object without replacing existing blocks. | `read:objects`, `read:content`, `write:content` |
| `append_to_daily_note` | Find or create the `YYYY-MM-DD` daily note (default today in `time_zone`) using Aurora's identity (`daily` or legacy `note`, icon `📅`) and append plain-text paragraphs or Markdown blocks (`format: "markdown"`). | `read:objects`, `read:content`, `write:content`; add `write:objects` when creating a missing daily note |
| `set_property` | Set a generic object property. | `read:objects`, `write:objects` |
| `delete_object` | Soft-delete an object to trash. | `read:objects`, `write:objects` |
| `restore_object` | Restore a soft-deleted object; reports whether the state changed. | `read:objects`, `write:objects` |

### Cursor pagination and bounded reads

`list_objects`, `list_recent`, `search_objects`, `search`, `wiki_search`,
`list_tasks`, `list_backlinks`, `list_comments`, `list_saved_views`, and
`run_saved_view` accept an optional opaque `cursor` and return `next_cursor`
(`string | null`) plus an optional `remaining` count. Cursors encode the query
fingerprint, sort order, page/offset, and a snapshot `updated_at` ceiling
captured on page 1, so new edits do not shift later pages and a cursor from one
query or workspace is rejected if reused on another. Text output ends with
`… N more (use cursor …)` when more pages remain.

`wiki_search`, `search_objects`, `search`, and `list_backlinks` pass `offset`
and `updatedBefore` to AuroraCloud to paginate stably past 50 items, with clean
backward-compatible fallbacks for older servers. `search_objects` and `search`
use the `read:objects`-only `/api/mcp/workspaces/:workspaceId/objects/search`
endpoint (falling back on `404` to knowledge search on older servers).

`get_object` bounds content output to prevent large pages from filling agent
context:

- `max_chars` (default `20000`, max `200000`): maximum content characters returned per call.
- `offset` (default `0`): character offset to resume reading from.
- `section`: heading title to extract just that section (up to the next heading of the same or higher level) before applying `offset` and `max_chars`.
- `fields`: optional subset array (`metadata`, `properties`, `content`; default all three). Omitting `content` skips content fetches and `read:content`; omitting `properties` skips property fetches.

When content is sliced, the structured result sets `truncated: true`,
`total_chars`, and `next_offset`, and text output ends with
`… truncated (N of M chars, use offset K)`. Small objects read with defaults
return their full content with `truncated: false` and unchanged text formatting.

### Knowledge index health, backlinks, comments, and saved views

- `wiki_health` inspects AuroraCloud's knowledge index status (`current`,
  `indexing`, `stale`, `disabled`, `encrypted_locked`, `provider_missing`,
  `offline_unavailable`, `unsupported`) and returns plain-language advice for
  each recovery action (`none`, `reindex`, `open_settings`, `unlock_workspace`).
- `wiki_reindex` repairs up to 25 stale or unindexed objects per call and
  returns `reindexed_count`, `failed_count`, and the refreshed health snapshot.
  It requires `write:objects` and a non-viewer role, and is safe to repeat.
- `wiki_search` (on page 1) and `wiki_recent` perform at most one best-effort
  health check when results are empty or sparse (`<= 2` items) and attach a
  short `note` pointing to `wiki_health` only when the index is stale or
  unavailable.
- `list_backlinks` uses AuroraCloud's paginated backlinks endpoint
  (`/api/mcp/workspaces/:workspaceId/objects/:objectId/backlinks`), covering
  all readable non-template, non-hidden object types (pages, notes, daily
  notes, tasks, projects, custom object types, and database rows) plus
  non-encrypted database `relation_edges` with server-computed snippets,
  per-source `updated_at` pagination past 50 items, and encrypted-source flags
  without leaking ciphertext. Older servers without the endpoint fall back
  cleanly on `404`.
- `list_comments` reads non-deleted comments on an object with member/guest
  author resolution, thread resolution inheritance (`include_resolved`), and
  anchored block text (`block_id`), flagging encrypted bodies and anchors.
- `list_saved_views` and `run_saved_view` inspect and evaluate saved views on
  workspace `database` and `collection` objects (including relative date tokens
  such as `@today` and `@thisWeek`), flagging encrypted configs/values and
  suppressing stored computed (`formula`/`rollup`) shadow values.

### Revisions and dry runs

`update_object`, `set_content`, `set_property`, `update_task`, `update_artifact`,
and `update_presentation` accept an
optional `expected_updated_at`: the `updated_at` that `get_object` (or, for a task, `get_task`) returned.
When the object or any of its properties changed since, the tool writes
nothing and returns `{ "type": "error", "code": "conflict", "current_updated_at": … }`.
Read the object again, show the person what changed, then retry with the new
value. The content, title and property rows a guarded write replaces also
carry AuroraCloud's `_expected_record` precondition, so a change that lands
after the check is refused the same way. That includes each `update_task`
field (status, priority, due date and so on).

An edit that touches several rows writes them one at a time, because
AuroraCloud has no batch that applies them together. If a later row is
refused, the conflict error lists the fields already saved in
`saved_fields`, and its `current_updated_at` is the revision after those
writes. A field stored in two rows (labels or assignees, with their legacy
row) is listed in `partly_saved_fields` when only its first row landed.
`update_task` writes the title first and the status last, so a conflict never
leaves a recurring task marked done without its next occurrence.

`set_content` and `update_object` also accept `dry_run: true`. The result is
`{ "type": "dry_run", … }` with the old and new title and a content summary
(block and character counts, first changed lines, and `replaced_formatting`:
the headings, marks, embeds and other nodes the replacement would
drop, even where the text is the same). Nothing is written. Leaving
`dry_run` out, or passing `false`, writes; any value other than `true` or
`false` is refused as invalid input.

When a new daily note is created but the content write cannot be confirmed,
the error identifies the note. Inspect it before trying again. Aurora keeps
the note because another editor or the original write may already have saved
content there.

### Markdown support and fallbacks

`set_content`, `update_object`, `append_block`, `append_to_daily_note`, and
`get_object` accept an optional `format` argument: `"text"` (the default) or
`"markdown"`.

- **Plain text (`format: "text"` or omitted)** behaves identically to earlier
  versions: writes store each newline-delimited line as a plain paragraph
  without parsing Markdown syntax, and `get_object` returns plain text.
- **Supported Markdown elements** with stable block-to-Markdown round-tripping:
  - Headings (`#` through `######`, levels 1–6)
  - Paragraphs and inline marks (`**bold**`, `*italic*`, `~~strikethrough~~`,
    inline `` `code` ``)
  - Links (`[label](href)`) with safe destinations (`http:`, `https:`,
    `mailto:`, `tel:`, `aurora-asset:`, or relative `/`, `./`, `../`, `#` paths)
  - Bullet lists (`-`, `*`, `+`), ordered lists (`1.`, `2)`), and checklists
    (`- [ ]`, `- [x]`)
  - Fenced code blocks (` ```lang ` … ` ``` `)
  - Blockquotes (`>`)
  - GFM pipe tables (with `\|` escaping inside cells)
  - Horizontal rules (`---`, `***`, `___`)
- **Unsupported elements and fallbacks** (never an error):
  - On Markdown writes, unsupported syntax — raw HTML blocks/tags, Markdown
    images `![alt](url)` (use Obsidian import or attachment upload for assets),
    footnotes (`[^1]`), reference-style links (`[text][id]`), definition lists,
    setext headings, nested sublists (flattened to list items), math blocks
    (`$$...$$`), and wiki-links (`[[Page]]`) — becomes plain paragraphs or
    readable text rather than failing. Links with unsafe schemes such as
    `javascript:` or `data:` keep their readable label as plain text without a
    link mark.
  - On `get_object` with `format: "markdown"`, Aurora-specific or unknown rich
    nodes (such as callouts, columns, toggles, math/diagram blocks, or custom
    embeds) fall back to their readable text; images and attachments render as
    standard Markdown image/link syntax when a URL is present; non-editor
    structured objects (`artifact`, `presentation`) keep their safe summary.
  - `append_block` and `append_to_daily_note` preserve all existing rich or
    unsupported blocks in the document untouched and refuse to modify
    end-to-end encrypted content or non-document content (`artifact`,
    `presentation`, `canvas`).

## Safer workflow recipes

Start read-only and ask the client to show its proposed changes before granting
write access.

`get_mcp_workflow_recipes` returns machine-readable `approvalMode`,
`writeBoundary`, `stopConditions`, and `expectedResultTypes` fields alongside
scopes, ordered tools, goals, and prompt text. Agents should treat those fields
as execution constraints, not suggestions.

| Workflow | Scopes | Suggested first request |
| --- | --- | --- |
| Connection check | `read:objects` | "List five object titles and IDs; do not modify anything." |
| Research synthesis | `read:objects`, `read:content`, `search` | "Find relevant sources, cite their object IDs, and list uncertainty." |
| Weekly review | `read:objects`, `read:content`, `search`, `read:tasks` | "Summarize recent sources and outstanding tasks without making changes." |
| Task triage | `read:objects`, `read:tasks` | "Propose task field updates but do not apply them." |
| Confirmed task edits | `read:objects`, `read:tasks`, `write:tasks`, `write:objects` | "Apply only the task changes I explicitly approve." |
| Custom database design | `read:objects` first; add `write:objects` / `write:content` for apply | "Use the closest recipe, show the exact additive plan, and wait for my approval before applying it." |
| Template instantiation | `read:objects`; add `write:objects`, `write:content` for creation | "Resolve one template, show its exact ID and optional planned object ID, and wait for approval before creating." |
| Obsidian dry run | `read:objects` plus local vault authorization | "Analyze the configured vault, show the plan and warnings, and do not import." |
| Approved Obsidian import | `read:objects`, `write:objects`, `write:content` | "After my later acceptance, import bounded batches with this exact plan ID/hash and report status." |
| Visual artifact authoring | `read:objects` first; add `write:objects`, `write:content` (and `read:content` for updates) | "Inspect artifact capabilities, propose the artifact design and tier, and wait for my approval before writing." |
| Visual presentation authoring | `read:objects` first; add `write:objects`, `write:content` (and `read:content` for updates) | "Inspect presentation layouts and theme options, outline the slide plan, and wait for my approval before writing." |

Tool annotations mark every tool that replaces or removes data with
`destructiveHint: true`: `set_content`, `update_object`, `update_object_title`,
`set_property`, `update_task`, `schedule_task_block`, `update_artifact`,
`update_presentation`, and `delete_object`.
`create_template`, `create_from_template`, `update_object_type` and
`apply_custom_database_plan` are marked destructive too: a reused template or
object ID rewrites its content and property values, and a type update can
rename a type or clear its icon or colour.
Clients that confirm destructive calls ask before these run. Tools that only add
(`create_object`, `create_task`, `quick_add_task`, `create_tasks`,
`create_artifact`, `create_presentation`,
`create_canvas`, `append_block`, `append_to_daily_note`, `restore_object`, `wiki_reindex`,
`import_obsidian_vault`) are not marked destructive. `openWorldHint` is `false` for every tool, since each one works on
the person's own workspace or local vault.

`delete_object` is a write operation even though Aurora uses reversible
soft deletion. It stays marked destructive, because it takes the object out of
view.
Use `restore_object` for an explicitly identified trashed object; repeated calls
are safe and report `changed: false` when the object is already active.

The Obsidian compatibility `confirmed: true` field is a two-turn signal for
clients without MCP form elicitation, not cryptographic proof. Native client
confirmation UI remains authoritative when available. See
[Obsidian import](obsidian-import.md) before enabling the local root.
