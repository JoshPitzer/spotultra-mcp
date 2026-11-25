# Spotultra MCP

Spotultra MCP gives an AI agent one secure, signed-in connection to a user's Power BI and Fabric tenant, so it never handles the user's passwords, keys or tokens, finds the right Microsoft MCP tool or REST operation on demand instead of guessing endpoints or loading hundreds of tool definitions, and runs each call against the tool's verified current schema. Where an operation's input takes the signed-in user's Azure SQL access token, Spotultra fills that token in itself when the request is sent: the agent only asks for it with the marker the operation's form names, and never sees, sends or receives the token.

It is a TypeScript application on Node.js: an MCP gateway that a user registers once in their MCP client.

Users install one Spotultra product and register one MCP connection to access two upstream categories: Spotultra-authored MCP servers and remote Microsoft MCP servers.

The application serves local clients over stdio and connects lazily to Microsoft upstreams over Streamable HTTP over HTTPS. Its first authored server interprets the external Fabric, Power BI and OneLake reference corpus through private loopback HTTP in the same process. Shared container-hosted inbound HTTP and Azure Storage remain planned boundaries.

Development starts on macOS, with Windows support later. Third-party MCP server software is not installed on the user's machine.

## First-pass implementation

The application exposes three tools. `spotultra_status` reports readiness and any setup steps. `spotultra_instructions` provides guidance on the upstream servers. `spotultra_gateway` searches, describes, and calls upstream tools. The gateway ships 15 Microsoft endpoint definitions and checks the described tool schema digest before each call. With `spotultra-data` ready, initial server discovery works offline and needs no Microsoft sign-in.

The authored `spotultra/cli` server does the tenant work of the Spotultra CLI, the separate program for developing semantic models and reports locally: its tools take GUIDs, except `find_workspaces` and `create_workspace`, which take a display name, carry their work in the server and save their answers as files the CLI reads, and the CLI calls them itself on the server's direct endpoint ([0026](docs/decisions/0026-cli-server.md), [0036](docs/decisions/0036-cli-direct-endpoint.md)). The authored `spotultra/api-operations` server exposes ten `operation_*` tools through the gateway. It computes plans from the configured corpus when requested. Starting a run recomputes the plan from the same goal and answers, checks its digest, and keeps the account's run state in memory until it expires, is evicted, or the server restarts. See [API operations and planned chains](docs/development/api-operations.md#tools).

Explicit browser sign-in uses MSAL and an OS-protected token cache. A user-owned public-client app is the recommended mode; Microsoft's Azure CLI client identity is an explicitly selected alternative. The application never reuses an `az login` session or falls back to plaintext token storage.

The product is used by a client LLM agent over MCP; it is not a command-line tool for a person. The few commands below exist so that the client agent can build, set up and check the installation on the user's behalf. The user's part is to answer what only they can decide, such as where `spotultra-data` lives, and to sign in.

Installation is moving toward one published npm package: a new user will need only Node.js and one MCP client entry that starts the package, with no clone and no build. That package is not published yet, so the steps below, which need a copy of this repository, are the only working path today. See [installation from one published package](docs/decisions/0007-published-package-installation.md).

The implementation targets Node.js 26 and npm 11. The client agent builds and sets up from the repository root:

```sh
npm ci
npm run build
npx spotultra-mcp setup --data-home ~/Documents
npx spotultra-mcp status
npx spotultra-mcp help
```

[Client agent guidance](docs/development/client-agent-onboarding.md) describes the status tool, the layered instructions and the setup they cover; `npx spotultra-mcp onboarding` prints the setup guidance before the server is registered. [First run](docs/development/local-setup.md#first-run) covers prerequisites, setup, how to confirm it worked, registering the server with the MCP client, and what works before sign-in. The client agent runs commands from the repository root as `npx spotultra-mcp …`, which runs the build's `node_modules/.bin/spotultra-mcp`. The MCP client starts the same program with `node` and the absolute path to `packages/spotultra-mcp/dist/cli.mjs`, and the API operations server uses the corpus that setup installs from its git repository into `spotultra-data/_operations`; `--corpus-root <folder>` (or `SPOTULTRA_CORPUS_ROOT`) points it at another folder that contains `index.json` instead. Run with no command, the program waits for an MCP client on stdin. See [gateway usage](docs/development/gateway-usage.md) for progressive discovery and [limitations](docs/limitations.md) for the exact first-pass boundaries.

The client agent runs setup, with the location of the `spotultra-data` directory chosen by the user (there is no default, so `~/Documents` above is only an example); the directory holds the user's files and the files that API operations download, and the choice is remembered for later launches. The agent runs setup again to move it; the old folder is left in place. See [API operations and data setup](docs/development/api-operations.md). The [first-pass decision](docs/decisions/0003-stdio-first-implementation.md), [local API/data decision](docs/decisions/0004-local-api-operations-and-data.md) [corpus-driven API operations decision](docs/decisions/0005-corpus-driven-api-operations.md) and [user data directory decision](docs/decisions/0006-user-data-directory-and-downloads.md) record concrete choices. Remaining choices are maintained in the [open-decisions list](docs/decisions/open-decisions.md).

The reference repositories supply context and do not constrain implementation choices.

## Structure

| Directory | Responsibility |
| --- | --- |
| [packages/spotultra-mcp/](packages/spotultra-mcp/README.md) | Application composition, both client-facing transports, and private authored-server hosting. |
| [packages/gateway-core/](packages/gateway-core/README.md) | Transport-independent contracts, discovery, and routing. |
| [packages/upstream-mcp/](packages/upstream-mcp/README.md) | Streamable HTTP clients and connection lifecycle for both upstream categories. |
| [packages/authentication/](packages/authentication/README.md) | Explicit local browser sign-in, silent token acquisition, and OS-protected persistence. |
| [packages/server-core/](packages/server-core/README.md) | The modules the authored servers share: catalog, value sources, executor and storage. |
| [packages/servers/](packages/servers/README.md) | Complete Spotultra-authored servers: corpus-driven API operations, and the CLI server. |
| [packages/spotultra-mcp/config/](packages/spotultra-mcp/config/README.md) | Shipped application configuration, separate from source. |
| [packages/spotultra-mcp/data/](packages/spotultra-mcp/data/README.md) | Shipped upstream definitions and capability catalogs. |
| [test/](test/README.md) | Reserved repository-level integration and installation verification. |
| [docs/](docs/README.md) | Architecture, development conventions, and decisions. |

`npm test` builds the application and runs the local regression suite. `npm run check:boundaries` checks declared package dependencies and import boundaries. `npm run check:source` checks authored source for comments. `npm run check:literals` checks the source of all seven packages for data literals. See [testing](docs/development/testing.md), [review remediation](docs/development/review-remediation.md), and [limitations](docs/limitations.md) for evidence and the live-service verification boundary.

Start with the [architecture documentation](docs/architecture/README.md) and [repository instructions](AGENTS.md).
