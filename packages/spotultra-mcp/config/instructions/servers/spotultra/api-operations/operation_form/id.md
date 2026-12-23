The operation whose inputs you need: its method and path with `{}` for each ID or name, or `<provider>/<number>`.

```json
{"id":"GET /v1/workspaces/{}/reports"}
{"id":"fabric/106"}
```

- An ID comes from an `operation_search` item's `id`, or a `value_sources` `source.operation` (the list a lookup input comes from).
- Pass the same id to `operation_call`.
- The form does not change between calls: one call per operation.
- Errors: `operation_not_found`: no such operation. `operation_ambiguous`: send the `id` of the one in `operations` that fits. `operation_not_current`: use the replacement `operations` names. `operation_retired`: use the id in `error.retired.replaced_by`.
