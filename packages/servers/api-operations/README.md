# API operations server

`@spotultra/server-api-operations` is a Spotultra-authored MCP server that interprets the maintained Fabric, Power BI and OneLake reference corpus directly. It does not depend on the gateway, its core, or its upstream adapter.

The corpus is the only operation format. An operation is identified by `<plane-directory>/<number>`, the location of its directory in the corpus. The application supplies the corpus root (the directory that contains `inventory-search`); the package never embeds that path.

`createApiOperationsRuntime` takes:

- `corpus_root`: the reference corpus root read by the catalog and the operation executor.
- `user_root`: the user directory holding the optional `credential-bindings.json` (`{ "bindings": { "<name>": { "environment": "<VARIABLE>", "encoding": "base64" | "utf8" } } }`).
- `runtime_root`: the private runtime directory where artifact inputs and outputs live.
- `invocation`, `credentials` and an optional `fetch`.

`createApiOperationsServer` registers the tools declared in `config/tools.json`. Discovery (`operation_search`, `operation_hierarchy`, `operation_describe`, `operation_form`) is offline. `operation_call` executes reads; writes are composed with `operation_compose`, reviewed, and sent once with `operation_send`. Requests are never automatically replayed. Runtime `close` disposes the operation executor.

Package configuration lives in `config/` as JSON imported by each source folder's `config.ts`. `config/wire-policies.json` holds reviewed wire details keyed by corpus operation ID.
