# id

Operation ID as `<provider>/<number>`, copied from an `operation_search` result's `id` (or a `value_sources` `source.operation`).

```json
{"id":"fabric/567"}
{"id":"power-bi/183"}
```

- Pass the same id to `operation_call`.
- To learn the inputs of a lookup operation named in `value_sources` (e.g. `fabric/106`), call `operation_form` with that id too.
- One call per operation; the form does not change between calls.
