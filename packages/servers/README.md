# Spotultra-authored MCP servers

This directory contains workspaces for complete MCP servers authored by Spotultra. It is a grouping directory and has no package manifest itself. The [API operations server](api-operations/README.md) interprets the external reference corpus; the [CLI server](cli/README.md) does the tenant work of the Spotultra CLI; the [query server](query/README.md) runs SQL, KQL and DAX. New packages use `@spotultra/server-<capability>`, gateway IDs `spotultra/<capability>`, and independent `servers/<capability>` data namespaces.

Each future `servers/<server>/` workspace owns its capability implementation, public server factory, resource disposal contract, package manifest, and compiled-in JSON configuration under `config/<module>/`. Architecture explanations belong in `docs/`.

The application imports concrete factories only at composition and hosts them in its process through private loopback Streamable HTTP. Their capabilities enter the same gateway catalog, routing, validation, limits, and error interfaces as Microsoft upstreams.

Authored servers must not depend on the gateway application, gateway core, upstream client adapter, or each other. What more than one of them needs is in the shared package [`@spotultra/server-core`](../server-core/README.md), which is not a server and which each imports through its one public entry point. They remain complete MCP servers with deliberate public interfaces; packaged modularity does not imply separate releases or processes.

See [workspace boundaries](../../docs/architecture/node-workspace.md) and [MCP transport boundaries](../../docs/architecture/mcp-transports.md).
