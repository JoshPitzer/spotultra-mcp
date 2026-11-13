# Upstream MCP connections

Owns Streamable HTTP MCP client connections to private loopback Spotultra-authored servers and remote Microsoft servers over HTTPS, including connection readiness, cancellation, and cleanup.

Implements the public upstream contracts owned by the gateway core. It must not import application code or concrete authored server packages, or own administrative task logic.

There is no upstream stdio adapter, child-process supervisor, or production in-memory transport in the accepted model.

Implements lazy bounded connection pooling, explicit catalog pagination, per-request silent credential acquisition, endpoint checks, response bounds, and cancellation. The application owns the resource-to-origin admission policy.

Composition registers Microsoft endpoints and the private authored API operations server. Authored targets retain `resource: null` and require a separate injected private-request authorizer. Microsoft token acquisition is never used for the loopback hop. See [workspace boundaries](../../docs/architecture/node-workspace.md), [MCP transport boundaries](../../docs/architecture/mcp-transports.md), and [limitations](../../docs/limitations.md).
