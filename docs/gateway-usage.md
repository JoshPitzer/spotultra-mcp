# Progressive gateway usage

The client sees three tools: `spotultra_call` calls a tool of any server, `spotultra_search` finds servers, their instructions and REST operations, and `spotultra_status` reports setup and data state. Adding a catalog entry does not add a client-facing tool or preload its schemas into the client's context.

Register the server with your MCP client as described in the [setup guide](setup.md#what-setup-configures). Every `spotultra_call` request, and `spotultra_search` for the server directory or REST operations, requires a ready `spotultra-data` directory, configured by `spotultra-mcp setup --data-home <path>`. The gateway reaches `spotultra/api-operations` when the installed corpus in `spotultra-data/_operations` or an explicitly configured corpus root is available; call its eight `operation_*` tools through `spotultra_call`. Saved responses live under `spotultra-data/downloads`, and the tool returns their paths. See [API operations](api-operations.md).

`spotultra_status` reports the current data state and file paths as `data_state`, `downloads`, and `files_to_send`. When the directory is unavailable, `spotultra_call` returns `data_folder_required` and `spotultra_status` gives the setup step under `to_do`.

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

## Find a REST operation

```json
{ "mode": "operations", "dimensions": ["list", "report", "whole", null, "workspace", null, "user"], "limit": 10 }
```

Searches the operations corpus by `dimensions`, seven values in the order `action`, `resource`, `part`, `parent`, `scope`, `selection`, `access`, or by `path`, `domain` or `method`; `offset` and `limit` page the results. The reply lists operations as a table with their source operations in `source_lists`, follow-ups in `produced_for` and the inputs `operation_plan` looks up from a name in `by_name`; `operation_search` through `spotultra_call` returns the same shape. Each result's `plane/id`, for example `fabric/567`, is the `id` for `operation_call`.

## Call a tool

```json
{ "server_id": "microsoft/fabric-core", "tool": "list_workspaces" }
```

Send `server_id`, `tool` and `arguments` (left out when the tool takes none). Item-scoped servers also need `context` with their declared `workspaceId` and `itemId` UUIDs; a refused context field reports the server's `accepted_context`. The Eventhouse item endpoint expects a KQL database identifier. The gateway reads the tool's current definition, validates the arguments against its schema and invokes once; it never replays a call. An unknown tool is refused with `tool_not_found`, whose `tools` lists the server's tool names; a missing argument that a supplied one matches apart from letter case is named under `declared_name` in `arguments_invalid`. Call results carry the record's source provenance (`shipped` or `user`). Provider kind and catalog provenance are separate facts, and neither grants authorization.

Calls may modify Microsoft resources. The broker is conservatively annotated as potentially destructive. The client cannot apply independent per-upstream-tool policies to a single broker; descriptions and annotations assist review but do not establish permission or approval.

The broker returns explicit errors when configured limits prevent complete delivery. It does not silently truncate an administrative result. If a call's outcome is not established, inspect the actual Microsoft state before deciding whether to retry.

If the upstream returns `isError: true`, the broker preserves that body and also sets the outer MCP tool result's `isError` flag. Connection-time sign-in, permission, and HTTP errors retain their causes; cleanup cancellation must not replace them with a timeout diagnosis.

The gateway exposes search and calls. See [MCP transports](architecture/mcp-transports.md) for connection and session behavior.
