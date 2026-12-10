Check a Fabric long-running operation without a resume_token, e.g. after the token expired.

```json
{"id":"fabric/344","lro_operation_id":"<uuid>"}
{"id":"fabric/344","lro_operation_id":"<uuid>","wait_for_completion":false}
```

- The value is the GUID in an earlier reply's `response.headers["x-ms-operation-id"]`.
- id is the operation that started the work. Send no input.
- select, max_items, max_bytes and wait_for_completion apply.
