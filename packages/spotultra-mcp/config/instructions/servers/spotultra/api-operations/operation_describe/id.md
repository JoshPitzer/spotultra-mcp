The operation to describe: its method and path with `{}` for each ID or name, or `<provider>/<number>`.

```json
{"id":"GET /v1/workspaces/{}/reports"}
{"id":"fabric/58"}
```

- An ID comes from an `operation_search` item's `id`, or a `replaced_by[].id` from a `retired` or `deprecated` record.
- A retired id returns its record and `retired`, with no `form`: describe the `replaced_by[].id` that fits the task.
- Errors: `operation_not_found`: no such operation; search for it. `operation_ambiguous`: send the `id` of the one in `operations` that fits. `operation_not_current`: use the replacement `operations` names.
