# Shared package of the authored servers

`@spotultra/server-core` holds the modules that more than one Spotultra-authored server needs to reach the operations corpus. It is not an MCP server and exposes no tools. Authored servers do not import each other; each imports this package through its one public entry point, `src/index.ts`. The gateway application does not import it.

It holds:

- `shared/`, `contracts/`, `requests/`, `responses/` and `lifecycle/`: the contract model and loader, request composition, response projection, and the lifecycle of an accepted request (long-running operations, paging, reconciliation);
- `catalog/` and `sources/`: the corpus catalog and its search, and the value-source layer;
- `ports/`, `execution/` and `storage/`: the operation executor, the interfaces it is given, and the filesystem adapters that implement them;
- `assembly/`: the two stages that build what a server needs from a corpus root. `loadOperationCorpus` reads the whole corpus once and returns the catalog and the value sources. `createCorpusExecutor` builds an operation executor from that corpus and a set of ports (credentials, downloads root, optional files root, optional credential bindings). The contract loader validates each operation’s [transport declarations](../../docs/architecture/operation-wire-policies.md).

Its configuration is JSON under `config/<module>/`, imported by each source folder's `config.ts`. The folder dependency order is in [data and configuration](../../docs/architecture/data-and-configuration.md#authored-server-configuration).
