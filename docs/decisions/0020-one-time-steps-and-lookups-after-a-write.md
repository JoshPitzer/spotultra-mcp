# One-time steps before a set, and lookups after a write

Status: implemented at the owner's direction, offline tests only; not yet exercised against the tenant. Amends decision 5 of [0008](0008-planned-operation-chains.md) (every goal operation tied to the current record), takes "lookups that need a value produced by a write in the same plan" off its deferred list in part, and changes what a run accepts once it has written.

Date: 2026-11-15.

## Problem

Two requests could not be one plan:

- "Create a folder named Archive in workspace X and move every report in that workspace into it." The create runs once and the move takes the set. A plan with a set refused every goal operation that did not act on the set's records (`goal_not_tied`), and a set that fills a list input allowed one goal only (`plan_set_limit`).
- "Create a deployment pipeline and assign workspace X to its Test stage." The stage is looked up in the new pipeline's list of stages. A lookup that waited on an earlier goal operation was blocked at planning.

The client had to run the first step as its own plan and start a second one that named the new record. Two further gaps made any plan with a dependent write fragile: once a write had been sent the run refused every answer, so a question raised after it could not be answered, and a confirmation that expired after a write left the run with no way forward.

## Decision

1. **Goal operations may run once before the set.** In a plan with a set, the goal operations at the start of the list that are not tied to the set and that hand a value to a later goal operation run once. The plan lists them in `set.once`. A set that fills a list input may follow them. They get no `repeat` and take no `from_record`. A hand-over of content ([0017](0017-content-by-reference.md)) counts like any other.
2. **Still refused.** A goal operation that is neither tied to the set nor hands a value on, and one that comes after the set's operations. Such an operation is unrelated to the rest of the plan, and planning it as its own run loses nothing.
3. **The runner holds a one-time result apart from the records.** It is kept in `RunState.once`, not in a record's item, and every place that reads an earlier goal's result reads it from there: the order check, the hand-over, job-state tracking, the completion test and the views. The existing walk does the rest. No new pass, binding kind or run status was added.
4. **Two confirmations when the later request needs the earlier result.** This is decision 6 of 0008 unchanged: the digest binds the exact composed requests, and a request that carries a new ID cannot be composed before the write that returns it. The first confirmation holds the one-time write and already shows the set's count and names, because the set is selected before anything is written. The second holds the set's requests with the value filled in, and names under `filled_by_earlier_steps` which value came from which step. Writes that need nothing from the first write still share its confirmation, conditional on it.
5. **A failed or unconfirmed second stage leaves the first.** Nothing is removed and nothing is replayed. The run reports each one-time step under `once` with its outcome, its error, and under `returned` the value it handed on; a plan without a set shows the same under the record's `returned`. Removing what was created is a new plan, confirmed like any write.
6. **A one-time step is never passed over.** The choice of [0019](0019-carrying-on-past-refused-records.md) is offered only on a confirmation that holds a write of the set, and a one-time step that fails stops the run with nothing of the set sent.
7. **A lookup may wait for a goal operation that runs once.** A lookup step that serves an input of a goal operation, and waits only on goal operations that run once (any goal in a plan without a set, or one in `set.once`), is resolved during the run, when the goal it serves is reached and the operations it waits on have completed. A step whose inputs resolve through the set stays blocked, because the lookup is resolved once and used for every record. Sets, conditions, child lists, and lookups after an operation that repeats stay blocked.
8. **One answer after a write.** Once a run has sent a write, `answers` is accepted only for the question the run is stopped on, on an input that names one record, as a candidate token from that question with the person's words. The plan is not computed again, so completed results are kept and nothing is resent. Every other answer is refused as before.
9. **An expired confirmation is renewed.** `continue` on a run whose confirmation has expired releases the composed requests, composes the writes still waiting again and returns a new confirmation. Completed writes are skipped. A confirmation that has not expired is not renewed.
10. **The run says where it stands.** Once a write has been sent, a run waiting on a confirmation or an answer carries `between_stages`: what was sent, what was not, and how to go on. When the run itself is gone, its last report is the record, and the person plans the rest by naming what was created.

## Texts and settings

No new limit: `confirmation_ttl_ms` and `run_ttl_ms` stay as they are. `config/runs/texts.json` holds `stage_needs_confirmation`, `stage_expired` and `stage_needs_answer`. `config/runs/errors.json` rewords `answers_after_writes`, `confirm_mismatch` and `run_unknown`. `config/planning/errors.json` rewords `goal_not_tied` and `set_with_many_goals`, and `config/planning/texts.json` rewords `blocked_lookup_after_write`.

## Alternatives considered

- **One confirmation for both stages.** Not possible while the digest binds exact requests: the second request holds an ID that does not exist yet. Where the later requests are known in advance, one confirmation already covers both.
- **Offering to remove what the first stage created.** Not done. The server does not undo or replay calls; a removal is a write the person plans and confirms.
- **One-time steps after the set.** Not done. They hand nothing on, so they are as unrelated as the operation that stays refused.
- **Reusing `repeat` to mark what runs once.** A set that fills a list gives no goal a `repeat`, and setting it there would offer `from_record` on a request sent once per batch. An explicit list is smaller.
- **Storing the one-time result in the first record's item.** A set whose first record is withheld, or a filling set with every record withheld, has no such item.
- **Answering any question after a write by planning again.** Planning again discards completed results. Only a token for the open question is taken.

## Not changed

- A plan with only a set, or with only single steps, plans and runs as before.
- A run whose every record is withheld sends no one-time step either.
- A lookup of several named records (`each`) that stops with a question after a write cannot be answered in that run: the token answer names one record. The report says what was written.
- The digest of a renewed confirmation binds the same writes, so it equals the expired one.
- The run store still evicts the run created first when it is full, whether or not it is in use.
