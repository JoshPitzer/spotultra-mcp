# area

Keep one part of a domain. Exact name from an item's `area` field, or from `operation_hierarchy`. Works without `domain`.

```json
{"area":"paginated-reports","limit":50}
{"area":"workspace-roles","effect":"write","limit":20}
```

- Best filter for "every operation on X": find one X operation by `query`, copy its `area`, list that area.
- Case and separators are ignored, plurals are not; a wrong name returns `total` 0.
- One resource can span areas (e.g. its definition, schedules or shortcuts in separate areas); list each.
