# Microsoft upstream test inventory

Status: scope confirmed by the owner; contents under review. Date: 2026-11-12.

This document lists the remote Microsoft MCP servers that must be tested before the gateway design depends on them. It records what is known, what has been observed, and what is unknown. It is not a product catalog and does not populate `packages/spotultra-mcp/data/`.

## Source of the list

The endpoints, token audiences, and connection requirements come from the earlier `spotultra-ms-pbi-fabric` project: `mcp/src/operations/microsoft-mcp-peer.ts`, `mcp/src/operations/microsoft-mcp.ts`, and `mcp/src/operations/learn-proxy.ts`. Tool counts come from that project's skill reference `microsoft-mcp-providers.md`. They describe that project at the time it was written and have not been rechecked against Microsoft documentation.

The owner confirmed on 2026-11-12 that every row is in scope and that testing proceeds one server at a time, starting with Fabric Core and then Power BI. Items needed for item-scoped servers will be created for the purpose in the test tenant.

## Inventory

All authenticated endpoints are on host `https://api.fabric.microsoft.com`. All use Streamable HTTP.

| Server | Path | Token audience | Connection context | Tool catalog in earlier project | In scope |
| --- | --- | --- | --- | --- | --- |
| Fabric Core | `/v1/mcp/core` | Fabric | None | 29 tools | Yes |
| Power BI | `/v1/mcp/powerbi` | Power BI | None | 4 tools | Yes |
| Fabric IQ Power BI | `/v1/mcp/fabricaihub/integrations/m365` | Fabric | None | 2 tools | Yes |
| Fabric Data Warehouse, global | `/v1/mcp/dataPlane/sqlEndpoint` | Fabric | None | 1 tool | Yes |
| Fabric Data Warehouse, item | `/v1/mcp/dataPlane/workspaces/{workspaceId}/items/{itemId}/sqlEndpoint` | Fabric | Workspace and item | 1 tool | Yes |
| Eventhouse, global | `/v1/mcp/dataPlane/kqlEndpoint` | Fabric | None | 4 tools | Yes |
| Eventhouse, item | `/v1/mcp/dataPlane/workspaces/{workspaceId}/items/{itemId}/kqlEndpoint` | Fabric | Workspace and item | 4 tools | Yes |
| Activator | `/v1/mcp/workspaces/{workspaceId}/reflexes/{itemId}` | Fabric | Workspace and Reflex item | Never established | Yes |
| Operations Agent, configure | `/v1/mcp/workspaces/{workspaceId}/operationsAgents/{itemId}/configure` | Fabric | Workspace and Operations Agent item | Never established | Yes |
| Operations Agent, query | `/v1/mcp/workspaces/{workspaceId}/operationsAgents/{itemId}/query` | Fabric | Workspace and Operations Agent item | Never established | Yes |
| Fabric Data Agent | `/v1/mcp/workspaces/{workspaceId}/dataagents/{itemId}/agent` | Fabric | Workspace and published Data Agent item | Never established | Yes |
| Fabric IQ Ontology | `/v1/mcp/dataPlane/workspaces/{workspaceId}/items/{itemId}/ontologyEndpoint` | Fabric | Workspace and Ontology item | Never established | Yes |
| Microsoft Learn | `https://learn.microsoft.com/api/mcp` | None, public | None | 3 tools | Yes |

Token audiences:

| Name | Value |
| --- | --- |
| Fabric | `https://api.fabric.microsoft.com` |
| Power BI | `https://analysis.windows.net/powerbi/api` |

## What each test must establish

The question under test is whether a delegated user sign-in that uses no dedicated app registration is accepted by each server.

| Step | Establishes |
| --- | --- |
| MCP `initialize` | The server accepts the token and negotiates a protocol version. |
| MCP `tools/list` | The caller can read the live tool catalog. |
| One tool call, only where a tool is known to be read-only | The token is accepted for execution, not only for discovery. |

Record for each server: the client ID and audience of the token, the HTTP status, the negotiated protocol version, the server name and version, the tool count, and any error code. Never record the token, tenant identifiers, user identifiers, or returned tenant data.

## Test rules

- Tests are disposable and live outside this repository.
- Tokens are held in memory only and are never printed or written to disk.
- No tool that writes, or whose effect is unclassified, is called.
- Item-scoped servers are tested only against a workspace and items created for testing with the owner's agreement. No existing item is changed or deleted to make a test possible.
- A server that cannot be tested is recorded as untested with the reason, not as failed.

## Prerequisites to resolve before testing

| Server | Prerequisite |
| --- | --- |
| Fabric Data Warehouse, item | A workspace and a Warehouse or SQL analytics endpoint named by the owner. |
| Eventhouse, item | A workspace and an Eventhouse or KQL database named by the owner. |
| Activator | A workspace and a Reflex item named by the owner. |
| Operations Agent | A workspace and an Operations Agent item named by the owner. |
| Fabric Data Agent | A workspace and a configured, published Data Agent named by the owner. |
| Fabric IQ Ontology | A workspace and an Ontology item named by the owner. |
| Power BI, Fabric IQ Power BI, Eventhouse | The earlier project notes Copilot, licence, or capacity conditions on some tools. Their effect on connection is unknown. |

## Sign-in methods to test

