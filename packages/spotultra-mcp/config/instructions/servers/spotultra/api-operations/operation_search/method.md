# method

Keep one HTTP verb: `GET`, `POST`, `PUT`, `PATCH`, `DELETE` or `HEAD`. Case ignored.

```json
{"method":"PATCH","path":"/v1/workspaces/{}/warehouses/{}"}
{"method":"DELETE","provider":"fabric","limit":1}
```

- With `path`: picks one operation among those sharing a path.
- Alone: lists or counts one verb.
- To keep reads or writes, use `effect`: some POSTs only read (e.g. getDefinition), so `GET` misses them.
