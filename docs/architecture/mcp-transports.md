# MCP transport boundaries

This document records accepted transport and execution boundaries. The current pass implements the local stdio gateway, remote Microsoft clients and same-process private authored-server hosting. Azure-hosted inbound HTTP remains deferred. See [limitations](../limitations.md) for verified and unverified behavior.

## Execution model

The TypeScript application uses one Node.js process per instance to host the gateway and the Spotultra-authored MCP servers included in that instance. Each authored server remains a complete MCP server in its own package, with its capability implementation outside the gateway application and gateway core.

The application hosts authored servers behind private loopback Streamable HTTP endpoints. Its upstream client package reaches those endpoints through the same gateway contract used for remote Microsoft servers. There is no direct capability-call shortcut around the gateway's catalog, routing, validation, limits, or error handling for a gateway client. A direct endpoint ([0036](../decisions/0036-cli-direct-endpoint.md)) is a separate inbound path for one local program to one authored server: the server's own input schemas check each call, and the endpoint has its own key and refusals, and no size limits.

Local authored runtime and listener construction is lazy. Offline server discovery does not read authored resources or open a listener. The one listener opened at start is a direct endpoint, and the runtime behind it still starts on its first call. Only selection of that server, or a call on its direct endpoint, starts its shared initializer; a startup failure stays local to that selection and does not prevent Microsoft upstreams or later offline discovery. Closing the application disposes an initialized or still-initializing private runtime.

