# Node.js workspace boundaries

## Package organization

The root `package.json` defines a private npm workspace containing the application, gateway core, upstream client adapter, local authentication, and future `packages/servers/*` workspaces. Each package owns its manifest and dependencies. Source is TypeScript targeting Node.js, with ECMAScript module metadata.

This follows npm's documented [workspace organization](https://docs.npmjs.com/cli/using-npm/workspaces/). The particular package split below is Spotultra's scaffold, not an MCP-mandated directory layout.

## Ownership

| Package | Reserved source boundary | Responsibility |
| --- | --- | --- |
| `spotultra-mcp` | `src/composition/` | Wire concrete packages together and own application startup and shutdown. |
| `spotultra-mcp` | `src/configuration/` | Load and validate application settings and maintained definitions. |
| `spotultra-mcp` | `src/hosting/` | Host concrete authored MCP server factories through private loopback Streamable HTTP in the application process. |
| `spotultra-mcp` | `src/server/` | Build the shared MCP server and register its capabilities. |
| `spotultra-mcp` | `src/transports/` | Adapt that server to stdio or Streamable HTTP. |
| `@spotultra/gateway-core` | `src/contracts/` | Own public contracts required by discovery and routing. |
| `@spotultra/gateway-core` | `src/catalog/` | Represent capabilities available through the gateway. |
| `@spotultra/gateway-core` | `src/routing/` | Route operations through injected capability interfaces. |
| `@spotultra/upstream-mcp` | `src/clients/` | Manage SDK client instances and expose upstream capabilities. |
| `@spotultra/upstream-mcp` | `src/transports/streamable-http/` | Connect to private authored endpoints and Microsoft HTTPS endpoints. |
| `@spotultra/upstream-mcp` | `src/lifecycle/` | Own HTTP connection readiness, cancellation, and resource cleanup. |
| `@spotultra/authentication` | Its source modules | Own explicit browser login, selected account metadata, silent token acquisition, and protected persistence. |
| `@spotultra/server-api-operations` and future authored packages | Their own `src/<module>/` and `config/<module>/` | Own complete MCP servers and capabilities, with injected corpus root, credentials and storage. |

## Dependency direction

```text
spotultra-mcp
  -> @spotultra/gateway-core
  -> @spotultra/upstream-mcp
  -> @spotultra/authentication
  -> concrete authored server packages at composition

@spotultra/upstream-mcp
  -> @spotultra/gateway-core

@spotultra/authentication
  -> @spotultra/gateway-core

@spotultra/gateway-core
  -> no internal implementation package

authored server packages
  -> MCP SDK and deliberately owned supporting libraries
  -> no gateway application, core, or upstream adapter
```

The upstream package implements public contracts owned by the core. The application injects those implementations during composition and separately constructs the authored servers it hosts. The core and upstream adapter must not import concrete authored servers. No authored capability code belongs in the gateway application or core.

Package manifests are the source of truth for declared dependencies. When implementation is introduced, packages must expose deliberate public exports and consumers must use those exports. Cross-package relative imports, internal deep imports, and dependency cycles are prohibited.

Implemented libraries expose root export maps and the application exposes a CLI executable. The application bundles private workspace code and declares its external runtime SDK dependencies. Authored server configuration is JSON under `config/<module>/`, imported by `src/<module>/config.ts`; `tsc` emits it to `dist/config/**` and esbuild inlines it into the bundle, so build copies no server resources. The folder dependency order inside `api-operations` is recorded in [data and configuration](data-and-configuration.md#authored-server-configuration). `tooling/boundaries.json` owns the permitted package graph; `scripts/check-boundaries.mjs` checks manifests, version alignment, imports, deep imports, and dependency cycles. `scripts/check-source.mjs` checks authored code for comments, and `scripts/check-literals.mjs` checks `api-operations` source for data literals.

## Adding capabilities

Add a concrete authored MCP server as a named workspace under `packages/servers/` when its capability scope is established. Keep administrative task behavior inside that server package. Supporting libraries need their own identified responsibilities and documented dependencies.

Each server must document its public construction and disposal interfaces, capability scope, owned resources, and dependencies. It remains a complete MCP server independent of the gateway implementation. The application owns concrete factory composition and private hosting; the core continues to use capability interfaces through the standard upstream client path.

Use maintained data and configuration to describe supported Microsoft and authored upstreams. Adding a user definition must not load executable code, introduce another third-party category, or manufacture trust in a server. New authored code remains a product implementation change.

## Installation boundary

Internal workspaces must not become separate setup tasks for users. `spotultra-mcp` is the future single distribution target, and its eventual release must carry its required internal code and maintained resources.

Shipped application configuration and data live inside that package. Authored server configuration is compiled into it. The reference corpus is external and supplied through a configured root. Third-party Microsoft servers remain remote services; users do not install them or their runtimes. Package separation establishes ownership without introducing one process or release per server.

The first pass supplies a local build and bundled executable, with manifests still private. Public publication, licensing, and clean consumer-artifact verification remain deferred; package separation does not authorize publishing internal packages independently.

See the [central open-decisions list](../decisions/open-decisions.md) for implementation and distribution choices requiring resolution.
