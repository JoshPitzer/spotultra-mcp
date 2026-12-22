The operation to send: its method and path with `{}` for each ID or name, or `<provider>/<number>` from `operation_search`.

```json
{"id":"GET /v1/workspaces/{}/reports","input":{"path:workspaceId":"<workspace id>"}}
{"id":"power-bi/198","input":{"path:groupId":"<workspace id>"}}
```

- Required on every call except a `resume_token` call.
- With `lro_operation_id`: the operation that started the long-running work.
- Errors: `operation_not_found`: no such operation; search for it. `operation_ambiguous`: send the `id` of the one in `operations` that fits. `operation_not_current`: use the replacement `operations` names. `operation_retired`: use the id in `replaced_by`.
