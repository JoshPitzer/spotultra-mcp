Fills a body slot with a value from an earlier saved response, instead of copying it into `input`.

```json
{"id":"fabric/509","input":{"path:workspaceId":"<workspace id>","body:displayName":"Copy","body:definition.format":"ipynb"},"from_result":{"body:definition.parts":{"result":"<result>","path":"response:definition.parts"}}}
{"id":"fabric/304","input":{"path:workspaceId":"<workspace id>","body:displayName":"Archive"},"from_result":{"body:parentFolderId":{"result":"<result>","path":"response:id"}}}
```

- `result`: the `result` field of the earlier `operation_call` reply, in this session.
- `path`: `response:` and a field path without `[]`: one field, an object, or a whole list.
- A value inside one list record cannot be taken: read it and give it in `input`.
- Body slots only.
- Error `result_reference_invalid`: nothing was sent; the slot is not a body slot, or the path has `[]` or is not in that response.
