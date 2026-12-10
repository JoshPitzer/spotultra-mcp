Follows a Fabric long-running operation: the `operation_id` of a reply with `outcome: in_progress`.

```json
{"id":"fabric/572","lro_operation_id":"<operation_id>"}
{"id":"fabric/572","lro_operation_id":"<operation_id>","select":["path"],"wait_for_completion":false}
```

- `id`: the operation that started the work. Send no `input`.
- `select`, `max_items`, `max_bytes` and `wait_for_completion` apply.
- Repeat while the reply is `in_progress`; `completed` returns the result.
