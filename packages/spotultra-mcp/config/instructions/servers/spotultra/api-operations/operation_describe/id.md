# id

Required. The operation to describe, written `provider/number`.

```json
{"id":"fabric/567"}
{"id":"power-bi/207"}
```

- **Where to get it:** `items[].id` from operation_search (or from gateway `mode: "operations"`). A `retired.replaced_by[].id` or `deprecated.replaced_by[].id` from an earlier reply works too.
- **Retired id:** the reply has no form. Describe the `replaced_by[].id` that fits your task instead.
- **Unknown id:** the call returns an error. Search again.
- **Next:** pass the same `id` to operation_call, with `input` keyed by the reply's `form.slots[].key`.
