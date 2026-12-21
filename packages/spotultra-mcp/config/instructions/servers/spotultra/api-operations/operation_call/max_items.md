Items in this reply for each list in the response: 1 or more. Leave it out to get every item.

```json
{"id":"fabric/106","select":["id","displayName"],"max_items":100}
```

- Every page is fetched and saved regardless: `items.total` counts every item, `items.returned` those shown.
- When given, it also cuts lists inside each item (e.g. `<list>[]`), and `truncated_paths` names them. `max_bytes` can shorten them too. For full nested lists, leave both out.
- The rest: `operation_result {"result":"<result>","offset":<items.returned>}`.
