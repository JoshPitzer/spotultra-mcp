# operation_run

Carries out an `operation_plan` goal: one or more operations, repeated over a set of records where the plan says so. The server reads the lists it needs, matches names, passes values between steps, and stops for approval before any write. For one call to one operation with known inputs, use `operation_call`.

## Flow

1. `operation_plan {"goal":G}` → answer its `questions[]` by `ref` until it reports none.
2. Start: `operation_run {"goal":G,"answers":A,"start_token":"<random>"}` → `run_id`, `status`.
3. Act on `status` with `{"run_id":R, <one action>}` until it is final.

| status | next call |
|---|---|
| `running` | `{"run_id":R,"wait":true}` |
| `needs_answer` | `{"run_id":R,"answers":{"<ref>":{…}}}` (all candidates: `read {"choices":true}`) |
| `needs_confirmation` | show the writes to the user; approved → `{"run_id":R,"confirm":"<confirmation.digest>"}`; rejected → `{"run_id":R,"discard":true}` |
| `paused` | fix what `stop.detail` names, then `{"run_id":R,"continue":true}` |
| `completed`, `stopped`, `failed` | final. `read` still works; to retry, start a new run |

`{"run_id":R,"status":true}` looks without waiting; `{"run_id":R,"cancel":true}` stops a run.

## Reading results

- One goal call: records in `result.records`, `result.total`.
- Goal repeated over a set (e.g. per workspace): `result` has counts (`total`, `read_for`, `records_listed`); `items[]` shows part. Get every record with its parent: `{"run_id":R,"read":{"step":"g1","offset":0,"limit":200}}`, then follow `next_offset` or `offset` + returned while below `total`.
- `result.rest`, when present, names the exact `read` call for the remaining records.
- `list_complete:true` means the list was read to its end.

## Examples

Reports in one workspace, by name:
```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}},"select":["displayName","id"],"start_token":"r7k2"}
```
Same goal for every workspace whose name ends with "[Dev]":
```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"set":{"where":{"displayName":{"ends_with":"[Dev]"}}}}},"start_token":"q3m8"}
```
The name matched nothing (`needs_answer`, `stop.reason` `no_match`):
```json
{"run_id":"<run_id>","read":{"choices":true}}
{"run_id":"<run_id>","answers":{"g1/path_parameters:workspaceId":{"token":"<token from choices>"}}}
```
