# First independent review remediation

Date: 2026-11-12.

The owner authorized correction of Claude's first-pass findings. The reviewed preceding candidate contained 89 non-ignored files with aggregate SHA-256 `01466cfb717652d278c5b83fc69e09e0a6386aa79d9a07a99fb2682b63fd1aaf`. Claude's reported local checks and observations apply to that candidate, not automatically to this revision.

## Corrected defects

| Finding | Correction |
| --- | --- |
| Connection failure masked by cleanup cancellation | Record the mapped failure before retirement, separate readiness waits from cleanup cancellation, preserve original auth/permission/HTTP causes, and distinguish real connection closure from caller cancellation. |
| Silent acquisition holds a global lock after deadline | The final cache lane gives every caller a cancellation/deadline signal, removes expired queued work, and retains actual SDK exclusion until an active operation settles. It does not let a timed-out operation return late credentials or start overlapping cache work. |
| User records appear indistinguishable from shipped records | Assign runtime-owned `source` provenance after input validation and include it throughout progressive gateway results. Profiles cannot self-assert that provenance. |
| Upstream tool errors appear successful to the MCP host | Preserve the result body and propagate upstream `isError: true` to the broker's outer MCP tool result. |
| Missing local executable link | Refresh npm's workspace bin link after the CLI bundle exists, with lifecycle execution disabled. The public package remains private pending release decisions. |

## Related source-confirmed corrections

The installed SDK validates output after some completed calls and can throw a protocol error at that stage. Such an error is not evidence that the connection failed. Preserve the session unless its actual transport closes, retain conservative outcome uncertainty, and do not replay or infer completion from error text.

The SDK can open a standalone SSE GET on a retained connection. Its successful response releases the ordinary request timer after headers; byte bounds, caller/transport cancellation, and pool idle/shutdown ownership remain. POST/tool streams retain their ordinary request deadline. This avoids making the ordinary timer itself a periodic reconnect trigger without overriding private SDK methods or fabricating responses.

## Verification boundary

Compilation, bundling, package-boundary checks, and no-comments source checks passed after these code changes. The workspace executable link was inspected as present and executable. No functional tests, protected-cache access, sign-in, live Microsoft calls, cloud writes, deployments, publications, or commits were performed by Codex for this revision.

Independent rechecking should prioritize the original credential-provider connection repro, real-close versus caller-cancel classification, bounded silent-acquisition concurrency, result provenance, top-level tool error propagation, and the stream lifetime policy. Execution requires the owner's authorization to the reviewing session. Remaining limitations are maintained only in [limitations](../limitations.md).

## Follow-up: parallel account resolution

Claude reported that the previous candidate passed the original offline regressions and the live read-only pass across all 15 endpoints in both authentication modes. A staggered parallel case then exposed transient null values from repeated `getAccountByHomeId` lookups overlapping other MSAL cache operations. A sequential call immediately afterward succeeded, so the null lookup did not establish that the user had signed out.

That revision resolved AccountInfo once for the runtime and pinned selection, shared in-flight resolution, and reused that account object for resource-specific silent acquisition. Account metadata is not an access-token cache. Selection-file checks and generation guards remained in force; management changes and authoritative missing-account errors invalidated the resolved account. It removed repeated account lookup races but did not serialize silent cache access; the mixed-audience follow-up below supersedes that concurrency assumption.

The catalog also records the observed global Eventhouse maxRecords quirk without changing arguments or introducing a retry. Compilation and static checks cover the source correction; the revised parallel/live behavior requires Claude's independent recheck under the owner's authorization.

## Follow-up: mixed-audience silent acquisition

Claude confirmed that account lookup failures stopped and the offline regressions passed, but reproduced intermittent interaction-required errors under mixed Fabric/Power BI parallel traffic. A serialized credential wrapper eliminated those errors in the reported comparison, while upstream HTTP 429 responses remained correctly surfaced as service throttling.

The authentication package now serializes actual MSAL account resolution and token/cache operations through one local lane. Microsoft tool calls remain parallel. Each caller's deadline includes queue wait and execution; canceled queued work is removed. An already-running SDK operation holds the lane until its actual promise settles, preventing overlapping cache operations after the wrapper deadline. New work during that canceled-but-still-running interval fails with auth_cache_busy rather than waiting without a bound or reporting a false sign-out.

The maintained `silent_acquire_attempts` setting permits two silent attempts. A recoverable missing-account or interaction-required failure gets one retry under the same deadline and selection guards before being classified as requiring explicit sign-in. Other failures, cancellation, tenant mismatch, and selection changes are not retried. There is no browser fallback and no retry of a Microsoft tool call.

Compilation, bundling, and static boundary/no-comments checks passed. A scoped source review found no blocker in queue cancellation, cache exclusion, or identity guards. Codex did not run tests or Microsoft calls; Claude's targeted mixed-audience parallel recheck is still required.

## Owner-authorized local regression execution

The owner subsequently authorized tests. Added a repeatable Node regression suite and ran `npm test`: 107 passed, zero failed, zero skipped. The build, package-boundary check, and no-comments check also passed.

Authentication coverage includes 20 fresh instances and 80 staggered mixed-audience acquisitions through a mock SDK that fails on overlap, queue exclusion and cancellation, deadline cleanup, account-cache invalidation, bounded retry counts, and selection changes. Integration coverage includes actual stdio client/server communication and isolated local HTTP/SSE servers for connection errors, result validation, session retention, and stream cleanup.

The initial complete run exposed a fixture assumption about modern discovery and then empty GET handling in the mock HTTP server. Those test fixtures were corrected to match the pinned SDK's actual legacy initialization and normal GET behavior. No production source change was required by this run. The final full suite passed.

These tests did not use native Keychain/DPAPI, real sign-in, user credentials, Microsoft services, or tenant data. They establish local behavior and protocol handling; the actual vendor/native mixed-audience case remains for the separately authorized live recheck.
