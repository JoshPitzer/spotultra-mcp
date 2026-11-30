# Architecture foundation

## Accepted model

One installable TypeScript application on Node.js provides one MCP client entry point. Each running instance hosts the gateway and its shipped Spotultra-authored MCP servers in one process, matching the primarily Microsoft API workload.

The public gateway supports stdio for local clients and Streamable HTTP for shared Azure hosting. Authored servers remain complete MCP servers in separate packages, reached through private loopback Streamable HTTP. Third-party upstreams are exclusively remote Microsoft MCP servers reached over Streamable HTTP over HTTPS.

## Scaffold

```text
spotultra-mcp/
  package.json
  packages/
    spotultra-mcp/
      config/
      data/
      src/
        composition/
        configuration/
        hosting/
        server/
        transports/
          stdio/
          streamable-http/
      test/
    gateway-core/
      src/
        contracts/
        catalog/
        routing/
      test/
    authentication/
      src/
    upstream-mcp/
      src/
        clients/
        lifecycle/
        transports/
          streamable-http/
      test/
    servers/
  test/
  docs/
    architecture/
```

`packages/servers/api-operations/` implements the first authored server. Additional named server workspaces retain the same ownership model. `packages/servers/cli/` implements the second, the tenant work of the Spotultra CLI. `packages/server-core/` holds the modules the authored servers share. User-owned definitions and runtime state live outside the installed artifact and are not represented as tracked runtime directories here.

## Architecture documentation

| Document | Scope |
| --- | --- |
| [Node.js workspaces](node-workspace.md) | Package ownership and dependency direction. |
| [MCP transports](mcp-transports.md) | Gateway transports, private authored-server hosting, Microsoft HTTPS upstreams, and caller isolation. |
| [Data and configuration](data-and-configuration.md) | Shipped and user-owned inputs, compiled-in authored-server configuration, the external corpus, and distribution boundaries. |

## Current implementation

The gateway provides tool discovery and routing, Microsoft HTTP clients, configuration validation, and local authentication. It hosts the authored servers on authenticated loopback endpoints. Setup creates the local data directories and installs the operations corpus. The API operations server builds plans from the corpus and persists run progress. See [local setup](../setup.md) and [API operations](../api-operations.md).

Library packages expose deliberate public exports, the application has a bundled CLI, and static checks enforce declared import boundaries and the no-comments rule. See [build and test](../testing.md) for verification coverage.
