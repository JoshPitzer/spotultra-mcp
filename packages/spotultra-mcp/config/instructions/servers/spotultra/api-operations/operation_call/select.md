Fields to return, up to 64. Omit to return every field.

```json
["id","displayName"]
["response:value[].id","response:value[].type"]
["response:definition.parts"]
```

- A bare name matches that field in the response and in each list record.
- A full path from operation_form `selectable_response_paths` is exact.
- Applies to the record match returns, and carries over to resume_token calls.
- The saved response always keeps every field; operation_result can select differently later.
