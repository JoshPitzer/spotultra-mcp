At start: one entry per `operation_plan` question, keyed by its `ref`, in a form its `answer_forms` lists. `{}` when the plan has no questions.

| form | example | use |
|---|---|---|
| match | `{"match":{"displayName":"Sales"}}` | one record by a whole value, compared ignoring case |
| id | `{"id":"9a1c…"}` | one record by ID |
| set, all | `{"set":"all"}` | every record of the list; the goal repeats for each |
| set, where | `{"set":{"where":{"displayName":{"starts_with":"Fin"}}}}` | records meeting conditions; grammar in the plan's `condition_forms` |
| token | `{"token":"<token>"}` | a candidate from a `needs_answer` reply or `read {"choices":true}` |

```json
{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}},"g1/path_parameters:lakehouseId":{"match":{"displayName":"Bronze"}}}
```

Names are looked up when the run reads the list: no match or several stop the run at `needs_answer` (`stop.reason` `no_match` or `several_matches`). An exact match runs without asking; to see similar names, `read {"step":"<lookup step>","records_read":true}`.

With `run_id` when `status` is `needs_answer`: answer the open ref in any of the forms above.
```json
{"run_id":"<run_id>","answers":{"g1/path_parameters:workspaceId":{"token":"<token>"}}}
```
Once the run has sent a write, only the question it stopped on can be answered.
