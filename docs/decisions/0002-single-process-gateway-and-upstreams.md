# Single-process gateway and upstream MCP servers

Status: accepted by the user for the scaffold update.

Date: 2026-11-12.

Supersedes the terminology, source-language status, and execution topology in [0001](0001-nodejs-and-mcp-transports.md). The original record is preserved as history.

## Context

Spotultra provides publicly installable administrative utilities whose workload is primarily Microsoft API calls. Users install one product and register one gateway connection. The implementation must remain hierarchical and modular without introducing unnecessary per-server process management.

## Decision

- Use TypeScript on Node.js with npm workspace package boundaries and ECMAScript modules.
- Develop on macOS first, with Windows support later.
- Run one application process per instance, hosting the gateway and its shipped Spotultra-authored MCP servers.
- Expose the gateway through stdio for local clients and Streamable HTTP for shared use, including Azure hosting.
- Keep every authored server's administrative capabilities in its own complete MCP server package. Only application composition depends on concrete server factories.
- Host authored servers through private loopback Streamable HTTP in that process and reach them through the same upstream client and routing contracts used for Microsoft servers.
- Third-party upstreams are exclusively remote Microsoft MCP servers using Streamable HTTP over HTTPS. Users do not install third-party server software or runtimes.
- Use `upstream-mcp` for the generic upstream client package. Do not add upstream stdio, production in-memory MCP links, or per-server subprocess supervision to this architecture.
- Keep shipped configuration and data inside the owning package, separate from source. User-owned additions and runtime state remain outside the installed artifact, with additions limited to the approved upstream categories.
- Use data and configuration for changeable definitions and values wherever feasible. Explain architecture in `docs/`; do not add code comments.

Hosted Streamable HTTP must support multiple callers and an Azure app for authentication, with isolated caller authority. The stated stdio requirement is secure Microsoft authentication on macOS and Windows without requiring an Azure app; its precise app-registration meaning and mechanism require clarification before implementation.

## Rationale and tradeoffs

The API-focused workload favors sharing a Node.js process while keeping capability ownership in separate packages. This avoids a separate runtime and supervisor for every authored server and retains a uniform MCP protocol boundary.

The current SDK [in-memory transport guidance](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/core-internal/src/util/inMemory.ts) points production same-process connections toward Streamable HTTP. This architecture uses that transport rather than the SDK's testing/development in-memory link.

The gateway and authored servers share an event loop, memory, and failure domain. Implementation must bound work and preserve caller isolation; a future server with a demonstrated isolation need requires a separately documented architecture change. Package boundaries do not imply independent deployment or release.

## Scaffold effect

Rename the upstream adapter, reserve application hosting and authored server package locations, move shipped application resources inside their owning package, and update documentation and manifest references. No actual server, listener, authentication flow, endpoint catalog, or build system is implemented by this decision.

See [open-decisions.md](open-decisions.md) for the sole live list of unresolved implementation choices.
