# Architecture foundation

## Accepted model

One installable TypeScript application on Node.js provides one MCP client entry point. Each running instance hosts the gateway and its shipped Spotultra-authored MCP servers in one process, matching the primarily Microsoft API workload.

The public gateway supports stdio for local clients. Streamable HTTP for shared Azure hosting is the accepted second inbound transport; it is not implemented yet (see [MCP transports](mcp-transports.md)). Authored servers remain complete MCP servers in separate packages, reached through private loopback Streamable HTTP. Third-party upstreams are exclusively remote Microsoft MCP servers reached over Streamable HTTP over HTTPS.

## Scaffold

```text
spotultra-mcp/
  package.json
  scripts/
  tooling/
  packages/
    spotultra-mcp/
      config/
      data/
      src/
        cli/
        composition/
        configuration/
        data/
        hosting/
        instructions/
        onboarding/
        server/
        transports/
          stdio/
          streamable-http/    reserved, no code yet
      test/
    gateway-core/
      config/
      src/
        contracts/
        catalog/
        routing/
      test/
    authentication/
      config/
      src/
      test/
    upstream-mcp/
      config/
      src/
        clients/
        lifecycle/
        transports/
          streamable-http/
      test/
    server-core/
      config/
      src/
      test/
    servers/
      api-operations/
        config/
        src/
        test/
      cli/
        config/
        src/
        test/
      query/
        config/
        src/
        test/
  docs/
    architecture/
```

`packages/servers/api-operations/` implements the first authored server. Additional named server workspaces retain the same ownership model. `packages/servers/cli/` implements the second, the tenant work of the Spotultra CLI. `packages/servers/query/` implements the third, which runs SQL, KQL and DAX. `packages/server-core/` holds the modules the authored servers share. User-owned definitions and runtime state live outside the installed artifact and are not represented as tracked runtime directories here.

## Architecture documentation

| Document | Scope |
| --- | --- |
| [Node.js workspaces](node-workspace.md) | Package ownership and dependency direction. |
| [MCP transports](mcp-transports.md) | Gateway transports, private authored-server hosting, Microsoft HTTPS upstreams, and caller isolation. |
| [Data and configuration](data-and-configuration.md) | Shipped and user-owned inputs, compiled-in authored-server configuration, the external corpus, and distribution boundaries. |
| [Reply shape standard](reply-shape.md) | The required shape and content of every reply returned to an agent: normalized, tabular, only what answers, proceeds or remediates. |

## Current implementation

The gateway provides tool discovery and routing, Microsoft HTTP clients, configuration validation, and local authentication. It hosts the authored servers on authenticated loopback endpoints. Setup creates the local data directories and installs the operations corpus. The API operations server builds plans from the corpus and persists run progress. See [local setup](../setup.md) and [API operations](../api-operations.md).

Library packages expose deliberate public exports, the application has a bundled CLI, and static checks enforce declared import boundaries and the no-comments rule. See [build and test](../testing.md) for verification coverage.
