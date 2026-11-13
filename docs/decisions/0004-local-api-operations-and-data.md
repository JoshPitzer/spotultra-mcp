# Local API operations and product data

Status: first coding round authorized by the owner; Codex implements and Claude reviews. Superseded in part by [0005](0005-corpus-driven-api-operations.md): its operations, DAGs, shipped definitions and setup layout no longer apply. The data-directory default and layout are superseded by [0006](0006-user-data-directory-and-downloads.md).

Date: 2026-11-12.

## Scope and naming

Implement the first complete authored server as `@spotultra/server-api-operations`, in `packages/servers/api-operations`, discovered as `spotultra/api-operations`. Additional authored packages follow `@spotultra/server-<capability>` and `spotultra/<capability>`, with composition explicitly importing their factories. Operation and DAG identities use provider/domain/action names; historical numeric corpus IDs remain provenance.

The initial set contains five delegated Power BI GET operations and the static semantic-model refresh-evidence DAG. It collects evidence and does not trigger a refresh or establish a diagnosis. HTTP 202 and bounded or unsupported continuation evidence are partial. Write operations, application-only identity, OneLake-specific audiences, collection fan-out and long-running-operation polling remain outside this implementation.

No PostgreSQL or other database is required. The previous platform's Engine, role/task workflow gates, callback proofs, administrative identity, SQL repositories and ADLS deployment are not product runtime dependencies.

## Setup and ownership

An explicit `setup` command provisions a dedicated `spotultra-mcp-data` directory. The default is beneath the configured application state home; `--data-home` or `SPOTULTRA_DATA_HOME` selects another root. The installed artifact remains separate from user-authored and execution content.

The common layout is:

```text
spotultra-mcp-data/
  manifest.json
  shipped/servers/<capability>/operations/
  shipped/servers/<capability>/dags/
  user/servers/<capability>/operations/
  user/servers/<capability>/dags/
  runtime/servers/<capability>/instances/<instance>/owners/<owner>/runs/
```

Shipped definitions originate in the owning server package's data directory. Build verifies their canonical digests against a manifest included in the installed artifact. Every copied shipped-definition load verifies that trusted manifest; a user-writable location cannot establish shipped provenance on its own. User definitions follow the same strict schemas and supported-feature admission. Duplicate identities are rejected rather than silently replacing product content.

Setup records ownership, copies maintained assets and creates extension/runtime namespaces without overwriting user or execution files. It uses an exclusive setup lock and atomic owned-file publication. Abandoned locks and removed shipped paths require explicit recovery or migration, rather than inferred takeover or deletion.

## Authentication and serving

The application lazily hosts the complete authored server in its existing process through private loopback Streamable HTTP when that server is first selected. Resource or listener failures remain local to that server; offline discovery and Microsoft upstream startup remain independent. The adapter receives a generic private-header authorization supplier; authored records retain `resource: null`. A random instance credential authenticates the internal hop and is never persisted. Microsoft tokens are acquired only by the injected resource-specific token source inside execution.

Authentication exposes a bounded metadata-only selected-account context with tenant and stable account ID. It retains selected-account and management-generation guards. Composition binds this trusted context to the server's token source and checks it around token acquisition. The server has no dependency on the gateway, gateway core, upstream adapter or authentication implementation.

## Files now, Azure Storage later

Server-owned definition and run/evidence repositories use asynchronous domain interfaces, logical IDs, content digests, create-only publication and version-checked updates. Local adapters provide the initial implementation. Canonical definition hashes and backend concurrency versions are separate facts.

Future container-hosted Streamable HTTP must read maintained datasets and read/write user/runtime objects through Azure Storage. Container-local disk must not become authoritative hosted state. That adapter, hosted caller authentication and resource lifecycle are deferred. Interfaces retain explicit trusted invocation context and owner scope; a future host must provide verified per-caller authority.

Runs belong to their creating instance. Opaque run identities retain that namespace so a later authorized instance can read previous evidence. Account changes cannot expose another account's runs. Deadlines terminate authority, late completions are discarded, and expired nonterminal records are reported as interrupted. No shared worker pickup or automatic restart/replay exists. Retention maintenance can retire an authorized account's prior-instance records after their terminal age or deadline plus retention. It uses bounded incremental traversal, version/scoped revalidation and atomic quarantine before deleting known ordinary files. It never resumes a run or deletes another account's evidence. Maintenance occurs during subsequent use; no separate background cleanup service is installed.

## Verification

The owner explicitly authorized completing local tests during this coding round. The complete suite passes 216 tests with no failures, cancellations or skips; build and static source/import, runtime-schema and deterministic import checks also pass. The suite uses synthetic identities, temporary state and isolated loopback services. Native authentication, current REST permissions and live service behavior remain independently unverified. Claude reviews fingerprinted source candidates; that review is distinct from executed regression evidence.
