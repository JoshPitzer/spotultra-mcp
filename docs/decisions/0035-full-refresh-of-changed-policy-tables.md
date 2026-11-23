# A table with a refresh policy whose columns or query changed is refreshed in full

Status: implemented; proven in the development tenant on 2026-11-23.

Date: 2026-11-23.

## Problem

The `spotultra` CLI writes a table's incremental refresh policy (`refreshPolicy`) beside the table's one import partition. The service makes the policy's range partitions at the first refresh, and every later plain refresh loads only the incremental periods.

In the development tenant on 2026-11-23, a model with a policy table was deployed and refreshed. A column was then added to that table and the model shipped again, which is a Fabric definition update (`fabric/587`) followed by `refresh_model`'s plain refresh.
- The update kept every range partition and marked each one Incomplete.
- The plain refresh reloaded only the incremental periods.
- The new column stayed blank in every row of the historical partitions.
- The refresh still reported `Completed`, and the CLI's `verify` found no error.

A change that shortened the rolling window, or changed the incremental granularity, was handled by the next plain refresh as the policy says. Only a change to the table's columns or query left data behind. The owner decided that the capability is needed: "we clearly need to remediate. we need the capability".

## Decision

1. **The CLI names the tables.**
   - When `ship` refreshes a model, a table with a policy whose columns or query (the `sourceExpression`) changed since the model's last successful refresh is named in the step's request file, as `full_tables` (`request_keys.full_tables` in `config/operations/operations.json`).
   - A table whose policy alone changed is not named.
   - The request file is optional: without one, `refresh_model` does what it did before.
2. **`refresh_model` sends its plain refresh as before, and waits for it.**
   - When that refresh ends with any status but `Completed`, the step ends with that status and nothing more is sent.
   - When it completes and tables are named, the step sends a second refresh: Microsoft's enhanced refresh with `type: Full`, `applyRefreshPolicy: false` and the named tables as `objects` (`refresh_body.full`).
   - Learn (`power-bi/connect-data/asynchronous-refresh`): "If the policy isn't applied, the full process leaves partition definitions unchanged, and fully refreshes all partitions in the table."
3. **It waits for that refresh as for the first.**
   - The run is found in the refresh history by its `x-ms-request-id`, or else as the next refresh after the first.
   - Its status is filed under `refresh/runs/` beside the first.
   - The step ends with `values.status` = its status and `values.full_tables` = the tables.
4. **Interrupted work.**
   - The handle records `full_after` (the first refresh's id) before the second refresh is sent, and `full_request_id` after.
   - If the handle shows the second refresh may have been sent, the step is settled from the history by that id, as the first is, and nothing is resent.
   - If the first refresh completed and the second was never sent, the server sends it then: it was never sent before.
5. **Capacity.** Microsoft supports the enhanced refresh on Premium, Premium per user and Embedded (Fabric) capacity, not on shared (Pro) capacity. On shared capacity the service refuses it, and the step ends with that refusal, so the CLI stops instead of reporting a refresh that left data behind.

## Consequences

- The policy table is reloaded in full after a change to its columns or query: every period is read from the source again. That is what Learn documents for republishing a model with a policy.
- The `cli` server gains `readOptionalRequest` beside `readRequest` in `src/work/answers.ts`.
- `power-bi/184` and `power-bi/111` gain the slots `type`, `apply_policy` and `objects`.
- **Proven in the development tenant on 2026-11-23**, through fresh MCP processes on a build that contains this change, with spotultra `004f3b2`:
  - after a column was added to the policy table, `ship`'s refresh request named the table and `refresh_model` sent a `ViaApi` refresh, then a `ViaEnhancedApi` one;
  - every historical partition was reloaded, and the new column was filled in every source row of the window that had a value (17,550);
  - a later measure-only ship named no table and refreshed only the incremental periods.
- Not proven in the tenant: a change that removes or retypes a column of a policy table.
