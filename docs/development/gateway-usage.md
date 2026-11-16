# Progressive gateway usage

The client sees one broker, `spotultra_gateway`, beside two read-only guidance tools, `spotultra_status` and `spotultra_instructions` ([client agent guidance](client-agent-onboarding.md)). Adding a catalog entry does not add a client-facing tool or preload its schemas into the client's context.

Register the server with your MCP client as described in [local setup](local-setup.md#first-run); commands in these documents are run by the client agent from the repository root as `npx spotultra-mcp …`. The same broker reaches the authored `spotultra/api-operations` server once a corpus is available: the one setup installed in `spotultra-data/_operations`, or an explicit corpus root (a folder that contains `index.json`). Operations that return a file also need `spotultra-data`, the folder chosen once with `npx spotultra-mcp setup --data-home <path>`; those files are saved under `spotultra-data/downloads` and the result gives their path. Search and describe its `operation_*` tools as with any other server. The outer gateway schema digest and the inner `operation_sha256` protect distinct definitions. See [API operations](api-operations.md).

The `spotultra/api-operations` search entry states, as of server start, whether file downloads are available, with one sentence for the same data state that `npx spotultra-mcp status` reports. `spotultra_status` reports the current state as `data_state` and `downloads`, and lists the data folder under `to_do` with its instruction topic when it is not ready. The initialize instructions are fixed and no longer carry this notice.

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

The gateway tool's own schema states the range of `limit`: its maximum is `gateway_limits.max_page_size` of `config/runtime.json`, written into the schema when the tool is registered. In `config/gateway-tool.schema.json` a keyword whose value is `{ "$limit": "<name>" }` (`tool.limit_reference`) stands for that member of `gateway_limits`.

Describe returns the full selected input schema, any output schema/annotations, and `schema_sha256`. Use the live schema rather than guessing argument names from this example or old documentation.

## Call the described tool

Send `mode: call`, the same `server_id`, `tool`, and item `context`, the returned `schema_sha256`, and `arguments` matching that schema. The gateway refreshes the current tool definition, compares the digest, validates the arguments, and invokes once. If the schema changed, describe it again; the gateway does not replay the call.

Calls may modify Microsoft resources. The broker is conservatively annotated as potentially destructive. The client cannot apply independent per-upstream-tool policies to a single broker; descriptions and annotations assist review but do not establish permission or approval.

The broker returns explicit errors when configured limits prevent complete delivery. It does not silently truncate an administrative result. If a call's outcome is not established, inspect the actual Microsoft state before deciding whether to retry.

If the upstream returns `isError: true`, the broker preserves that body and also sets the outer MCP tool result's `isError` flag. Connection-time sign-in, permission, and HTTP errors retain their causes; cleanup cancellation must not replace them with a timeout diagnosis.

Only tool discovery and calls are supported in this pass. See [limitations](../limitations.md) for protocol coverage and stateful-session constraints.
