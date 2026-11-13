# Known limitations

This is the sole live list of implementation limitations. Open design choices belong in [open-decisions](decisions/open-decisions.md). Reported endpoint proofs are described in [catalog provenance](development/upstream-catalog-provenance.md).

| Area | Current limitation |
| --- | --- |
| Verification | The corpus-driven `api-operations` path has no tests. The application regressions were adjusted for the corpus root and data setup changes but have not been re-run since. Native caches, live delegated REST permissions, Windows and Microsoft service response compatibility remain unverified; no sign-in or Microsoft call has been made through this implementation. |
| Inbound transport | Only stdio is implemented. Shared Azure-hosted Streamable HTTP and its authentication are deferred. |
| Authored servers | `api-operations` and authenticated private loopback hosting are implemented. Shared hosted inbound HTTP and future authored capabilities remain separate work. |
| API coverage | `api-operations` interprets every operation in the configured reference corpus, but the operation executor has not been run against live Fabric, Power BI or OneLake services. REST credentials, permissions and current service behavior are unverified. |
| API error bodies | Microsoft error response bodies are not returned to the caller; only the outcome and status are reported. |
| Corpus root | The corpus is read from a configured root with no default. Without one, the API operations server cannot be selected. |
| Data filesystem | Setup requires canonical paths with no symlinked ancestor, including above the data root, and uses POSIX owner-only permissions; Windows needs an equivalent permission implementation. |
| DAGs | DAGs are not available; multi-operation workflows must be driven by the caller one operation at a time. |
| Hardening | Production hardening of `api-operations` (validation layers, byte and depth budgets, integrity digests, retention of runtime artifacts) is deferred. Runtime artifacts contain tenant data in owner-only local files and are not cleaned up automatically. |
| Setup | Setup only creates the user and runtime namespaces and preserves existing files. Data homes created before [0005](decisions/0005-corpus-driven-api-operations.md) may keep an unused `manifest.json` and `shipped/` directory. |
| Hosted storage | Repository interfaces preserve caller scope, logical IDs and conditional object semantics, but the Azure Storage adapter, provisioning and distributed hosted execution are not implemented. No PostgreSQL is used. |
| Platform | macOS is the initial development target. Windows DPAPI and browser-launch paths exist but have not been verified on Windows; other platforms have no configured protected-storage layout. |
| Secure persistence | There is no plaintext token fallback. OS/native dependency availability, Keychain prompts, and platform permissions can prevent login. Status reads selection metadata and does not prove token validity or Microsoft access. |
| Vendor authentication waits | MSAL cache work uses one cancellation-aware lane per local authentication instance. Each caller has its own deadline and canceled pending work is removed. An active SDK operation retains exclusive cache access until it actually settles; while it remains active after cancellation, new work returns auth_cache_busy. The wrapper cannot forcibly terminate native or vendor work. |
| Alternative client identity | The Microsoft CLI client identity is an owner-selected alternative supported by the reference observations, not a promise that Microsoft permits or will preserve that use for distributed clients. User-owned app registration remains recommended. |
| Renewal | Silent acquisition delegates cache and expiry handling to MSAL. Forced refresh succeeded in the separate proof; ordinary renewal after real expiry remains unverified here. |
| Interactive timeout | MSAL does not expose a cancellation handle for its built-in interactive listener. The CLI exits on login failure/timeout to terminate remaining listener work; an API timeout alone cannot stop all SDK work. |
| Partial login | If one resource sign-in succeeds and a later one fails, protected state for the first can remain while new tenant/client flags are not saved to the user profile. Retry with the same flags or explicitly select the successful resource. |
| Stateful upstreams | Connections are reused only within configured capacity and idle limits. Idle expiry, eviction, restart, or failure can end stateful sessions such as Power BI Authoring; session setup may need repeating. |
| Administrative failures | Tool calls are not automatically replayed. A timeout, cancellation, transport error, or unsupported interaction can leave an administrative effect unestablished; inspect Microsoft state before deciding whether to call again. |
| MCP coverage | The broker forwards tool calls. Upstream resources, prompts, tasks, sampling, elicitation/multi-round input, subscriptions, and progress forwarding are not exposed in this pass. |
| Approval granularity | The client sees one conservatively annotated broker. Its per-tool allow/deny and approval settings cannot independently classify individual upstream tools. Upstream annotations are displayed as hints, not treated as authorization. |
| Bounds | Large catalogs, individual schemas, inputs, or results can be refused by maintained byte, depth, page, and connection limits. Results are not silently truncated into apparent success. |
| Schema validation | AJV schema/regular-expression work is synchronous. Byte/depth bounds do not establish a hard CPU isolation boundary in the shared process. |
| Schema dialects | Argument validation accepts the implemented AJV dialects and fails closed for unsupported dialects such as draft-04. Claude observed no explicit schema dialect declarations in the tested live catalogs; future schema changes can still encounter unsupported dialects. |
| SDK output validation | The SDK may reject an output schema before sending, or reject a returned result after execution. Its public error does not reliably distinguish those stages. The gateway retains an unestablished outcome and does not replay the call; a protocol error alone no longer retires an otherwise-open session. |
| User profiles | User profiles contain settings and account-selection metadata, not tokens. Writes are atomic but concurrent configuration writers have no cross-process merge lock. |
| Upstream prerequisites | Tenant settings, delegated permissions, item existence, licensing, and capacity still govern Microsoft access. No third-party MCP server software installation is required. |
| Upstream input quirks | A service can impose constraints absent from its advertised schema. The catalog records the observed global Eventhouse executeQuery requirement to supply maxRecords explicitly; the gateway does not invent or retry arguments. |
| Reference outcomes | Some write operations were not exercised in the proof. Operations Agent action updates returned HTTP 500. Reference success does not certify every tool or future endpoint version. |
| Distribution | The local bundled CLI exists, but a clean installed-artifact verification, public package ownership, licensing, and public publication have not been completed. |