The official SDK documents factory-based serving over [stdio](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio) and [Streamable HTTP](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md). Its [in-memory transport guidance](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/core-internal/src/util/inMemory.ts#L8) directs production same-process connections toward local Streamable HTTP. Production in-memory links and upstream stdio adapters are outside this foundation.

## Supported connection paths

The client's connection to Spotultra is independent of the upstream server class. The accepted paths are:

| Client to Spotultra | Upstream server | Spotultra to upstream | Current pass |
| --- | --- | --- | --- |
| Local stdio | Spotultra-authored | Private loopback Streamable HTTP, in the same process, one endpoint per authored server. | Implemented for API operations and the CLI server. |
| Local stdio | Microsoft-hosted | Remote Streamable HTTP over HTTPS. | Implemented. |
| A local program on the direct endpoint, loopback Streamable HTTP with a key from an endpoint file | Spotultra-authored, named in `direct_host.servers` | None: the program calls the authored server, in the same process, without the gateway. | Implemented for the CLI server ([0036](../decisions/0036-cli-direct-endpoint.md)). |
| Shared Azure-hosted Streamable HTTP | Spotultra-authored | Private loopback Streamable HTTP, in the same process. | Deferred. |
| Shared Azure-hosted Streamable HTTP | Microsoft-hosted | Remote Streamable HTTP over HTTPS. | Deferred. |

These are the two upstream categories. Third-party upstreams are remote Microsoft MCP servers; users do not install third-party MCP software or runtimes. User-added definitions remain within the same permitted categories and cannot introduce executable module loading.

All upstream connections use Streamable HTTP. Endpoint definitions and connection settings are maintained inputs, described in [data and configuration ownership](data-and-configuration.md). The first pass supplies 15 Microsoft endpoint-context records, with explicit UUID bindings for item-scoped records.

## Runtime ownership

| Reserved boundary | Responsibility |
| --- | --- |
| `packages/spotultra-mcp/src/server/` | Construct gateway MCP server instances with one shared capability-registration definition for both inbound transports. |
| `packages/spotultra-mcp/src/composition/` | Import the included authored-server factories and assemble the application through public package interfaces; open the direct endpoints and their endpoint files. |
| `packages/spotultra-mcp/src/hosting/` | Host the authored server instances on private loopback HTTP endpoints in the application's process, for the gateway and for a direct endpoint. |
| `packages/spotultra-mcp/src/transports/stdio/` | Serve the gateway to a local client through standard streams. Read each line as it arrives, and spool a long string value to `spotultra-data/spool/<pid>/` in place of holding it ([0038](../decisions/0038-request-payloads-streamed-end-to-end.md)). |
| `packages/spotultra-mcp/src/transports/streamable-http/` | Serve the gateway through its shared, Azure-hosted HTTP boundary. |
| `packages/upstream-mcp/src/clients/` | Expose negotiated upstream MCP capabilities through the gateway core's public contracts. |
| `packages/upstream-mcp/src/transports/streamable-http/` | Connect to private authored-server endpoints and remote Microsoft HTTPS endpoints. |
| `packages/upstream-mcp/src/lifecycle/` | Own upstream connection readiness, cancellation, closure, and connection-resource cleanup. |

Only application composition depends on concrete authored-server packages. The gateway core and generic upstream client package do not import those servers. Authored servers use their own public MCP server interfaces and do not depend on gateway implementation details or the gateway core merely to operate as MCP servers.

The gateway core remains transport-independent. The complete package dependency direction is documented in [Node.js workspace boundaries](node-workspace.md).

## Standard streams

In local stdio mode, the application's stdout is exclusively the gateway's MCP protocol channel. Diagnostics from the gateway and every authored server hosted in its process belong on stderr. Startup banners, debugging output, and ordinary server logs must not enter stdout.

The [SDK stdio guidance](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio) explains this protocol boundary. Authored upstream servers communicate over their private HTTP endpoints and do not own the application's stdin or stdout.

Stdin is read by Spotultra's own stdio transport in place of the SDK's whole-line reader, with the SDK's message parsing and its handling of malformed lines. A string value whose decoded text is longer than `stdio.spool.threshold_bytes` is written to a spool file while it arrives. The message carries the file's path only inside the gateway tool's call arguments; anywhere else the text is put back before dispatch. The files of one request belong to that call's scope, which the transport dispatches the message in through an `AsyncLocalStorage`; a path is a reference only inside its own call, and the scope is released when that call's handler settles or its answer is written, never by a JSON-RPC id ([0038](../decisions/0038-request-payloads-streamed-end-to-end.md)). Stdout is written as before.

## HTTP caller and endpoint boundaries

The shared Azure-hosted gateway uses an Azure app for authentication. Its inbound adapter establishes verified caller context and owns HTTP authentication, Host, and Origin validation responsibilities before routing requests.

Private authored-server endpoints remain internal to application hosting and must not be exposed as public routes that bypass the gateway. Loopback placement alone does not establish authorization. A direct endpoint is not a public route: it listens only on loopback, has its own random key, which is written to an endpoint file only the user can read and is never the gateway hop's credential, and applies the same exact Host and path checks and the refusal of any Origin; it takes requests and replies of any size. It belongs to the local instance; how a remote program reaches an authored server on a hosted instance is part of hosted authentication. Gateway-facing authentication and authorization to Microsoft upstreams are separate responsibilities. The local authored hop requires an instance-specific random in-memory credential, exact Host/path checks and no Origin. It bounds replies, and sets no size on requests. A cancelled gateway call ends its own request to the hop, and the host aborts a request whose connection closes, so the cancellation reaches the authored server's tool ([0038](../decisions/0038-request-payloads-streamed-end-to-end.md)). Its token resource remains null; composition injects a separate private-header supplier, and a supplier of per-call headers that carries the call's spool scope (`spotultra-call`), which the host runs the request inside and refuses when that scope has ended. The authored server receives trusted selected-account context and a resource-specific token source in-process. Microsoft tokens never cross loopback. The hosted version must replace the local constant caller context with verified per-caller authority.

Each request must retain its verified identity and authorization scope through routing and upstream execution. Mutable caller credentials, selected accounts, tenant context, and conversation state must not be stored in a process-wide server singleton shared by unrelated callers. Shared construction functions are distinct from shared mutable server instances.

Server-instance ownership must follow the selected SDK's request or connection lifetime. Immutable catalogs and demonstrably caller-neutral resources may be shared; caller-bearing resources require explicit ownership and disposal. The SDK's [HTTP factory guidance](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md#understand-the-per-request-factory) describes request-scoped construction.

Local stdio uses explicit MSAL browser login and OS-protected persistence. The selected modes are a user-owned app registration, recommended, and the Microsoft CLI client identity, explicitly selected as an alternative. Neither reuses an Azure CLI session. The user-owned app asks at sign-in only for permissions a user can consent to, by name; administrator permissions are never a condition of signing in ([0012](../decisions/0012-named-sign-in-scopes.md)). Normal tool requests acquire silently for the selected tenant/account and resource; they never open a browser. The Windows adapter remains unverified, as recorded in [limitations](../limitations.md).

## Request and connection lifetime

Core contracts carry correlation, cancellation, and progress context without depending on an inbound transport. Adapters translate protocol-specific context without changing the ownership of the request or its resources.

Application composition owns overall startup and shutdown. Application hosting owns private listeners and hosted authored-server resources. Upstream lifecycle code owns its client connections. Each authored server must provide a disposal boundary for its own resources; closing an MCP connection alone does not establish complete resource cleanup.

Connection readiness is awaited independently of cleanup's lifetime cancellation. Original connection errors are recorded before retirement. An unexpected established-connection close is distinct from caller cancellation; recoverable transport diagnostics and protocol/result-validation errors do not alone invalidate a healthy session.

The ordinary HTTP request deadline bounds credentials, response-header establishment, and ordinary or POST-streamed response bodies. A successful standalone GET `text/event-stream` response releases that deadline after headers, while retaining response-byte bounds, transport/caller cancellation, and pool lifetime ownership. Idle expiry and shutdown still close that stream; the request timer must not create a periodic reconnect loop by itself.

Request cancellation must not close listeners, connections, or server resources owned by other callers. The foundation has no per-server process supervisor or child-process cleanup boundary.

## Execution tradeoff

The accepted model fits primarily asynchronous Microsoft API work while avoiding one runtime process per authored server. Authored servers still share the gateway's event loop, memory, and failure domain. Implementations must bound concurrency and response processing so one capability does not monopolize the application.

Separate execution is not selected for this foundation. A future authored server with demonstrated blocking, native-runtime, resource, or isolation requirements would require a documented architecture change.

Implementation choices not established here are maintained in [open decisions](../decisions/open-decisions.md). Implemented paths have been compiled and statically reviewed; functional and live-service verification remain separate from the accepted architecture.
