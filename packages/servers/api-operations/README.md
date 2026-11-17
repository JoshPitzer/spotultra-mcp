# API operations server

`@spotultra/server-api-operations` is a Spotultra-authored MCP server that interprets the maintained Fabric, Power BI and OneLake reference corpus directly. It does not depend on the gateway, its core, or its upstream adapter.

The corpus is the only operation format. An operation is identified by `<plane-directory>/<number>`, the location of its directory in the corpus. The application supplies the corpus root (the folder that contains `index.json`); the package never embeds that path. It also exports `corpusContent` and `inspectCorpus`, which setup uses to install only the corpus content and to validate it before use, and `corpusRevision` and `corpusChange`, which read a commit's operations and retired operations from text so that an update can be previewed and summarized. Operations marked `retired` in `index.json` are found by search and describe, with their replacements, and refused for form, compose, send, call and plan with `operation_retired` ([0010](../../../docs/decisions/0010-retired-operations.md)).

`createApiOperationsRuntime` takes:

- `corpus_root`: the reference corpus root read by the catalog and the operation executor.
- `user_root` (optional): the user directory holding the optional `credential-bindings.json` (`{ "bindings": { "<name>": { "environment": "<VARIABLE>", "encoding": "base64" | "utf8" } } }`).
- `downloads_root`: the absolute path of the folder where operation responses are saved.
- `files_root` (optional): the folder from which a request body can read a user-supplied file.
- `invocation`, `credentials` and an optional `fetch`.

`createApiOperationsServer` registers the ten tools declared in `config/tools.json`. `operation_search`, `operation_hierarchy`, `operation_describe`, and `operation_form` discover operations offline. `operation_call` executes reads. A standalone write is composed with `operation_compose`, reviewed, and sent once with `operation_send`. Requests are never automatically replayed. `operation_result` reads a saved response through its result handle.

`operation_plan` computes a plan from the goal, answers, and corpus value sources and returns it with `plan_sha256`. To start a run, `operation_run` takes the same goal and answers plus that digest. The runner recomputes the plan and checks the digest before starting. Its bounded in-memory store holds the run's plan, progress, and candidate tokens scoped to the account and tenant. A `run_id` addresses that state until expiry, eviction, or server restart. Runtime `close` clears the run store and disposes the executor. See [the tool reference](../../../docs/development/api-operations.md#tools).

A success response whose contract variant has a binary root is a file download: once its headers arrive, the operation executor streams the body through the `OperationDownloadWriter` port to `<downloads_root>/<plane-directory>/<number>/<filename>`. The writer (`createDownloadWriter` in `src/storage/downloads.ts`) creates the folders, streams to a hidden temporary file in the same folder while hashing and counting, with no size limit, and renames it into place when the stream ends; it never overwrites an existing file (a collision gets a short random suffix before the extension) and removes the partial file on failure or cancellation. The result carries `download: { path, filename, media_type, sha256, bytes }`. The filename comes from `Content-Disposition`, else the contract's declared logical filename, else `response.bin`, reduced to one safe path segment by `src/storage/filename.ts`. Structured and error responses are read in memory up to `response_max_bytes`. `request_timeout_ms` bounds a download only until its headers arrive. The package knows only whether a downloads root was supplied, not which transport serves it.

Package configuration lives in `config/` as JSON imported by each source folder's `config.ts`. `config/wire-policies.json` holds reviewed wire details keyed by corpus operation ID.
