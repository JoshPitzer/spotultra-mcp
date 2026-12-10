The operation to describe: `<provider>/<number>`.

```json
{"id":"fabric/567"}
{"id":"fabric/58"}
```

- From an `operation_search` item's `id`, or a `replaced_by[].id` from a `retired` or `deprecated` record.
- A retired id returns its record and `retired`, with no `form`: describe the `replaced_by[].id` that fits the task.
- Error `operation_not_found`: no such id; search again.
