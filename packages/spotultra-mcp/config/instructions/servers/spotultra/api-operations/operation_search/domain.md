# domain

Keep one resource family. Exact name from an item's `domain` field, or from `operation_hierarchy`.

```json
{"query":"refresh","domain":"semantic-models","limit":10}
{"domain":"warehouse","effect":"read","limit":50}
```

- Names may be singular or plural (`semantic-models`, `warehouse`); case and separators are ignored, plurals are not. A wrong name returns `total` 0: run a short `query` first and copy the `domain` value.
- Shared operations live in their own domains: jobs (run, schedule, cancel), access and role assignments, shortcuts. Filtering by the resource's domain hides them; search those by words.
- For a narrower set inside a domain, use `area`.
