# Progressive gateway usage

The client sees four tools: `spotultra_call` calls a tool of any server, `spotultra_query` runs a SQL, KQL or DAX statement on one item, `spotultra_search` finds servers, their instructions and REST operations, and `spotultra_status` reports setup and data state. Adding a catalog entry does not add a client-facing tool or preload its schemas into the client's context.

Register the server with your MCP client as described in the [setup guide](setup.md#what-setup-configures). Every `spotultra_call` request, and `spotultra_search` for the server directory or REST operations, requires a ready `spotultra-data` directory, created by `spotultra-mcp setup`. The gateway reaches `spotultra/api-operations` when the installed corpus in `spotultra-data/_operations` or an explicitly configured corpus root is available; call its eight `operation_*` tools through `spotultra_call`. Saved responses live under `spotultra-data/downloads`, and the tool returns their paths. See [API operations](api-operations.md).

`spotultra_status` reports the current data state and file paths as `data_state`, `downloads`, and `files_to_send`. `files_to_send` is the default folder for files sent in a request body: a relative path is looked up there, and a file anywhere else is given by its full path and read where it is, with the access of the account that runs the MCP. When the directory is unavailable, `spotultra_call` returns `data_folder_required` and `spotultra_status` gives the setup step under `to_do`.

## Find a server

```json
{ "mode": "servers" }
```

Returns every server with its tool names and when to use it.

## Read a server's or tool's instructions

```json
{ "mode": "servers", "server_id": "microsoft/powerbi", "tool": "ExecuteQuery" }
```

With only `server_id`, the reply is the server's instructions; with `tool`, that tool's; add `parameter` (for example `["daxQueries"]`) for those parameters' details. An unknown server or tool is refused with the valid names.

These are the stored documents (`"source":"offline"`, the default). With `"source":"live"` and a `server_id`, the gateway asks that server itself for its current instructions, tools and full input schemas, narrowed by `tool` and `parameter`. It uses the same server lookup, `context` rule and errors as `spotultra_call`, so an item-scoped server needs its `context`.

## Find a REST operation

```json
{ "mode": "operations", "dimensions": ["list", "report", "whole", null, "workspace", null, "user"], "limit": 10 }
```

Searches the operations corpus by `dimensions`, seven values in the order `action`, `resource`, `part`, `parent`, `scope`, `selection`, `access`, or by `path`, `domain` or `method`; `offset` and `limit` page the results. The reply lists operations as a table with their source operations in `source_lists`, follow-ups in `produced_for` and the inputs `operation_plan` looks up from a name in `by_name`; `operation_search` through `spotultra_call` returns the same shape. Each result's `plane/id`, for example `fabric/567`, is the `id` for `operation_call`.

## Call a tool

```json
{ "server_id": "microsoft/fabric-core", "tool": "list_workspaces" }
```

Send `server_id`, `tool` and `arguments` (left out when the tool takes none). Item-scoped servers also need `context` with their declared `workspaceId` and `itemId` UUIDs; a refused context field reports the server's `accepted_context`. The Eventhouse item endpoint expects a KQL database identifier. The gateway reads the tool's current definition, validates the arguments against its schema and invokes once; it never replays a call. An unknown tool is refused with `tool_not_found`, whose `tools` lists the server's tool names; `arguments_invalid` lists its violations as a table whose `path` names the member, including the declared member a supplied one matches apart from letter case. The schema values the rows refer to are stated once in `schema_parts`, and notes once in `notes`. A key such as `s1` names a `schema_parts` entry, a `/` suffix is a JSON Pointer into it, and `n1` names a `notes` entry. Provider kind and catalog provenance are separate facts, and neither grants authorization.

A call returns the upstream result's own content blocks, in order, as the MCP tool result's content, with the upstream's `isError` as the MCP `isError`. There is no wrapper. A text block that is a JSON object or list is compacted: spacing between its values is removed, and a character written as an escape it does not need, such as `\u0060`, is written as itself. Its values, numbers, key order and repeated keys stay as the upstream wrote them. A list that the server's definition names under `tables` for the tool, such as the `Paths` of `onelake_list_files` and the `value` of `search_catalog`, is returned as one table, `{columns, rows}`, with a field that has the same value in every entry stated once beside them and `null` where an entry lacks a field. Where the objects of a column repeat, as the workspace of a catalog result does, each is stated once under `keyed`, by column and number, and the rows hold the number. It stays a list where a table would not be shorter, or where a field is missing in one entry and `null` in another. Every other block is returned unchanged. When the upstream also gives `structuredContent` that no text block restates, it follows as one more text block of that JSON.

Calls may modify Microsoft resources. The broker is conservatively annotated as potentially destructive. The client cannot apply independent per-upstream-tool policies to a single broker; descriptions and annotations assist review but do not establish permission or approval.

The broker returns explicit errors when configured limits prevent complete delivery. It does not silently truncate an administrative result. If a call's outcome is not established, inspect the actual Microsoft state before deciding whether to retry.

If the upstream returns `isError: true`, the reply is its content blocks with credentials redacted, and the MCP `isError` is set. When that content is too large to show, it is cut to a summary and followed by a text block with `diagnostic_truncated`, `diagnostic_file` (where the whole redacted reply is saved) and `next_step`. Connection-time sign-in, permission, and HTTP errors retain their causes; cleanup cancellation must not replace them with a timeout diagnosis.

The gateway exposes search and calls. See [MCP transports](architecture/mcp-transports.md) for connection and session behavior.
