Items in this reply for each list: 1–100, default 20.

```json
{"result":"<result>","select":["id","displayName"],"max_items":100}
```

- It also cuts lists inside each item (e.g. `tags[]`), and `truncated_paths` names them. For full nested lists, raise it.
- The reply can end sooner when it reaches `max_bytes`.
- For a count, read `items.matched`.
