Items in this reply for each list in the response: 1–100, default 20.

```json
{"id":"fabric/106","select":["id","displayName"],"max_items":100}
```

- Every page is fetched and saved regardless: `items.total` counts every item, `items.returned` those shown.
- It also cuts lists inside each item (e.g. `tags[]`), and `truncated_paths` names them. For full nested lists, raise it.
- The rest: `operation_result {"result":"<result>","offset":<items.returned>}`.
