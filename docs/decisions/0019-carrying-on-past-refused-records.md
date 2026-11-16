# Carrying on past refused records in a set

Status: implemented at the owner's direction, offline tests only; not yet exercised against the tenant. Amends the fourth bullet of decision 6 in [0008](0008-planned-operation-chains.md).

Date: 2026-11-15.

## Problem

A run over a set sends one record at a time and stopped at the first record that did not complete. "Delete every connection of this kind, and tell me which could not be deleted" therefore ended at the first connection the service refused, and the records after it were never attempted. Planning again read the same list and stopped at the same record. Stopping is the right default, because a failure is often shared by every record (a missing permission, no sign-in). It was the only behaviour, even when the person asked for the rest to be done and the failures reported.

## Decision

1. **The choice is the person's, made at the confirmation.** When a confirmation covers more than one record, it carries two digests. Its own `digest` keeps the default: the run stops at the first record that does not complete. `skip_failures.digest` binds the same writes plus the choice to carry on. The confirmation says in words what each means (`on_failure`, `skip_failures.says`). The client passes the second digest only when the person said, in their own words, to carry on past records that fail. A run confirmed with the first digest behaves exactly as before, and its digest is computed as before.
2. **Only a definite refusal of one record is passed over.** The outcomes passed over are `failed` (the request was sent and the service answered with an error that is neither uncertain nor throttling, or a long-running operation ended failed) and `refused` (the request was not sent, so nothing changed). Every other outcome that stopped the run still stops it: `uncertain` (the record may or may not have changed, and it is never resent), `throttled`, and `in_progress` with nothing to follow. Since 2026-11-16 an untracked `accepted` no longer stops a run, with or without this choice: it ends that step and the run goes on ([0008](0008-planned-operation-chains.md), "Writes the service only accepts").
3. **A refused step ends that record, not the run.** The record's later steps are not sent: their confirmed writes are released at once and marked `not_sent` with the reason. The run goes on with the next record. No step depends on another record's result, so this holds for records that take several operations in order.
4. **Nothing is sent twice.** A confirmed write is removed when it is sent. A record that was passed over is never composed, confirmed or sent again, also after a pause and `continue` or a later confirmation for dependent writes in the same run.
5. **A limit on refusals in a row.** When `skip_failures.max_consecutive` records in a row do not complete (3), the run stops with reason `failure_limit`: the remaining confirmed writes are released and the records after it are `not_sent`. The limit is configuration and the person cannot change it. Records withheld from a write are not counted and do not break the row. When a set fills a list input and is sent as several requests, a request is one record for this purpose.
6. **The result names every record.** A run over a set shows `counts` (records and each step, by outcome) and `not_completed`: every record that is not done, with its state, its outcome per step, its notes, and for each failed step the HTTP status and Microsoft's error code and message. The reason is read from the step's error or, for a long-running operation that ended failed, from its `operation_error`. The list is capped at `max_names`, with `not_completed_count` giving the total and `read` with `not_completed` paging through all of it. The full error text stays in `read` with `items`.
7. **The final status.** A run that reached the end with records passed over ends `failed` with reason `records_failed`, saying how many of how many records did not complete. A stopped or failed run cannot be continued, as before; the report is what a new plan starts from.
8. **A later confirmation in the same run** (writes that depend on an earlier write's result) offers one digest, which carries the choice already made. Answering a question again before anything is sent clears the choice.

## Texts and settings

`config/runs/limits.json` holds `skip_failures`: the outcomes passed over, `max_consecutive`, the digest marker, and the members shown as a failure's reason. `config/runs/texts.json` holds `on_failure_stop`, `on_failure_skip`, `skip_failures_choice`, `record_skipped`, `records_failed`, `failure_limit` and `separate_requests_skip`.

## Alternatives considered

- **The choice as a plan answer.** It would also serve read-only set runs and enter the plan digest, but it needs a reserved ref and changes in the planner and the answer schema. The confirmation is where the person sees the targets, and the digest binds the choice there.
- **Carrying on past an uncertain outcome.** Not done. An uncertain write usually means a timeout or a server error, which tends to repeat, and the record's state is unknown. It still stops the run with the facts kept.
- **A new run status.** Not added. `failed` with its own reason needs nothing new from clients.
- **Stopping only when refusals share a code.** A plain count of refusals in a row covers a shared cause without comparing reasons.

## Not changed

- A run without the choice.
- Read-only set runs have no confirmation and so no choice.
- A record that stops the run before anything is sent for it (a value that cannot be composed, a copied value outside the allowed values, a write remembered as uncertain) still stops the whole run.
- A stop raised while composing does not release writes already confirmed in that run.
