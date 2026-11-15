# IDs outside their list

Status: implemented at the owner's direction and verified live: in case 2 test 5 on build `79bff24d…` the gateway `4d92d499-…` was accepted outside its list (`power-bi/122` 404, `power-bi/123` 200) and reported in `outside_list` and `accepted_outside_list`. The offline suite passed on build `dist/cli.mjs` sha256 `b5615bae…` on 2026-11-15 (342 tests, 337 pass, 5 skipped, 0 fail). Amends [0008](0008-planned-operation-chains.md): a run may use an identity the person gave by ID that the identity's list does not return. Builds on [0011](0011-in-kind-lists.md), which it leaves unchanged.

Date: 2026-11-15.

## Problem

A plan could not reach a parent record that exists but that Microsoft's list of such records does not return.

The case: `power-bi/123` (a gateway's data sources) returns 22 data sources for gateway `4d92d499-…`, which holds the tenant's cloud connections. `power-bi/121` (list gateways) does not return that gateway, and `power-bi/122` (get one gateway) answers 404 for it. `power-bi/123`'s gateway input takes its value from `power-bi/121`. A person could give the gateway only by its ID; the planner accepted the ID, but the run looked it up in `power-bi/121` and stopped with `no_match` before reading anything else. No plan could act on a cloud connection through the Power BI data-source operations.

## Decision

1. **Scope.** The rule applies only to an identity the person gave as `id`, which the planner already requires to appear in their words. It never applies to a name, a token, a set or a value the run carried from another step.
2. **The list first.** The run reads the identity's list as before, after any in-kind merge. An ID the list returns is used as before.
3. **Proof by reading.** When the list does not return the ID, the run reads it, with reads only, in this order, and uses the ID only when one succeeds:
   - the list's *record read*: a read on `<collection>/{id}` whose ID input comes from the same list. It counts only when it succeeds and returns the same ID;
   - a *child list read*: a read of a list directly under that ID (`<collection>/{id}/<segment>`). If the plan reads such a list itself, that read is the probe and is not repeated; otherwise the planner adds the first one.
   Only a successful response counts. A 404 or 403 from one read is recorded and does not, on its own, show that the ID does not exist, because `power-bi/122` answers 404 for a gateway that exists.
4. **Readers are found in the MCP.** The corpus does not declare a record read. `src/planning/readers.ts` finds both kinds from data the corpus already has: an operation is a reader of a list when one of its path inputs takes its value from that list, its path is the list's collection followed by that input (a record read, method `GET`) or by literal segments only (a child list, with a declared list), its other path inputs are the list's own, and it needs no other input except runtime ones. The settings are in `config/planning/readers.json`.
5. **Never silent.**
   - The plan: a step whose input was given by ID carries `if_unlisted` with the reads, in order, and a sentence saying what happens. Those operations are part of the plan's digest.
   - The run: the selection carries `outside_list` (the ID, the list, whether it was read to its end, the name if a record read gave one, `proven_by` and `tried`), and the run's notes say it in one sentence.
   - The confirmation lists every such record under `accepted_outside_list`, and its digest covers them.
   - A record accepted this way without a name is shown as its ID with "not in the list; name not available".
6. **Writes.** A record accepted by a child list read may be the *parent* of a write: an identity that appears in the write's path with another identity after it (in `/gateways/{gatewayId}/datasources/{datasourceId}/users`, the gateway). Any other identity of a write is its *target*, and a target is accepted outside its list only when its record read succeeded with the same ID; otherwise the run stops with `outside_list_target` before anything is composed.
7. **When nothing proves it.** The run stops with `id_not_confirmed`, as a question that offers the list's records, naming each read and what it answered. Nothing is sent. Where the list has no reader at all, the run stops with `no_match` as before, and says that no read by ID exists for the list.
8. **Names.** A name that matches nothing stops with `no_match` as before, and, where the list has a reader, says that a record not in the list can be given only by its ID. A name is never looked up outside the list.

## What stays as it was

- A record token is accepted only for the list it was issued for. An ID accepted outside its list is never given a token.
- An ID must appear in the person's words.
- Records found only through an in-kind list are still withheld from writes the join does not declare.
- A plan in which no identity is given by ID loads no extra operations, so its digest is computed from the same inputs as before. A plan with an identity given by ID now also covers the reader operations, so its digest differs from the one an earlier build computed.

## Scope

Across the corpus, 189 lists supply identities. 121 have a record read and 38 a child list read under the rule above; 64 lists, supplying 226 identity inputs, have neither, and an ID they do not return is still refused. `power-bi/121` (gateways) has the record read `power-bi/122` and the child list `power-bi/123`. `fabric/68` (Fabric gateways) has the record read `fabric/71` and the child lists `fabric/74` and `fabric/79`.

## Follow-up for the owner: a corpus declaration

The record read could be declared by the corpus instead of found by the MCP. Proposed: each entry of a value-source file's `lists` gains `record_read: { "operation": "<plane>/<number>", "input": "path_parameters:<name>" }`, set by the corpus's own path rule (as `rule:path-collection-list` is) and carrying its basis, and a reviewed ruling where the rule does not fit. The MCP would then read it instead of deriving it, and would still find child lists. This is not done: the corpus repository is unchanged.

## Alternatives

- **Accept a typed ID without proof.** Rejected: an ID with a typo would be written to.
- **Join whole parent lists across planes**, as 0011 does for children. Still deferred: here the gateway is missing on both planes.
- **Require a record read for every use.** Rejected for parents: `power-bi/122` does not know the gateway that `power-bi/123` serves.
