Keeps one API: `fabric`, `power-bi`, `onelake`, `kusto` or `microsoft-graph`.

```json
{"provider":"onelake","effect":"write","limit":50}
```

- Use it when the task names the API or its host: `api.fabric.microsoft.com` → `fabric`, `api.powerbi.com` → `power-bi`, `onelake.*` → `onelake`, `graph.microsoft.com` → `microsoft-graph`.
- Many resources exist in both `fabric` and `power-bi` (semantic models, reports, workspaces, capacities, gateways): omit it when either would do.
- Case, spaces and separators are ignored (`Power BI` works). An unknown value returns `total: 0`.
- Not needed with `path`.