| Method | Platform | Status |
| --- | --- | --- |
| Existing Azure CLI sign-in | macOS | Observed once, see below. Used for proof only. Not a product candidate until its token storage is verified against the no-plaintext requirement. |
| Interactive browser sign-in through Microsoft's library with a Keychain-protected cache | macOS | Preferred candidate. Accepted by Fabric Core, see below. |
| Interactive browser sign-in through Microsoft's library with a DPAPI-protected cache | Windows | Preferred candidate. Not tested. |

The owner's requirements for local sign-in are: no dedicated app registration, options for macOS and Windows, no user token stored in plaintext on the user's machine, and Microsoft best practice.

## Observations so far

One disposable probe was run on 2026-11-12 on macOS. It used the existing Azure CLI sign-in, whose token carries Microsoft's own Azure CLI client ID `04b07795-8ddb-461a-bbee-02f9e1bf7b46` and scope `user_impersonation`. It sent `initialize` and `tools/list` only.

| Server | Audience | Result |
| --- | --- | --- |
| Fabric Core | Fabric | HTTP 200. Server `FabricMCPServer` 13.0.28522.232. Protocol `2025-11-25`. 41 tools listed. |
| Power BI | Power BI | HTTP 403. JSON-RPC error -32003, `FeatureNotAvailable`. |
| Power BI | Fabric | HTTP 403. Same error. |

A second disposable proof was run on 2026-11-12 on macOS against Fabric Core only. It used `@azure/msal-node` 5.5.0 with an interactive browser sign-in, the same Microsoft Azure CLI client ID, no app registration, and a token cache held in the macOS login keychain through `@azure/msal-node-extensions` 5.5.0. It connected with `@modelcontextprotocol/client` 2.0.0 on Node.js 26.9.0.

| Step | Result |
| --- | --- |
| Sign-in | Accepted. Token audience Fabric, scope `user_impersonation`. |
| Token storage | Keychain item only. The one file on disk is a 2-byte change marker containing no token. |
| `initialize` | HTTP 200. Protocol `2025-11-25`. Server `FabricMCPServer` 13.0.28522.232. |
| `tools/list` | HTTP 200. 41 tools. |
| `tools/call` `list_workspaces` | HTTP 200, success. The tool is annotated read-only. No other tool was called. |
| Later runs | Signed in from the cache with no browser prompt. |

Not exercised in that proof: token refresh after the access token expires, and whether macOS shows a Keychain access prompt.

The same proof was extended to Power BI on 2026-11-12, using the same sign-in path.

| Step | Result |
| --- | --- |
| `initialize` | HTTP 403. JSON-RPC error -32003, `FeatureNotAvailable`. Response header `x-ms-public-api-error-code: FeatureNotAvailable`. No authentication challenge. |
| Variations | Same result with the Power BI and the Fabric audience, and with protocol versions `2025-11-25`, `2025-06-18`, and `2025-03-26`. |
| Tenant setting, read through `GET /v1/admin/tenantsettings` | `PowerBIMCP`, "Users can use the Power BI Model Context Protocol server endpoints (preview)", group Integration settings: disabled. |

The owner enabled that tenant setting on 2026-11-12 and the proof was run again with the same sign-in path and the Azure CLI client ID.

| Step | Result |
| --- | --- |
| `initialize` | HTTP 200. Protocol `2025-11-25`. Server `PowerBIMCPServer` 1.0.0. |
| `tools/list` | HTTP 200. 4 tools: `ExecuteQuery`, `GenerateQuery`, `GetSemanticModelSchema`, `GetReportMetadata`. |
| Tool call | Not made. Every tool requires a semantic model or report identifier, and no test artifact exists yet. |

`ExecuteQuery` and `GenerateQuery` are annotated read-only. `GetSemanticModelSchema` and `GetReportMetadata` carry no annotations.

Microsoft documents the following, last checked 2026-11-12:

- The tenant setting is a prerequisite for the Power BI MCP endpoints. Source: [Register Power BI MCP servers for MCP clients](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-external-clients).
- The hosted Power BI servers "work with MCP clients that ship with a preregistered Microsoft Entra application, such as Visual Studio Code and the GitHub Copilot CLI." Other clients are told to register their own Microsoft Entra app with delegated Power BI Service permissions `Dataset.Read.All`, `MLModel.Execute.All`, and `Workspace.Read.All`. Same source.
- A second hosted Power BI server exists, the Authoring server, at `/v1/mcp/powerbi/authoring`. It is not in the inventory above and its scope is an owner decision. Same source.

No other server has been tested.

## Unknowns

- Whether Power BI accepts the Azure CLI client ID for tool execution. It is accepted for `initialize` and `tools/list`, although Microsoft's documentation directs clients without a preregistered application to register their own. The token carries scope `user_impersonation`, not the documented Power BI permissions. A tool call against a test semantic model is needed.
- Whether a token accepted for `tools/list` is also accepted for tool execution on each server other than Fabric Core.
- Whether relying on Microsoft's Azure CLI client ID in a distributed product is permitted and durable. Microsoft controls that registration and can change what it allows.
- The two high-severity advisories `npm audit` reported in the proof's dependency tree. Not investigated.
- The live tool catalogs of the four servers marked "Never established".
- Whether the endpoint paths above are still current. Fabric Core listed 41 tools in the probe against 29 in the earlier project, so catalogs change without notice.
