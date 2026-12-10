Starts a run. Send the same goal to `operation_plan` first and answer its `questions[]` until it reports none; then start with that goal, the answers and a `start_token`. A goal with an unanswered question is refused with `plan_not_runnable`.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"id":"<workspace id>"}},"start_token":"a7f3"}
```
Several operations run in the listed order for each record: `{"operations":["<lookup op>","<write op>"]}`. Not sent with `run_id`.
