At the start only: goal records in the reply, 1 or more. Default 50 for a list goal; otherwise no limit.

```json
{"goal":{"operations":["GET /v1/workspaces/{}/reports"]},"answers":{"g1/path_parameters:workspaceId":{"set":"all"}},"max_items":100,"start_token":"m8c3"}
```

- The run keeps every record either way. Over a set it counts records across all parents.
- `result.records_listed` below `result.total`: get the rest by calling `operation_run` with `{"run_id":"<run_id>","read":{"step":"g1","offset":<records_listed>}}`; `result.rest` gives the call.
