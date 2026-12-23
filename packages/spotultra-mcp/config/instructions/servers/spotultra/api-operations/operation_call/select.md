Fields to return, up to 64. Omit to return every field.

```json
{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>"},"select":["id","displayName"]}
{"id":"fabric/572","input":{"path:workspaceId":"<workspace id>","path:reportId":"<report id>"},"select":["response:definition.parts"]}
```

- A bare name matches that field in the response and in each list record.
- A full path from `operation_form` `response_variants` `selectable_paths` is exact.
- Applies to the record `match` returns, and carries over to `resume_token` and `lro_operation_id` calls.
- The saved response keeps every field; `operation_result` can select differently later.
- Error `path_not_selectable`: nothing was sent; choose from the reply's `returns`, where a name inside another is joined to it with a dot.
