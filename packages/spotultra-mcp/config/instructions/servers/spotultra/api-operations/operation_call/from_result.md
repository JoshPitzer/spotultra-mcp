Fill a body slot with a value from an earlier saved response, so you need not copy it into input.

```json
{"body:definition":{"result":"<64-hex result>","path":"response:definition"}}
{"body:folderId":{"result":"<result>","path":"response:folderId"}}
{"body:definition.parts":{"result":"<result>","path":"response:definition.parts"}}
```

- result: the `result` field of the earlier reply.
- path: `response:` + a field path with no [] or index: a single field, an object, or a whole list.
- A value inside one list record cannot be picked: read it (operation_result or the reply) and give it in input.
- Keys are body slot keys from operation_form; body slots only.
