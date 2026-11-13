# Gateway core

Owns the gateway's transport-independent public contracts, capability catalog, and routing behavior.

The core receives upstream capabilities through its public contracts and uses the same routing and policy interfaces for authored and Microsoft servers. It must not import upstream implementations, authored server packages, the application, MCP transport code, or HTTP listeners.

Implements offline server search, bounded live tool summaries, full selected-tool descriptions, canonical schema digests, argument validation, context binding, and single-attempt routing. Settings and catalogs are injected; the core performs no credential or HTTP work.

See [workspace boundaries](../../docs/architecture/node-workspace.md) and [gateway usage](../../docs/development/gateway-usage.md).
