Starts a run: the same goal the plan used, with its answers and a new `start_token`.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}},"start_token":"r7k2"}
```

- Plan first, until it reports no questions. With the refs already known, a run can start without a plan call.
- Not sent with `run_id`.
- Error `plan_not_runnable`: nothing was run; a question or blocked input is open. Call `operation_plan` with the same goal and answers to see it.
