A run in stages confirms each stage separately, and the second yes is as much the user's as the first.

## A step that runs once before a set

"Create a folder named Archive in workspace X and move every report in that workspace into it" is one plan: name the create first and the move after it, and answer the move's records with `set`.

- The plan fills the later operation's input (the target folder) with what the first operation returns and lists it under `proposed`. Leave that input unanswered; an answer naming an existing record replaces the proposal, and the first operation keeps its own place in the plan.
- The plan's `set` lists such operations under `once`. Each runs once in the stated goal order. They can precede, follow, or sit between operations on selected records. A goal that uses a selected record or a result produced for that record repeats in its corresponding scope.
- The first confirmation shows the one-time write, and already the set's count and names; its `set.confirmed_later` says that the writes for those records are not part of it and will be confirmed separately. After the user agrees and it has run, a second confirmation shows the set's requests with the returned value filled in, the records by name, and under `filled_by_earlier_steps` which value came from which step and, under `given`, what that step was given (the folder's name). Show each confirmation to the user; the second yes is as much theirs as the first.
- If the one-time write does not complete, nothing of the set is sent. It is never passed over, and the choice to carry on past records that fail is offered only with the set's own writes.
- If the second stage fails, or is never confirmed, what the first stage created stays. Nothing is removed and nothing is sent again. The run's `once` lists each one-time step with its outcome and, under `returned`, the value it handed on (the new folder's ID). Tell the user plainly what exists and what was not done. Removing it is a new plan, confirmed like any write.

## A lookup that waits for a write

"Create a deployment pipeline and assign workspace X to its Test stage": the stage is looked up in a list that exists only once the pipeline does. Answer it as any named record, `{"match":{"displayName":"Test"}}`, with the user's words. The plan shows the lookup with the create under `after` and stays runnable.

- The run confirms and sends the first write, then reads the list under the new record, matches the user's words, and confirms the write that uses the record it found.
- When the name matches no record or several, the run stops with `needs_answer` after the first write has happened, and lists the candidates. Ask which record the user means. Answer the open question with their words and their chosen name, ID or candidate token. The server checks the full list. Use `read: {choices: true}` when the user wants all the choices. Nothing is sent again.
- A named lookup or selected list can use the result of an earlier goal. A selection with `after` lists the steps that must finish before SpotUltra can read its targets. The first approval covers the known requests. Once the service returns the new resource, SpotUltra reads its records and prepares the dependent requests for a separate approval.

## Stopped between two confirmations

Once a run has written, its response carries `between_stages`: what has been sent, what has not, and how to go on. Read it to the user when they ask where things stand.

- A pending review has no approval deadline. After the user agrees, send its digest once. SpotUltra rechecks an older review in that call. If the targets, requests or supporting evidence changed, show the updated review and obtain approval for it. Restoring a run after a restart or cache eviction produces a fresh review. Writes already sent are not sent again.
- After a server restart, use the same run ID to recover an unfinished saved run. SpotUltra checks its progress and presents a fresh confirmation for pending writes.
