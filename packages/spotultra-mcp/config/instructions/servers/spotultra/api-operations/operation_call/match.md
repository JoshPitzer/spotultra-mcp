Returns the one record of a list whose field equals a value, scanning every page. Use it to get one record by name or another exact value.

```json
{"id":"fabric/106","match":{"path":"response:value[].displayName","equals":"Sales"},"select":["id"]}
{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>"},"match":{"path":"response:value[].id","equals":"<report id>"}}
```

- `path`: a path from `operation_form` `response_variants` `selectable_paths` with one `[]`.
- `equals`: string, number or boolean, compared exactly, case included.
- `select` applies to the returned record.
- Reply `match_outcome`: `unique` returns the record in `response.data`; `no_match`, `multiple_matches` and `match_incomplete` (the list was not fully received; no record verified) return none. Then search the saved list: `operation_result {"result":"<result>","search":"sales"}`.
- `items.total` counts the whole list, not the matches.
- Error `path_not_selectable`: nothing was sent; choose from the reply's `returns`, where a name inside another is joined to it with a dot.
