Keeps one part of a domain. Copy the value from `operation_hierarchy` or a path search item. Works without `domain`.

```json
{"area":"paginated-reports","limit":50}
{"area":"workspace-roles","effect":"write","limit":20}
```

- Case, spaces and separators are ignored; plurals are not. A wrong value returns `total: 0` with no hint.
- For every operation on X: find one X operation by `dimensions`, search its `path` for its `area`, list that area.
- One resource can span areas (its definition, schedules or libraries): list each.
- One area id can sit in two domains (`custom-pools` is under `capacities` and `spark`): add `domain` to keep one.
