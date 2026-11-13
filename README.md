# Spotultra MCP

A TypeScript application on Node.js providing an MCP gateway for Power BI and Microsoft Fabric administrative utilities.

Users install one Spotultra product and register one MCP connection to access two upstream categories: Spotultra-authored MCP servers and remote Microsoft MCP servers.

The application serves local clients over stdio and connects lazily to Microsoft upstreams over Streamable HTTP over HTTPS. Its first authored server interprets the external Fabric, Power BI and OneLake reference corpus through private loopback HTTP in the same process. Shared container-hosted inbound HTTP and Azure Storage remain planned boundaries.

Development starts on macOS, with Windows support later. Third-party MCP server software is not installed on the user's machine.

## First-pass implementation

The application exposes one progressive broker tool, `spotultra_gateway`, with `search`, `describe`, and `call` modes. It ships 15 tested endpoint-context definitions, uses live upstream schemas, and requires the described schema digest before a call. The authored `spotultra/api-operations` server exposes seven `operation_*` tools over the configured reference corpus. Initial server discovery works offline; no Microsoft upstream connection or sign-in is required at startup.

Explicit browser sign-in uses MSAL and an OS-protected token cache. A user-owned public-client app is the recommended mode; Microsoft's Azure CLI client identity is an explicitly selected alternative. The application never reuses an `az login` session or falls back to plaintext token storage.

The implementation targets Node.js 26 and npm 11. Build from the repository root:

```sh
npm ci
npm run build
npx spotultra-mcp setup --data-home ~/Documents
npx spotultra-mcp status
npx spotultra-mcp help
```

New here? Follow [First run](docs/development/local-setup.md#first-run): it covers prerequisites, setup, how to confirm it worked, registering the server with your MCP client, and what works before sign-in. Commands are typed from the repository root as `npx spotultra-mcp …`, which runs the build's `node_modules/.bin/spotultra-mcp`. Your MCP client starts the same program with `node` and the absolute path to `packages/spotultra-mcp/dist/cli.mjs`, adding `--corpus-root <corpus-root>` (or setting `SPOTULTRA_CORPUS_ROOT`) to enable the API operations server; the corpus root is the folder of the reference corpus that contains `inventory-search/`. Run with no command in a terminal, the program waits for an MCP client on stdin. See [gateway usage](docs/development/gateway-usage.md) for progressive discovery and [limitations](docs/limitations.md) for the exact first-pass boundaries.

Setup requires you to choose where the `spotultra-data` directory lives (there is no default); it holds your user files and the files that API operations download, and the choice is remembered for later launches. Run setup again to move it; the old folder is left in place. See [API operations and data setup](docs/development/api-operations.md). The [first-pass decision](docs/decisions/0003-stdio-first-implementation.md), [local API/data decision](docs/decisions/0004-local-api-operations-and-data.md) [corpus-driven API operations decision](docs/decisions/0005-corpus-driven-api-operations.md) and [user data directory decision](docs/decisions/0006-user-data-directory-and-downloads.md) record concrete choices. Remaining choices are maintained in the [open-decisions list](docs/decisions/open-decisions.md).

The reference repositories supply context and do not constrain implementation choices.

## Structure

| Directory | Responsibility |
| --- | --- |
| [packages/spotultra-mcp/](packages/spotultra-mcp/README.md) | Application composition, both client-facing transports, and private authored-server hosting. |
| [packages/gateway-core/](packages/gateway-core/README.md) | Transport-independent contracts, discovery, and routing. |
| [packages/upstream-mcp/](packages/upstream-mcp/README.md) | Streamable HTTP clients and connection lifecycle for both upstream categories. |
| [packages/authentication/](packages/authentication/README.md) | Explicit local browser sign-in, silent token acquisition, and OS-protected persistence. |
| [packages/servers/](packages/servers/README.md) | Complete Spotultra-authored servers, initially corpus-driven API operations. |
| [packages/spotultra-mcp/config/](packages/spotultra-mcp/config/README.md) | Shipped application configuration, separate from source. |
| [packages/spotultra-mcp/data/](packages/spotultra-mcp/data/README.md) | Shipped upstream definitions and capability catalogs. |
| [test/](test/README.md) | Reserved repository-level integration and installation verification. |
| [docs/](docs/README.md) | Architecture, development conventions, and decisions. |

`npm test` builds the application and runs the local regression suite. `npm run check:boundaries` checks declared package dependencies and import boundaries. `npm run check:source` checks authored source for comments. `npm run check:literals` checks `api-operations` source for data literals. See [testing](docs/development/testing.md), [review remediation](docs/development/review-remediation.md), and [limitations](docs/limitations.md) for evidence and the live-service verification boundary.

Start with the [architecture documentation](docs/architecture/README.md) and [repository instructions](AGENTS.md).
