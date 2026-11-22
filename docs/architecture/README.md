# Architecture foundation

## Accepted model

One installable TypeScript application on Node.js provides one MCP client entry point. Each running instance hosts the gateway and its shipped Spotultra-authored MCP servers in one process, matching the primarily Microsoft API workload.

The public gateway supports stdio for local clients and Streamable HTTP for shared Azure hosting. Authored servers remain complete MCP servers in separate packages, reached through private loopback Streamable HTTP. Third-party upstreams are exclusively remote Microsoft MCP servers reached over Streamable HTTP over HTTPS.

See the [current decision record](../decisions/0002-single-process-gateway-and-upstreams.md) for accepted requirements and rationale. The [open-decisions list](../decisions/open-decisions.md) is the sole live list of unresolved choices.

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
    development/
    decisions/
```

`packages/servers/api-operations/` implements the first authored server. Additional named server workspaces retain the same ownership model. `packages/servers/cli/` implements the second, the tenant work of the Spotultra CLI ([0026](../decisions/0026-cli-server.md)). `packages/server-core/` holds the modules the authored servers share. User-owned definitions and runtime state live outside the installed artifact and are not represented as tracked runtime directories here.

## Architecture documentation

| Document | Scope |
| --- | --- |
| [Node.js workspaces](node-workspace.md) | Package ownership and dependency direction. |
| [MCP transports](mcp-transports.md) | Gateway transports, private authored-server hosting, Microsoft HTTPS upstreams, and caller isolation. |
| [Data and configuration](data-and-configuration.md) | Shipped and user-owned inputs, compiled-in authored-server configuration, the external corpus, and distribution boundaries. |

## Current implementation

The [stdio-first pass](../decisions/0003-stdio-first-implementation.md) implements the gateway factory, progressive tool broker, Microsoft HTTP clients, configuration validation, and local authentication package. The [local API/data increment](../decisions/0004-local-api-operations-and-data.md) added authenticated private hosting and explicit data setup. The authored server interprets the [external reference corpus](../decisions/0005-corpus-driven-api-operations.md), computes [plans from its value sources](../decisions/0008-planned-operation-chains.md) on demand, and holds active runs in process memory. Shared Azure-hosted HTTP and its Azure Storage implementation remain deferred.

Library packages expose deliberate public exports, the application has a bundled CLI, and static checks enforce declared import boundaries and the no-comments rule. See [limitations](../limitations.md) for verification status and deferred behavior.
