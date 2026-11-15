# Development conventions

## Current implementation scope

The first implementation is stdio-first: a progressive broker, the tested Microsoft endpoint catalog, lazy upstream HTTP clients, and protected local authentication. Shared Azure HTTP and authored capability servers are deferred. See [local setup](local-setup.md), [gateway usage](gateway-usage.md), and [limitations](../limitations.md).

Follow the root [repository instructions](../../AGENTS.md).

[Client agent guidance](client-agent-onboarding.md) describes `spotultra_status`, the layered `spotultra_instructions` pages and the setup they cover: data directory, Azure CLI, tenant, sign-in option, the optional Entra app, sign-in and client registration.

The [API operations guide](api-operations.md) covers the first authored server, its corpus root and data setup.

The [Microsoft upstream test inventory](microsoft-upstream-test-inventory.md) lists the remote Microsoft MCP servers to test and what has been observed.

## Adding a component

When implementation is authorized, document the package's purpose, public interface, owned configuration or data, and permitted dependencies before adding behavior. Keep architectural explanations in `docs/` and link them from the package's README.

Authored MCP server packages belong under `packages/servers/`. Their capability code must remain outside the gateway and its core. Only application composition may import concrete factories for private same-process hosting.

## Repository hygiene

- Track source, documentation, and deliberately maintained configuration and data.
- Keep generated output, local settings, runtime state, and credentials separate and untracked.
- Use repository-relative references instead of machine-specific paths.
- Keep files free of code comments; explain behavior and rationale in documentation.
- Keep changes limited to the authorized task.
- Use each package manifest for its dependencies and expose only its public package interface.
- Keep stdio stdout free of diagnostics and other non-MCP output.

## Tooling status

The repository uses npm workspaces, TypeScript project references, an internal-code CLI bundle, and explicit public library exports. `.npmrc` requests exact dependency versions. The generated lockfile is tracked; `node_modules/`, build output, local caches, and user state are not.

`npm run build` compiles and creates the executable. `npm run check:boundaries` checks declared dependency direction, internal versions, and import forms. `npm run check:source` parses authored source and rejects code comments. These are static checks, not functional or live-service verification. Follow the [central open-decisions list](../decisions/open-decisions.md) for remaining choices.

The [first independent review remediation](review-remediation.md) records the identified defects, the corrections, and the remaining verification boundary.

Package `test/` directories contain the local regressions, run through Node's built-in test runner. `npm test` compiles first and runs the suite; see [testing](testing.md). The owner authorized these local tests on 2026-11-12. Live sign-in and Microsoft calls remain separately scoped.
