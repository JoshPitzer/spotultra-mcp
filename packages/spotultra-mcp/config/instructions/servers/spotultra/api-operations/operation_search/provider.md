# provider

Keep one API: `fabric`, `power-bi` or `onelake`.

```json
{"query":"list capacities","provider":"power-bi","limit":10}
{"provider":"onelake","effect":"read","limit":50}
```

- Use when the task names the API or its host (api.powerbi.com → `power-bi`, api.fabric.microsoft.com → `fabric`, onelake.* → `onelake`).
- Many resources exist in two APIs, e.g. semantic models, capacities, workspaces, gateways in both `fabric` and `power-bi`. Omit when either API would do.
- Not needed with `path`.
