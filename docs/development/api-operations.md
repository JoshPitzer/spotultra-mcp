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
npx spotultra-mcp setup --data-home <path>
```

The user chooses where the `spotultra-data` directory lives; there is no default location. Setup takes the location from `--data-home` or, when the flag is absent, `SPOTULTRA_DATA_HOME`; without either it fails with `data_home_required`. It creates `spotultra-data` inside `<path>` (or uses `<path>` itself when its last segment is already `spotultra-data`), creates whichever of `user/servers/api-operations` and `downloads/` is missing, leaves existing folders and files unchanged, and records the resolved real path (symbolic links followed) in `data-location.json` in the state home. Later launches use it without being told again. A launch resolves the location from `--data-home`, then `SPOTULTRA_DATA_HOME`, then the recorded value. Running setup again with another path replaces the recorded value and provisions the new directory; the old one is neither moved nor deleted. `npx spotultra-mcp status` shows the current location. See [local setup](local-setup.md#data-directory).

`user/servers/api-operations` may hold `credential-bindings.json`, which maps credential binding names to environment variables.

Without `spotultra-data` (never set up, the recorded directory no longer exists, the directory named by `--data-home` or `SPOTULTRA_DATA_HOME` does not exist, or `data-location.json` cannot be read) the gateway and every structured-data operation still work; only file downloads are refused.

## File downloads

An operation whose contract response variant has a binary root returns a file. The operation executor streams the body, without buffering and with no size limit, to an ordinary file at `spotultra-data/downloads/<plane-directory>/<number>/<filename>` and returns:

```json
{ "download": { "path": "/Users/me/Documents/spotultra-data/downloads/power-bi/289/dax-query.arrow", "filename": "dax-query.arrow", "media_type": "application/vnd.apache.arrow.stream", "sha256": "…", "bytes": 52428800 } }
```

The client must tell the user where the file was saved. The client is never asked for, and cannot supply, a destination.

- Filename: the response's `Content-Disposition` filename when the service sends one, otherwise the contract's declared logical filename, otherwise `response.bin`. It is reduced to one safe path segment: `/`, `\` and control characters become `_`, and leading dots and spaces are removed (`../../etc/passwd` becomes `_.._etc_passwd`).
- An existing file is never overwritten: a collision gets a short random suffix before the extension (`dax-query-3f9a1c.arrow`).
- The body is written to a hidden `.<random>.partial` file in the same folder and renamed into place when the stream ends. A failed stream (`download_incomplete`), a write failure (`download_write_failed`) or a cancellation (`operation_cancelled`) removes the partial file.
- `request_timeout_ms` bounds a download only until its headers arrive. Error statuses still produce `api_error_response`, and a wire policy's `response_media_types` list is still enforced. The Fabric long-running result fetch downloads through the same path.
- When the application supplied no downloads root, an operation that can return a file is refused with `download_folder_unconfigured` at compose, at a direct send and at an `lro_operation_id` continuation, before any request is sent. The refusal message tells the user to run `npx spotultra-mcp setup --data-home <path>` in the repository folder and restart the MCP client, the same wording the gateway uses in its instructions and search entry.

`operation_form` lists the statuses that return a file under `file_downloads`.

## Operation identity

An operation is identified by its corpus location `<plane-directory>/<number>`, for example `power-bi/164`. There are no other operation identifiers.

## Tools

| Tool | Purpose |
| --- | --- |
| `operation_search` | Search the corpus by text, provider, domain, area, method, path template or effect. Offline. |
| `operation_hierarchy` | Browse provider, domain and area categories with counts. Offline. |
| `operation_describe` | Summary, contract, documents, identity requirements and `operation_sha256`. Offline. |
| `operation_form` | Input slots, fixed and application-owned fields, enums, wire policies, response choices and file-download statuses. Offline. |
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

See [limitations](../limitations.md), [decision 0005](../decisions/0005-corpus-driven-api-operations.md) and [decision 0006](../decisions/0006-user-data-directory-and-downloads.md).
