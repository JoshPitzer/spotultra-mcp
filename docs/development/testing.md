# Local regression testing

Run from the repository root:

```sh
npm test
npm run check:boundaries
npm run check:source
npm run check:literals
```

The test script compiles and bundles first, then uses Node 26's built-in runner. No test framework dependency is added. Authentication fixtures use Node's experimental module-mocking flag only in the test process; this flag is not part of product startup.

## Current state

Since [0005](../decisions/0005-corpus-driven-api-operations.md) the `api-operations` package has no tests. Application tests that referred to shipped definitions, authored resources or the old tool names were updated or removed and have not been re-run.

## API/data result before 0005

On 2026-11-12 the owner explicitly authorized completing the tests. The full local suite, including the since-deleted `api-operations` tests, passed 216 tests, with zero failures, cancellations, skips or pending tests. The Node-reported duration was approximately 4.1 seconds, excluding the preceding build.

Coverage includes the existing authentication, gateway and HTTP/SSE regressions plus selected-account context, private credentials/hosting, explicit data setup and preservation, an actual CLI/stdio/private-HTTP discovery path, REST admission/projection/limits/202 handling, DAG snapshots and dependencies, user-file isolation, account-bound storage, cross-instance retention and late-publication guards.

The first sandboxed execution refused loopback listeners with `EPERM`. The suite was rerun with local-listener access; no tests were skipped. That run identified an oversized-string error classification mismatch and two raw HTTP fixture issues. The storage boundary now reports `storage_object_too_large` for an oversized valid string. The fixtures use Node HTTP for exact Host substitution and a declared-length rejection without a broken-pipe upload race. The complete subsequent suite passed.

Build, package-boundary, no-comments, maintained runtime-schema and deterministic operation-import checks also passed. These checks and tests use synthetic identities, temporary files, injected Microsoft responses and local listeners. No native cache access, browser sign-in, Microsoft calls, cloud changes or commits were performed. Live delegated permissions and response-format compatibility remain separate verification.

## Previous serialized-cache baseline

Before the API/data increment, the serialized-cache implementation passed 107 local tests. That historical run had zero failures, cancellations, skips or pending tests and took approximately 1.5 seconds, excluding build.

| Area | Passed | Coverage |
| --- | --- | --- |
| Authentication | 36 | Cache lane ordering/exclusion, pending and active cancellation, deadlines, account resolution, bounded retries, selected identity, and late results. |
| Gateway core | 44 | Progressive discovery, pagination, schema digests and dialects, argument validation, context binding, provenance, JSON bounds, completion and uncertainty facts, and no replay. |
| Application and stdio | 10 | CLI help/status without state creation, actual stdio discovery, broker errors, provenance admission, and configuration policy. |
| Upstream HTTP | 17 | Local SDK round trips, auth/error preservation, cancellation/deadline recovery, output validation/session retention, SSE lifetime, and bounded catalogs. |

The authentication stress test creates 20 fresh instances and performs four staggered Fabric/Power BI acquisitions in each. Its mock SDK throws if operations overlap. All 80 acquisitions succeeded, with one maximum active SDK operation and one account lookup per instance.

## Isolation and limits of evidence

Tests use synthetic identities, temporary state directories, fake credentials, and local loopback servers bound to OS-assigned ports. Native authentication runtime calls are mocked. No browser, Keychain, DPAPI, Azure CLI session, Microsoft endpoint, or tenant data is used.

The loopback server tests require the execution environment to permit local listeners. A listener permission failure is an environment failure, not a reason to skip or label the product as passing.

In-memory MCP links are used only in tests, consistent with the accepted production transport boundary. The HTTP tests include an actual SDK handler plus retained-session protocol fixtures.

These results do not establish the live MSAL/native-cache behavior or Windows support. Keep those qualifications in [limitations](../limitations.md). A live Microsoft run requires its own authorized scope and must not be inferred from `npm test`.
