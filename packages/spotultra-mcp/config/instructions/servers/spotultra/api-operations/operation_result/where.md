Keeps only the list items whose field matches. Use it when you know which field to test.

```json
{"where":[{"path":"response:value[].state","equals":"Active"}]}
{"where":[{"path":"response:value[].sizeInMb","equals":0}]}
{"where":[{"path":"response:value[].description","contains":"retired"}]}
{"where":[{"path":"response:value[].owners[].name","equals":"Ana"}]}
{"where":[{"path":"response:value[].labels[].name","equals":"Gold"},{"path":"response:value[].labels[].name","equals":"Prod"}]}
```
- `path`: the full path to one field, with `[]` at each list (`response:value[].x`, `response:value[].list[].y`). Short names are refused here. Get paths from operation_form `selectable_response_paths`, or from the `selectable` list a refused select returns. A wrong path is refused with `invalid_projection_request` and no list of paths.
- `equals`: exact value, with the same type and case: a string, number or boolean. `""` matches an empty string. Missing or null fields never match.
- `contains`: literal text in any case. `"single writer"` does not match `"single-writer"`, so prefer a short key word such as `"writer"`.
- Give each condition either `equals` or `contains`, not both.
- In a nested list, a condition holds if any element matches. Each condition is checked on its own, so two conditions on the same list can match different elements (item has label Gold and label Prod).
- Items must match every condition and `search`. The field does not need to be in select.
- No not-equals, starts-with or missing-field test exists: select the field and filter the items yourself.
- Change where or search and paging starts again at offset 0.
