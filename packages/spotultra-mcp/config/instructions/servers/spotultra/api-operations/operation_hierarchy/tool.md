Shows the REST catalog as a tree, provider > domain > area > action names, with operation counts. It returns no operation IDs.

Use it to learn the valid `provider`, `domain` and `area` values, to count operations, or to see where a known endpoint sits. Then call `operation_search` with the same filters for IDs.

```json
{"provider":"power-bi","domain":"reports"}
```

## Parameters

None is required. Filters combine with AND. No filters returns the whole catalog: start with `provider`.

| Parameter | Use it when | Example |
|---|---|---|
| `provider` | One API's tree. | `"fabric"` |
| `domain` | One domain's areas. | `"reports"` |
| `area` | One area, with or without `domain`. | `"report-export"` |
| `method` | One HTTP verb. | `"POST"` |
| `effect` | Only reads or only writes. | `"read"` |
| `path` | Placing a known endpoint: no host, no query string, each ID as `{}`. | `"/v1.0/myorg/reports/{}/ExportTo"` |

## Reply → next call

| Reply shows | Do |
|---|---|
| `id` at each level | The value to pass as `provider`, `domain` or `area`. Domains are not item types (environments are under `spark`); take them from the tree. |
| `operation_count` | Active operations at that level; `deprecated_count` and `retired_count` appear when there are any. `total` counts all. |
| `actions` | Distinct action names of active operations: can be fewer than `operation_count`. |
| `{"total":0,"operation_count":0,"providers":[]}` | Nothing matched, a misspelled value included: remove a filter to see the valid ids. |
