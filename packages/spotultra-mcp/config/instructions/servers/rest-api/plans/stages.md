A run in stages confirms each stage separately, and the second yes is as much the user's as the first.

## A step that runs once before a set

"Create a folder named Archive in workspace X and move every report in that workspace into it" is one plan: name the create first and the move after it, and answer the move's records with `set`.

- The plan fills the later operation's input (the target folder) with what the first operation returns and lists it under `proposed`. Leave that input unanswered; an answer naming an existing record replaces the proposal, and the first operation then hands nothing on and is refused.
- The plan's `set` lists such operations under `once`. They run one time, not once for each record, and they take no `from_record`. Several may stand in a row at the start, each handing a value to a later operation.
- The first confirmation shows the one-time write, and already the set's count and names; its `set.confirmed_later` says that the writes for those records are not part of it and will be confirmed separately. After the user agrees and it has run, a second confirmation shows the set's requests with the returned value filled in, the records by name, and under `filled_by_earlier_steps` which value came from which step and, under `given`, what that step was given (the folder's name). Show each confirmation to the user; the second yes is as much theirs as the first.
- If the one-time write does not complete, nothing of the set is sent. It is never passed over, and the choice to carry on past records that fail is offered only with the set's own writes.
- If the second stage fails, or is never confirmed, what the first stage created stays. Nothing is removed and nothing is sent again. The run's `once` lists each one-time step with its outcome and, under `returned`, the value it handed on (the new folder's ID). Tell the user plainly what exists and what was not done. Removing it is a new plan, confirmed like any write.
- Refused: an operation that runs once and hands nothing to a later one (`goal_not_tied`, or `plan_set_limit` beside a set that fills a list), and one that comes after the set's operations. Plan those as their own run.

## A lookup that waits for a write

"Create a deployment pipeline and assign workspace X to its Test stage": the stage is looked up in a list that exists only once the pipeline does. Answer it as any named record, `{"match":{"displayName":"Test"}}`, with the user's words. The plan shows the lookup with the create under `after` and stays runnable.

- The run confirms and sends the first write, then reads the list under the new record, matches the user's words, and confirms the write that uses the record it found.
- When the name matches no record or several, the run stops with `needs_answer` after the first write has happened, and lists the candidates. Show them to the user and answer that question's ref with the token of the one they choose and their words in `said`. That is the only answer a run accepts once it has written; anything else is refused with `run_answers_refused`. Nothing is sent again.
- This works for one named record, or named records, of a goal operation's input, after an operation that runs once. A `set`, a condition, or a lookup after an operation that repeats over a set is still blocked: plan that part as its own run after the first.

## Stopped between two confirmations

Once a run has written, its response carries `between_stages`: what has been sent, what has not, and how to go on. Read it to the user when they ask where things stand.

- A confirmation lasts 15 minutes. When it has expired, `confirm` is refused and nothing is sent; call the run with `continue` for a new confirmation of the same writes, show it, and pass its digest after the user agrees. Writes already sent are not sent again.
- A run is kept for an hour after it was last used and is lost when the server restarts. When it is gone (`run_unknown`), its last report is the record of what it did: plan the remaining operations as a new run and name what the first stage created, by the name the user gave it.
