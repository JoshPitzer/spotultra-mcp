Runs a plan: its operations, repeated per record where the plan says, stopping for the person's approval before any write.

## Start

```json
{"goal":{"operations":["GET /v1/workspaces/{}/reports"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}},"start_token":"r7k2"}
```

- The plan's `goal` and `answers`, and a new random `start_token`: the same token returns the same run, even after it ended, so a start that errored or timed out can be repeated unchanged. Without one, a repeated start starts a second run. A new run, after a discard or stop too, takes a new token.
- Optional: `select`, `max_items`, `max_bytes` (parameters).
- With every ref known, a run may start without a plan call. `plan_not_runnable`: a question is open or an input is blocked; `reply` holds them as `operation_plan` returns them: answer and start again.

## Next call

`{"run_id":"<run_id>", <one action>}`, by `status`:

| `status` | Do |
|---|---|
| `running` | `"wait":true`: returns when the run stops running, or after about 50 s: wait again. A start, `answers`, `confirm` or `continue` may also reply `running`. |
| `needs_answer` | `"answers":{...}` for the `questions` refs. |
| `needs_confirmation` | Show the person the confirmation; `"confirm":"<digest>"` if they approve, `"discard":true` if not. |
| `paused` | Fix what `error.message` names, then `"continue":true`. `returned_nothing`: a step returned no value for the inputs named; `"continue":true` reads it again, or `"answers":{...}` gives those inputs. Sent writes are not resent. |
| `completed`, `stopped`, `failed` | Final; `error` says why a run stopped. Start a new run to retry. |

At any status: `"read":{...}` (parameter `read`), `"status":true` (no waiting), `"cancel":true` (the only way to stop a run; a lost call does not; done writes stay).

Tables are as in `operation_plan`; a rare field is keyed by the row's `token` in `candidates`, `id` in `items` and `withheld`, `step` in `once` and `follow_ups`, and `ref` elsewhere.

## needs_answer

`questions`, `forms` and `values` as in `operation_plan`; `ask` says what the run found. `candidates[ref]`: `records_read`, and rows `[token, name, id]`, the first 20; all of them: `read {"choices":true}`. They are not ranked: find the person's record by name, then answer `{"token":"<token>"}`, `match` or `id`. After a write was sent, only the open question can be answered; sent writes stay.

## needs_confirmation

- `targets` rows `[ref, name, id, records_read]`: the only record that fit each ref, among that many read to the list's end. Check each is the one the person meant, case included. `named_by`: the record has no name of its own, and `name` is the value of that field, which several records can share: go by `id` and `show`.
- `defaulted` rows `[ref, value, from]`: tell the person these were filled by default from that record.
- `set`, or `sets` with one entry per set: the records the write goes to (`count`, `sent_to`, `targets`, or `groups` by parent) and those left out with why (`excluded`, `gone`, `unreadable`, `undecided`, `unverified`): show them.
- `unchecked` rows `[ref, value, lists]`: values used unchecked, as in `operation_plan`: confirm them with the person.
- `filled_by_earlier_steps` rows `[ref, value, returned_by]`: values an earlier step returned for the write, with `text` where one replaces a text in a file; `earlier_steps` rows `[step, operation, name, given]` say what each of those steps is: show them.
- `converted` rows `[ref, read, sent]`: a value sent in another form than it was read: show both.
- `accepted_outside_list`: records the list did not hold, accepted by their ID: tell the person.
- `writes` rows `[operation, method, url, body]`: show every request. `files`: those of requests that are not among the rows. Where `requests` exceeds the rows, page `read {"confirmation":true}` to the end. `after[step]`: sent for a record only if those steps completed for it. `starts_work`: those steps start work the service finishes later, unseen by the run.
- `skip_failures`: ask the person whether to stop at the first record that fails or carry on and report failures; confirm with `skip_failures` only if they choose to carry on. Either way the run stops where it cannot tell whether a change went through.
- `batches` `[count, max]`: the set is sent as that many requests; if one does not complete, later ones are not sent and earlier ones stay done.
- `{g2.id}` in a request: the `id` step `g2` returns, filled in once `g2` has run. The one confirmation covers it. Where `g2` is a read, `filled_by_earlier_steps` shows what it reads.
- A write whose target is looked up, or whose value comes from a list read, after an earlier write stops for its own confirmation. Writes already sent stay.
- A lost `confirm`: `wait`, never `confirm` again. `confirmation_mismatch`: read the current confirmation; after a discard, start a new run.

## Results

- `result`: the goal's response; with `records`, the goal's records. A run over a set has counts in `result` and each record's outcome in `items`; `read {"step":"g1"}` returns every record with its parent.
- `result.lists[ref]`: the lists you asked for, of an operation that returns several. `other_lists` rows `[ref, total]`: the rest, null where the service returned no such list; `read {"step":"<ref>"}` gives one without a new request.
- `goal_results[step]` (a run of several operations once it ends, or a read-only run over a set): `records` and `total`, what that step returned, such as the record a create made with its new ID; `download` where it returned a file. A large text file, such as a long log, or one larger than `max_bytes`, is not in the reply, here or in `result`: `download.path` is the whole file, and `operation_result` reads its lines with the `result` handle beside `next_step`. Page with `read {"step":"<step>","offset":<next_offset>}`.
- `outcome`: a single record's outcome where it adds to `status`, with its `errors` or `failures`.
- `steps` rows `[step, operation, http_status, outcome]`: how each operation of a run of several ended. `returned` `{for, value}`: a value a step returned, and the refs it filled.
- `once` rows `[step, outcome]`: steps run once for the whole run, not per record.
- `notes`: what to know about an operation of the goal, records the run left out or could not check, and values it converted: tell the person.
- `result.without_records`: records that were read and returned nothing.
- `withheld`: records nothing was sent for, with the reason: tell the person.
- `follow_ups` rows `[step, operation]`: `read {"step":"<step>"}` gives each record's `result_read`; call `operation_call` with each.
