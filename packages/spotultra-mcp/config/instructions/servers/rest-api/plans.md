Some requests cannot be met by one REST call with values you already hold. The operation may need an ID for something the user named, every record that meets a condition, or several operations in turn. Do not chain single calls and copy IDs between them yourself. Plan the request: the server works backward from the operation that achieves the outcome, looks up what the user named, and carries values from step to step.

Make a single call when you already hold every input the operation needs. Plan instead when any input must be looked up first, when the outcome takes more than one operation, or when it applies to a set of records.

## Before planning

Establish what the user needs. Work out the values from what they said; ask the user only for what you cannot work out.

## Planning

1. Find the operation that achieves the outcome. When each record needs more than one operation, name them in the order they run for that record, and agree that sequence with the user when it changes what happens to their data. An operation that runs once before the others and returns what they need (create a folder, then move every report into it) is named first; see `servers/rest-api/plans/stages`.
2. Plan the goal. When the user's words already state a name, a value or the conditions of a set, answer it on this first `operation_plan`: refs are `g<N>/<member address>` (the goal's own list is `g<N>/list`), and a wrong ref or member is refused with the valid ones (`details.valid_refs` for a ref), and nothing is read. Every input comes back showing where its value comes from, under `inputs`, grouped like `optional`: each group has `goals` and `inputs`, each input its `member`, and its ref is `<goal>/<member>`. A group whose `goals` is `"all"` holds for every goal of the plan: `g1` to `g<N>`, in the order of `goal.operations`. In a group's bindings, a `step`, `ref` or `set` of the goal's own, also on each of `elements`, is written without the goal (`path_parameters:workspaceId` for `g7/path_parameters:workspaceId`); a ref to another goal, and every ref inside `where`, keeps its goal. What is still missing comes back as questions, each saying why it is needed and what form the answer takes. `optional` lists inputs the operation accepts but does not require, which nothing asks about, once for each group of goals that share them: answer `<goal>/<member>` when the user's words cover one. `proposed` lists inputs the plan filled itself from an earlier goal operation: check each against the user's words; an answer on its ref replaces the proposal (one with `content`: `servers/rest-api/plans/copy-content`).
3. Answer each question with its value. Name a record as member-value pairs on the members the question offers.
4. Plan again with the answers until no question remains. Before running, tell the user what `conditions_read_as` says: how each stated condition will be read, including the records a fragment, `none_of` or a missing value selects. An input marked blocked cannot be supplied through this server; tell the user why.

A value is checked when the plan is made against what its input can take (a GUID, a format, a length, an allowed value). One that cannot be sent is refused there with `answer_form_invalid`, naming what is wrong, before anything is read. A name given where an ID is needed is refused this way: name the record with `match` instead, or follow what the refusal says.

## Answer forms

Each answer, keyed by ref, has exactly one form its question's `answer_forms` lists.

| Form | Use it for | Shape |
| --- | --- | --- |
| `match` | One record the user named | `"match":{"displayName":"ABC"}` |
| `id` | One record the user gave by ID | `"id":"<the id>"` |
| `token` | A record or handle a run returned | `"token":"<token>"` |
| `set` | Every record, or every record that meets conditions | `"set":"all"` or `"set":{"where":{"type":"Report"}}` |
| `each` | Several named records for an input that takes a list | `"each":[{"match":{...}},{"id":"..."}]` |
| `same_as` | The same record as another input of the plan | `"same_as":"g1/path_parameters:workspaceId"` |
| `value` | A free value or one of a fixed list | `"value":"ABC"` |
| `file` | A text too long to pass, taken from a file the user named | `"file":"notebooks/big.ipynb"` |
| `branch` | Which alternative of a choice | `"branch":"<name or value>"` |
| `from_record` | A value taken from each record of the set | `"from_record":{"set":"<the set's ref>","member":"displayName"}` |

Detail for every form, and for `optional` and `proposed`, is in `servers/rest-api/plans/answers`.

## Texts the plan carries

Before you answer, read the texts the plan carries under `lists`, `condition_forms` and a question's `clarify`; state a condition only in a form its entry lists. When a value fits none or several of the allowed values, the plan asks: put that question to the user.

- `none_of` also selects a record without the field: tell the person when that matters.
- `contains` "Test" also selects "Contest" and "Latest": say so to the person when it matters.
- A `child_list` condition never means the latest record, every record or no record.
- Never compose, guess or search for a principal's ID yourself.

## Running

Start `operation_run` with the same `goal` and `answers` plus the returned `plan_sha256`, and a new random `start_token`. If a start ends with no reply, make the same call again with the same `start_token`: you get the run it started, never a second one. When a name matches no record or several, ask which record the user means. Give their corrected name, ID or chosen token. Use `read: {choices: true}` to show all choices when requested.

