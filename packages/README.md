# Node.js workspaces

The root manifest names the application, core, and upstream adapter workspaces, and includes `packages/servers/*` for authored servers. `servers/` is a grouping directory, not a package. Each concrete workspace owns its manifest and public boundary.

| Package | Responsibility |
| --- | --- |
| `spotultra-mcp` | Application composition, both client-facing MCP transports, and same-process private authored-server hosting. |
| `@spotultra/gateway-core` | Transport-independent contracts, discovery, and routing. |
| `@spotultra/upstream-mcp` | Streamable HTTP clients and connection lifecycle for authored and Microsoft upstreams. |
| `@spotultra/authentication` | Protected local authentication implementing the core credential interface. |
| `@spotultra/server-api-operations` | Corpus-driven REST discovery and execution, on-demand planning from corpus value sources, and bounded in-memory run state. |
| Additional `servers/<server>/` workspaces | Complete authored MCP servers owning their capabilities. |

Authored capability code belongs in a server workspace, with deliberate supporting libraries only when their responsibilities are identified. The gateway and generic upstream adapter must not absorb per-server administrative logic. The initial namespace is `api-operations`; future capabilities follow the same server naming and data layout.

Workspace count is an internal organization choice. The user-facing requirement remains one Spotultra installation and one client registration; release packaging must include the required internal packages and resources.

The five implementation packages have manifests and explicit dependencies. Library packages expose deliberate root exports. The application has a bundled CLI, with internal workspace dependencies used at build time and external SDK dependencies declared for runtime. Manifests remain private until public release metadata and licensing are settled.

See [workspace boundaries](../docs/architecture/node-workspace.md).
