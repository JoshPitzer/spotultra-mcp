# The CLI server is off the client's gateway

Status: implemented at the owner's direction through the Project manager, offline tests only.

Date: 2026-11-24.

Amends [0026](0026-cli-server.md) §3 and [0036](0036-cli-direct-endpoint.md).

## Problem

Under 0036 the Spotultra CLI calls the CLI server's tools itself, on the server's direct endpoint. The gateway still offered the same tools to clients as `spotultra/cli`, with a server summary and an instruction topic that told clients not to call them. The CLI server also gains `create_workspace`, which changes the tenant with no subject.

## Decision

1. **Hosted only for its direct endpoint.**
   - An `authored_servers` entry in `runtime.json` is either offered, with its name, description, keywords and requirements, or hidden: `{ "id": ..., "gateway": false }`.
   - The CLI server's entry is hidden. Composition still hosts it and opens its direct endpoint, because `direct_host.servers` names it, but it gives the gateway no definition for it.
   - Clients never see it: it is absent from server search, and describe and call refuse it as an unknown server. The `servers/cli` instruction topic is removed.
2. **`create_workspace` is gated by the CLI.**
   - `create_workspace` changes the tenant with no subject.
   - The CLI's authorization gate must therefore cover it by workspace name before the CLI calls it.
3. **Nothing calls it yet.** Nothing calls `create_workspace` until CLI build 05's N3 lands. Until then, nothing in the MCP calls it either.

## Consequences

- The CLI server's private loopback host still starts on first use, but the gateway cannot reach it.
- `find_workspaces` and `create_workspace` take a display name, the only CLI server tools that do.
