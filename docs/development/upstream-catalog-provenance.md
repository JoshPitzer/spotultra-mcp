# Microsoft upstream catalog provenance

The maintained catalog is [microsoft-upstreams.json](../../packages/spotultra-mcp/data/microsoft-upstreams.json). It contains 15 endpoint contexts observed by the separate Microsoft sign-in proof on 2026-11-12. An endpoint context identifies a service URL and any workspace/item binding needed to reach it; it does not certify every capability offered by that service.

## Evidence and ownership

The catalog was derived from these external proof records, read without executing them:

- [Proof target definitions](/Users/kjk/Documents/projects/spotultra-workspace/src/targets.mjs).
- [Proof observations and later owner decisions](/Users/kjk/Documents/projects/spotultra-workspace/analysis-requirements.md), particularly the status summary, individual server sections, final user-owned app results, write results, and sign-in options.

Those paths are provenance references only. Product code and resource loading must not read the proof workspace. Tenant identifiers, account identifiers, app registrations, and item identifiers from the proof are not included in the product catalog.

The earlier [test inventory](microsoft-upstream-test-inventory.md) predates the completed proof. It remains a separate record and was not rewritten as part of creating this catalog. The completed proof added Power BI Authoring and the documented Fabric IQ endpoint to the earlier endpoint inventory.

## Endpoint contexts

| Catalog ID | Resource selection | Required endpoint context |
| --- | --- | --- |
| `microsoft/fabric-core` | Fabric | None |
| `microsoft/powerbi` | Power BI | None |
| `microsoft/powerbi-authoring` | Power BI | None |
| `microsoft/fabric-iq` | Power BI | None |
| `microsoft/fabric-iq-m365` | Fabric | None |
| `microsoft/warehouse` | Fabric | None |
| `microsoft/warehouse-item` | Fabric | Workspace and item |
| `microsoft/eventhouse` | Fabric | None |
| `microsoft/eventhouse-item` | Fabric | Workspace and KQL database item |
| `microsoft/activator` | Fabric | Workspace and Reflex item |
| `microsoft/operations-agent-configure` | Fabric | Workspace and Operations Agent item |
| `microsoft/operations-agent-query` | Fabric | Workspace and Operations Agent item |
| `microsoft/data-agent` | Fabric | Workspace and Data Agent item |
| `microsoft/ontology` | Fabric | Workspace and Ontology item |
| `microsoft/learn` | Public, no token | None |

The resource identifiers refer to application-owned authentication configuration. The proof used the Fabric audience for the Fabric resource and the Power BI audience for the Power BI resource. Not every service's documentation explicitly states its audience; these selections preserve the observed successful combinations without claiming a universal or permanent acceptance policy. In particular, the Fabric IQ M365 path accepted both audiences in the proof, while the catalog deliberately selects its tested Fabric combination.

Endpoint path spelling and case are preserved from the tested targets. Item-scoped templates use `workspaceId` and `itemId` placeholders; users supply their own identifiers. Global Warehouse and Eventhouse endpoints can still require workspace and item arguments in a selected tool's live schema. For item-scoped Eventhouse, the proof used the KQL database identifier, not the containing Eventhouse identifier.

## What the proof establishes

The final record reports initialization, live tool discovery, and a representative read call for each endpoint context. It reports successful execution with both the alternative Microsoft-registered client and the user's own public-client app, after the latter received additional delegated permissions. It also reports selected write operations against disposable resources through the user-owned app.

These observations belong to the proof's tenant, permissions, capacity, client library versions, and point in time. They do not validate the new gateway implementation, establish access for another tenant, or establish that all upstream tools were exercised. No live requests, sign-in, tests, or proof scripts were executed while authoring this catalog.

The catalog therefore contains no fixed tool counts, copied tool schemas, inferred read-only classifications, or frozen server versions. The gateway discovers live tools progressively, describes the selected tool, and detects schema changes before execution. Tool annotations are returned as observed; a read-only proof does not make an unannotated tool read-only, and a successful read through a general SQL tool does not make that tool safe for arbitrary queries.

## Material proof qualifications

- Power BI Consumption and Authoring require the applicable Power BI MCP tenant setting. The proof's initial `FeatureNotAvailable` result was resolved after that setting was enabled.
- Copilot-backed Power BI query generation succeeded on paid F2 and was refused on trial capacity. Data Agent execution likewise succeeded on paid F2; creating the Data Agent on trial capacity was refused. Capacity, licensing, and service-specific tenant settings remain deployment prerequisites.
- The user-owned app initially failed on Warehouse, Eventhouse, Activator, and Ontology with the first set of documented permissions. It succeeded after additional delegated permissions were granted. Some servers required `Item.ReadWrite.All` and `Item.Execute.All` even for the tested read. The catalog's resource selection does not create those permissions or consent.
- Power BI Authoring is stateful. A single upstream session must retain its server-issued session identity and authoring connection across related calls.
- Global and item-scoped Eventhouse endpoints exposed different server implementations and annotations. Their discovery results must not be treated as interchangeable.
- Operations Agent endpoints negotiated an older protocol revision than several other tested servers. A compatible SDK must negotiate the upstream protocol rather than assume one uniform revision.
- `add_or_update_agent_action` returned HTTP 500 twice in the Operations Agent configure proof. Its cause remains unresolved. Successful neighboring operations do not establish that this operation will work.
- Selected write operations were deliberately held or not exercised: OneLake immutability changes, workspace role assignments, Activator rule writes, Operations Agent start/stop, and most authoring write operations. Feature refusals also occurred for shortcut-cache reset and diagnostics modification.
- Windows DPAPI behavior, ordinary silent renewal after actual token expiry, and the owner's Keychain prompt observation were not established by the final record. Forced silent refresh was observed; it is not the same test as expiry-driven renewal.
- Using a Microsoft-registered client ID was observed as an alternative sign-in path. It is not proof of a durable public-product entitlement to that registration. The owner-selected primary path is the user's own public-client app; existing `az login` sessions are not reused.

Public Microsoft Learn uses no authentication resource. It must not cause Microsoft account selection, protected-cache initialization, or bearer-token acquisition merely to use that public service.
