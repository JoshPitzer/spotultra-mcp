The operation whose inputs you need: `<provider>/<number>`.

```json
{"id":"fabric/567"}
{"id":"fabric/106"}
```

- From an `operation_search` item's `id`, or a `value_sources` `source.operation` (the list a lookup input comes from).
- Pass the same id to `operation_call`.
- The form does not change between calls: one call per operation.
- Errors: `operation_not_found`: no such id. `operation_retired`: use the id in `details.retired.replaced_by`.
