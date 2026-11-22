# A write precondition whose read finds nothing

Status: implemented with offline tests.

Date: 2026-11-22.

## Problem

A write whose contract declares `concurrency` (kind `etag`) is sent only after the server reads the resource its declaration names and copies the ETag into `If-Match`. A create-or-update (a Fabric OneLake data access role, for example) must also work when the resource does not exist yet. Its read then answers 404, and the server refused the write with `precondition_read_refused` for every answer that was not a terminal 2xx variant, so a create-or-update through a precondition could only update. A plain 404 cannot be taken as "the resource is missing" either: Fabric answers 404 with the same top-level code for a missing role and for a missing item that would hold it, and a write sent after a missing item is not a create.

Fabric's answers, observed in the development tenant:

- missing role: 404, `{"errorCode":"EntityNotFound","moreDetails":[{"errorCode":"OneSecurityRoleNotFound", ...}], ...}`;
- missing item: 404, `{"errorCode":"EntityNotFound", ..., "relatedResource":{...,"resourceType":"Item"}}`, with no `moreDetails`.

## Decision

1. **Grammar.** A response variant of a GET contract may declare `lifecycle: {"kind": "absent", "error_codes": [...]}`, for example `{"status": 404, "lifecycle": {"kind": "absent", "error_codes": ["RoleNotFound", "OneSecurityRoleNotFound"]}}`. Its status must be one of the absent statuses (404). It has only `status` and `lifecycle` (closed key set `absent_variant`); its lifecycle only `kind` and `error_codes` (`lifecycle_absent`); `error_codes` is a non-empty list of distinct non-blank strings. A contract needs at least one other variant, and statuses stay unique across all variants. Anything else refuses the contract as invalid. The kind name and the statuses are `absent_lifecycle` in `server-core`'s `config/contracts/grammar.json`; the key is `error_codes` in `config/contracts/keys.json`.
2. **Kept apart.** The loader returns absent variants as the contract's `absentResponses` (`{status, errorCodes}`), not in `responseVariants`. Every other consumer (the executor's lifecycle, projection, set-aside bodies, linked and reconciliation reads, the form and `describe`, `api-operations`' planning) sees the contract exactly as before, so a plain call of the read answered with the absent status is still `api_error_response`, and 2xx answers behave as before.
3. **The match.** The precondition read is answered by an absent variant only when its HTTP status equals the variant's status and one of the variant's `error_codes` is among the codes the error body carries. The codes a body carries are every value at the configured code paths (`code_paths`: the top-level `errorCode`, `error.code` and the others the error reply already reads), every `errorCode` of the items of `moreDetails` and every `code` of the items of `error.details` (`detail_codes`), and the code headers (`code_headers`), all in `config/execution/service-errors.json` (`serviceErrorCodes` in `src/execution/service-error.ts`). The top-level code alone is not enough for Fabric, as the bodies above show; the error reply's own `error_code` stays the first code path found.
4. **A code that names more than one absence.** A code listed in `error_codes` matches every body that carries it. `EntityNotFound` would match a missing role and a missing item alike. Choosing codes that name the resource the write creates is the contract author's responsibility; the server does not tell the two cases apart by any other field.
5. **The write.** On a match the write is sent unchanged, without `If-Match` (or the body member `apply` names). The reply's `precondition` member says so: `{"applied": false, "http_status": 404, "error_code": "<the listed code found>", "plane": ..., "id": ...}`. A precondition that was applied now also carries `"applied": true` beside `etag`, `plane` and `id`. The names are `precondition` in `config/execution/results.json`.
6. Any other answer refuses as before: a 404 with no listed code or no body, a listed code under another status, and a non-terminal 2xx (`precondition_read_refused`).

## Alternatives considered

- **Treat every 404 of the read as absent.** Not taken: a missing item answers 404 too, and the write would then be sent without a precondition where it cannot succeed or means something else.
- **Match only the top-level code.** Not taken: Fabric's top-level code for a missing role is `EntityNotFound`, the same as for a missing item; the role's own code is only in `moreDetails`.
- **Keep the absent variant in `responseVariants` with a new lifecycle kind.** Not taken: every consumer that finds a variant by status would then take the 404 as a declared answer and need its own exclusion.

## Consequences

- `server-core`: the contract loader (`contracts/response/variants.ts`, `contracts/loader/document.ts`, `contracts/model/types.ts`), the precondition (`lifecycle/concurrency.ts`, which receives the code extraction from the executor through `error_codes` in its input, since `lifecycle/` does not import `execution/`), `execution/lifecycle.ts`, `execution/service-error.ts` and `execution/executor/result.ts`.
- The corpus may now declare an absent variant on the reads its write preconditions name. Until it does, behaviour is unchanged.
- `packages/server-core/test/absent-precondition.test.mjs` covers it offline: a member read bound from a body member (`body:name` to `path:roleName`) and a collection read, each matched by a code in `moreDetails`, at the top level and in `error.details`, and refused for the missing-item body, a body with neither code, no body and another status; a 200 that still applies the ETag; `EntityNotFound` matching both bodies; a plain call of the read still an api error; and the loader's refusals. It has not been run against a tenant.
