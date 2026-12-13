Keeps only items whose field matches. Use it when you know which field to test.

```json
{"result":"<result>","where":[{"path":"response:value[].type","equals":"Workspace"}]}
{"result":"<result>","where":[{"path":"response:value[].description","contains":"retired"}]}
{"result":"<result>","where":[{"path":"response:value[].tags[].displayName","contains":"crm"}],"select":["displayName"]}
```

- `path`: the full path to one field, `[]` at each list. A short name is refused.
- `equals`: exact value, same type and same case (`"personal"` does not match `"Personal"`). Missing or null fields never match.
- `contains`: literal text, any case.
- One of `equals` or `contains` per condition. Items must meet every condition, and `search` too.
- On a nested list, a condition holds if any element matches; two conditions on one list can match different elements.
- No not-equals, starts-with or missing-field test: `select` the field and filter the items yourself.
- Error `invalid_projection_request`: a `path` is not a full path, or the response is not a list. It names no valid paths: get them from `operation_form` `response_variants` `selectable_paths`.
