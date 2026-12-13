Carries out an `operation_plan` goal: one or more operations, repeated over a set of records where the plan says so. The server reads the lists it needs, matches names, passes values between steps and stops for approval before any write.

Use it once `operation_plan` reports no questions. For one request whose input values you have, use `operation_call`.

## Steps

1. Start: the plan's `goal` and `answers`, and a new `start_token`. The reply has `run_id` and `status`.
2. Continue: `run_id` and exactly one action, chosen by `status`, until the status is final.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}},"start_token":"r7k2"}
```

## Parameters

Start: `goal`, `answers`, `start_token`, and optionally `select`, `max_items`, `max_bytes`. After the start: `run_id` with one action.

| Parameter | Use it when | Example |
|---|---|---|
| `goal` | Starting: the plan's goal. | `{"operations":["fabric/567"]}` |
| `answers` | Starting: the plan's answers. Later, with `run_id`, when `status` is `needs_answer`. | `{"g1/path_parameters:workspaceId":{"token":"<token>"}}` |
| `start_token` | Starting: a new random string for each run. The same token returns the same run. | `"r7k2"` |
| `select` | Starting: only some fields of the goal's records. | `["displayName","id"]` |
| `max_items` | Starting: goal records in the reply, 1 or more (default: 50 for a list goal, otherwise no limit). | `100` |
| `max_bytes` | Starting: reply size for a single goal response, 256 or more (default: no limit). | `16384` |
| `run_id` | Every call after the start. | `"<run_id>"` |
| `wait` | `status` is `running`. | `true` |
| `confirm` | `status` is `needs_confirmation` and the person approved the writes. | `"<confirmation.digest>"` |
| `discard` | `status` is `needs_confirmation` and the person rejected the writes. | `true` |
| `continue` | `status` is `paused`, after fixing what `stop.detail` names. | `true` |
| `read` | Any status: page the run's records, candidates or pending writes. | `{"step":"g1","offset":0,"limit":200}` |
| `status` | Looking at the run without waiting. | `true` |
| `cancel` | Stopping the run: the only way to stop it. | `true` |

## Reply → next call

| `status` | Do |
|---|---|
| `running` | `{"run_id":"<run_id>","wait":true}` |
| `needs_answer` | `stop.reason` says why (e.g. `no_match`). Answer the ref with a candidate's `token`; all candidates: `read {"choices":true}`. For `default_unavailable`, no default could be filled: answer the ref with `value` as the person states it; where `answer_forms.default.elements` lists elements that keep their default, give `null` at those. |
| `needs_confirmation` | Show the person `confirmation.writes`, and tell them which values in `confirmation.defaulted` were filled by default, then `confirm` with `confirmation.digest`, or `discard`. Use `confirmation.skip_failures.digest` only if the person said to carry on past records that fail. |
| `paused` | Fix what `stop.detail` names, then `continue`. |
| `completed`, `stopped`, `failed` | Final. `read` still works. To run again, start with a new `start_token`. |

Results: when `result` has `records`, those are the goal's records. Otherwise `result` has counts and `items` shows each parent's reads: `read {"step":"g1"}` returns every record with its parent.
