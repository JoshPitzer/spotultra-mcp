The operation to send: `<provider>/<number>` from `operation_search`.

```json
{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>"}}
{"id":"power-bi/198","input":{"path:groupId":"<workspace id>"}}
```

- Required on every call except a `resume_token` call.
- With `lro_operation_id`: the operation that started the long-running work.
- Errors: `operation_not_found`: no such id; search again. `operation_retired`: use the id in `replaced_by`.
