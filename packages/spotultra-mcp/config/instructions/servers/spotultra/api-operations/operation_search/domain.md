Keeps one resource family. Copy the value from an item's `domain`, or from `operation_hierarchy`.

```json
{"query":"refresh","domain":"semantic-models","limit":10}
{"domain":"warehouse","effect":"read","limit":50}
```

- Case, spaces and separators are ignored; plurals are not (`semantic-models`, but `warehouse`). A wrong value returns `total: 0` with no hint.
- Domains are not item types: environments are under `spark`. Never guess one.
- Operations shared across resources sit in their own domains: jobs, access and role assignments, shortcuts, admin. Filtering by the resource's domain hides them. For every operation on a resource: list its domain, then one `query` for the resource to catch those.
- For part of a domain, use `area`.