A plan whose `set` says `repeats_goal` or `read_for_each_record_of` is run by the server outside your call. The start waits: it returns as soon as the status is no longer `running`, or with `running` after a capped wait: 50 seconds for most clients, and longer for clients that move long tool calls into the background, such as Claude Code. `answers`, `confirm` or `continue` on such a run reply at once with status `running`. While it is `running`, call `operation_run` with `run_id` and `wait: true` at once, and again until it is not `running`, then act on that reply as on any other. When a run that only reads completes, the reply from the start or `wait` carries `goal_results`, the first page of each goal step's results; page on with `read {step, offset}` only when `total` is larger than what was returned. `cancel: true` with the `run_id` ends the run; cancelling or losing your own call does not.

Before anything is written, the run stops with a confirmation. Show it to the user. The confirmation is the user's yes to what it shows, never yours: pass its digest only after the user has seen it and agreed. A list cut at 50 says so; page through the rest with `read` before the user agrees to a set they cannot see in full. Writes are sent once and never resent.

When confirmation includes `failure_question`, present both choices in everyday English as part of the write approval. If the user already specified what to do, repeat their choice when asking for approval. If their answer leaves the choice unclear, ask which they want before sending any write. Use the `skip_failures` digest only for an explicit choice to continue past known failures. Use the ordinary digest for stop. An uncertain write still stops the run. When a run confirms twice, the second yes is as much the user's as the first. When the user does not agree, call the run with `discard`.

Load `servers/rest-api/plans/run` before starting a run.

## How steps and selections fit together

- `steps` is grouped like `inputs`, and the plan's `steps_grouped` says how to read it: goals run in the order of `goal.operations`, each after the one before; a goal's steps are listed in its group in the planner's order, and `after` gives what each waits for; the step named `goal` is the goal itself, the goal's own steps are named without the goal, a name of another goal keeps it, and a goal step's `after` leaves out the goal before it. A plan in which no two goals share steps lists them one by one. A plan whose steps cannot be grouped exactly lists each step by its full name and has no `steps_grouped`. Run replies always name each step in full.
- Each step names its `operation`. That operation's `name`, `effect` and, for a step that looks a record up in a list, its `list`, `scope` and `paging` are stated once under the plan's `operations`; a step repeats one only where steps of the same operation differ.
- Different goal operations can each select their own list of records. Each operation runs against the records selected for it. For related lists, the planner follows the parent records named by the operation contract. See `servers/rest-api/plans/sets/nested`.
- Independent goals run once in their stated position. A goal bound to selected records repeats for those records or their batches. When two selections need a pairing, ask the relationship question and return the person’s answer to the same plan. See `servers/rest-api/plans/sets/nested`.
- A later lookup or selection can use the result of an earlier goal. When a write creates the resource to enumerate, show the first approval, then use the same run for discovery and approval of the actual dependent requests. See `servers/rest-api/plans/stages`.
- Content is carried between operations only whole and unchanged, and only between pairs the corpus declares (see `servers/rest-api/plans/copy-content`). Changing part of it on the way is not possible.
- A goal can name one or more operations. SpotUltra adds the lookup steps they require. Unfinished saved runs can be recovered by run ID after a restart. Restored pending writes receive a fresh review; an active review has no approval deadline.

## Loading the detail

The topics listed below hold the detail: load only those a plan or run response shows you need, together in one call with `topics`. Two of them have topics of their own beneath them: `servers/rest-api/plans/sets/values` (`any_of`, `none_of`, `starts_with`, `ends_with`, `contains`), `servers/rest-api/plans/sets/dates-and-missing` (`before`, `after`, `below`, `above`, `absent`), `servers/rest-api/plans/sets/child-lists` (`child_list`, `none`), `servers/rest-api/plans/sets/nested` (a set inside a set) and `servers/rest-api/plans/run/outcomes` (`skip_failures`, `failure_question`, a set write, or a run that did not complete).

## Finished run history

SpotUltra keeps completed, failed, and terminally stopped API-operation runs for 30 days by default. The period starts when the run finishes. Cleanup removes its local run folder, including the progress history and saved reads. Unfinished runs remain available for recovery.

To choose another period, create or edit `spotultra-data/user/servers/api-operations/run-retention.json`. For example, `{"days": 90}` keeps finished runs for 90 days. Fractional days are supported. Use `{"days": 0}` to make a run eligible for cleanup as soon as it finishes, or `{"days": "forever"}` to keep finished runs indefinitely. Stop all SpotUltra MCP instances using this data folder before changing the file, then start them again. The new policy applies to existing and future run folders. Deleting the settings file restores the 30-day default.
