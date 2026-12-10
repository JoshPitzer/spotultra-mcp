Keeps one HTTP verb: `GET`, `POST`, `PUT`, `PATCH`, `DELETE` or `HEAD`. Case is ignored.

```json
{"method":"PATCH","path":"/v1/workspaces/{}/notebooks/{}"}
{"method":"DELETE","provider":"fabric","limit":50}
```

- With `path`: picks one operation among those sharing a path.
- To keep reads or writes, use `effect`: some POSTs only read (e.g. getDefinition), so `GET` misses them.
- An unknown value returns `total: 0`.
