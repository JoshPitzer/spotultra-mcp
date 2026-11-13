# API operations server

`spotultra/api-operations` (package `@spotultra/server-api-operations`) interprets the Fabric, Power BI and OneLake reference corpus directly. It is reached through the `spotultra_gateway` broker like any other upstream. The corpus is the only operation format; there are no custom definitions, DAGs or import pipeline.

## Corpus root

The corpus is external and read as-is. Its root is the directory that contains `inventory-search/`. Configure it with, in order of precedence:

1. `--corpus-root <directory>` on the command line;
2. the `SPOTULTRA_CORPUS_ROOT` environment variable;
3. `"corpus_root"` in the user profile.

There is no default. Without a corpus root, gateway startup and offline server discovery still work, other upstreams stay available, and selecting `spotultra/api-operations` fails with `corpus_root_unconfigured`. A configured root that cannot be read fails selection with `authored_server_unavailable`.

## Data setup

```sh
npm run build
node packages/spotultra-mcp/dist/cli.mjs setup
```

Setup creates private `user/servers/api-operations` and `runtime/servers/api-operations` directories under the data root (`<state-home>/spotultra-mcp-data`, or `--data-home` / `SPOTULTRA_DATA_HOME`). It never changes existing files. Use the same data root for setup and serving. The user directory may hold `credential-bindings.json`, which maps binding names to environment variables for artifact sources. The runtime directory holds private artifacts. Paths must be canonical, without symbolic-link ancestors.

## Operation identity

An operation is identified by its corpus location `<plane-directory>/<number>`, for example `power-bi/164`. There are no other operation identifiers.

## Tools

| Tool | Purpose |
| --- | --- |
| `operation_search` | Search the corpus by text, provider, domain, area, method, path template or effect. Offline. |
| `operation_hierarchy` | Browse provider, domain and area categories with counts. Offline. |
| `operation_describe` | Summary, contract, documents, identity requirements and `operation_sha256`. Offline. |
| `operation_form` | Input slots, fixed and application-owned fields, enums, wire policies and response choices. Offline. |
| `operation_compose` | Build an exact request from slot-keyed input and return an account-bound, single-use digest for review. Sends nothing. |
| `operation_send` | Send a composed request once by its digest; a read may instead be sent with `id`, `operation_sha256` and `input`. Also follows a `resume_token` or `lro_operation_id` with declared follow-up reads. |
| `operation_call` | Execute one read directly. Writes are refused with `compose_required`. |

## Flow

1. Find the server with gateway search, then describe and call its tools with the gateway's `schema_sha256`.
2. `operation_search` or `operation_hierarchy` to find an operation ID.
3. `operation_describe` for `operation_sha256`, and `operation_form` for the input slots.
4. Reads: `operation_call`, or `operation_send` with `id`, `operation_sha256` and `input`.
5. Writes: `operation_compose`, review the composed request, then `operation_send` with the returned digest. A write cannot be sent without composing first.

`operation_sha256` identifies the corpus operation; the gateway's `schema_sha256` identifies the MCP tool definition. They are separate checks. Requests are never replayed automatically; inspect accepted, partial and uncertain outcomes before continuing.

Execution uses the explicitly selected Microsoft account. Operations whose contract requires application identity need confidential application credentials in the same tenant. The server never opens a browser.

See [limitations](../limitations.md) and [decision 0005](../decisions/0005-corpus-driven-api-operations.md).
