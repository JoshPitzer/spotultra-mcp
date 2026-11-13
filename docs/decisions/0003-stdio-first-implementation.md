# Stdio-first implementation

Status: first implementation authorized by the user.

Date: 2026-11-12.

Refines the implementation status in [0002](0002-single-process-gateway-and-upstreams.md) without changing its accepted process model.

## Scope

Implement the local gateway and add the tested Microsoft Streamable HTTP upstreams. Prioritize stdio, progressive discovery, explicit secure sign-in, data-owned settings, and enforceable modular package boundaries. Preserve authored-server and Azure-hosting boundaries without inventing administrative capabilities or exposing hosted HTTP without authentication.

## Implementation choices

- Use Node.js 26, npm 11, TypeScript, and pinned dependencies recorded in manifests and the generated lockfile.
- Expose one `spotultra_gateway` broker with `search`, `describe`, and `call`. Tool identity and descriptions are maintained configuration.
- Serve offline server summaries first. Connect lazily only to a selected upstream; one unavailable upstream must not prevent startup or other servers from being used.
- Re-read the selected upstream's live catalog before calls. Require a canonical tool-definition digest and validate arguments against its input schema. Do not replay calls after schema changes or failures.
- Place the 15 tested endpoint contexts in a maintained catalog. Resolve item templates from explicit UUID context; do not ship owner-specific tenants, accounts, applications, or item identifiers.
- Use a user-owned public-client application as the recommended authentication mode and the Microsoft CLI client identity as an explicitly selected alternative. Both use fresh MSAL browser sign-in and OS-protected persistence, never an `az login` cache.
- Keep normal tool acquisition silent. Save exact selected-account metadata separately from protected tokens. Fail closed when protected storage is unavailable.
- Load a user profile outside the installed package. Apply authentication values in the order command line, environment, profile, then maintained mode default. Reject duplicate upstream IDs instead of silently overriding shipped definitions; disable known IDs explicitly.
- Admit user-added Microsoft records only within the maintained HTTPS origin, route, and token-resource policy. Records cannot load executable modules or declare themselves trusted authored servers.
- Keep operational limits, endpoints, token resources, storage naming, and public tool metadata in maintained JSON. Keep compilation and import rules in tooling configuration.
- Bundle internal workspace code into the application CLI while declaring external SDK/runtime dependencies. Keep publication disabled in this pass.

## Verification boundary

Compilation and static source/import checks establish only buildability and declared hygiene rules. The reference proof established endpoint behavior in its own configuration; this implementation has not performed live sign-in, called Microsoft tools, or established Windows behavior.

Known constraints are maintained in [limitations](../limitations.md). Remaining decisions are maintained in [open-decisions](open-decisions.md).
