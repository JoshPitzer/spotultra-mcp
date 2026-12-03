# Progressive gateway usage

The client sees one broker, `spotultra_gateway`, beside two read-only guidance tools, `spotultra_status` and `spotultra_instructions`. `spotultra_instructions` returns one page for `topic`, or several pages as one text for `topics`, so loading several topics costs one call. Adding a catalog entry does not add a client-facing tool or preload its schemas into the client's context.

Register the server with your MCP client as described in the [setup guide](setup.md#what-setup-configures). All gateway requests require a ready `spotultra-data` directory, configured by `spotultra-mcp setup --data-home <path>`. The broker reaches `spotultra/api-operations` when the installed corpus in `spotultra-data/_operations` or an explicitly configured corpus root is available. Search and describe its ten `operation_*` tools through the broker. The gateway's `schema_sha256` pins the MCP tool descriptor, and `operation_sha256` pins the REST contract. Saved responses live under `spotultra-data/downloads`, and the tool returns their paths. See [API operations](api-operations.md).

`spotultra_status` reports the current data state and file paths as `data_state`, `downloads`, and `files_to_send`. When the directory is unavailable, `spotultra_gateway` returns `data_folder_required` and `spotultra_status` gives the setup step under `to_do`.

## Search servers offline

```json
{ "mode": "search", "query": "power bi" }
```

The result contains bounded server summaries, requirements, context fields, and pagination. `source` distinguishes shipped records from user-added records. This provenance is assigned by the configuration boundary; it cannot be supplied through a profile entry. Programmatic core callers that omit provenance are labelled `unknown` rather than implicitly trusted as shipped. No authentication or upstream request occurs. Follow `next_offset` when present.

## Search one live tool catalog

```json
{ "mode": "search", "server_id": "microsoft/powerbi", "query": "schema" }
```

Only that server is contacted. Results contain summaries and upstream annotations, without full input schemas. Search, describe, and call retain the record's source provenance. Provider kind and catalog provenance are separate facts, and neither grants authorization. Item-scoped servers require `context` with their declared `workspaceId` and `itemId` UUIDs. The Eventhouse item endpoint expects a KQL database identifier.

## Describe one tool

```json
{ "mode": "describe", "server_id": "microsoft/powerbi", "tool": "GetSemanticModelSchema" }
```

To describe several tools of one server in one request, send `tools: ["<tool>", ...]` in place of `tool` (exactly one of the two). The reply has kind `tool_descriptions` and lists each tool with its own `schema_sha256`.

The gateway tool's own schema states the range of `limit` and of `tools`: each maximum is `gateway_limits.max_page_size` of `config/runtime.json`, written into the schema when the tool is registered. In `config/gateway-tool.schema.json` a keyword whose value is `{ "$limit": "<name>" }` (`tool.limit_reference`) stands for that member of `gateway_limits`.

Describe returns the full selected input schema, any output schema/annotations, and `schema_sha256`. Use the live schema rather than guessing argument names from this example or old documentation.

## Call the described tool

Send `mode: call`, the same `server_id`, `tool`, and item `context`, the returned `schema_sha256`, and `arguments` matching that schema. The gateway refreshes the current tool definition, compares the digest, validates the arguments, and invokes once. A call without `schema_sha256`, or with one that no longer matches, is not sent: the reply has kind `tool_description` with the current description and its `schema_sha256`, `call_sent: false`, `reason` (`schema_required` or `schema_changed`) and a `hint`. Check the arguments against it and call once with that digest; the gateway never replays a call.

Calls may modify Microsoft resources. The broker is conservatively annotated as potentially destructive. The client cannot apply independent per-upstream-tool policies to a single broker; descriptions and annotations assist review but do not establish permission or approval.

The broker returns explicit errors when configured limits prevent complete delivery. It does not silently truncate an administrative result. If a call's outcome is not established, inspect the actual Microsoft state before deciding whether to retry.

If the upstream returns `isError: true`, the broker preserves that body and also sets the outer MCP tool result's `isError` flag. Connection-time sign-in, permission, and HTTP errors retain their causes; cleanup cancellation must not replace them with a timeout diagnosis.

The gateway exposes tool discovery and calls. See [MCP transports](architecture/mcp-transports.md) for connection and session behavior.
