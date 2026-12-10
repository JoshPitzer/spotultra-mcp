Return the one record of a GET list whose field equals a value, scanning every page. Use it to find one item by name or other exact value without paging.

```json
{"path":"response:value[].displayName","equals":"Sales"}
{"path":"response:value[].type","equals":"SemanticModel"}
{"path":"response:value[].id","equals":"<uuid>"}
```

- path: a list path from operation_form `selectable_response_paths`: one [], then the field.
- equals: string, number or boolean; exact, case-sensitive.
- slice_ms: omit.
- select applies to the returned record.
- Reply `match_outcome`: unique → the record is returned; no_match or multiple_matches → no record; list with select (and operation_result where/search) instead.
