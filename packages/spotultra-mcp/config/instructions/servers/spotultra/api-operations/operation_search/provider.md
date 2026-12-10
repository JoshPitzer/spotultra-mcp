Keeps one API: `fabric`, `power-bi` or `onelake`.

```json
{"query":"list reports","provider":"power-bi","limit":10}
{"provider":"onelake","effect":"write","limit":50}
```

- Use it when the task names the API or its host: `api.fabric.microsoft.com` → `fabric`, `api.powerbi.com` → `power-bi`, `onelake.*` → `onelake`.
- Many resources exist in both `fabric` and `power-bi` (semantic models, reports, workspaces, capacities, gateways): omit it when either would do.
- Case, spaces and separators are ignored (`Power BI` works). An unknown value returns `total: 0`.
- Not needed with `path`.
