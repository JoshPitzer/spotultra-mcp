Items in this reply for each list: 1 or more. Leave it out to get every item.

```json
{"result":"<result>","select":["id","displayName"],"max_items":100}
```

- When given, it also cuts lists inside each item (e.g. `<list>[]`), and `truncated_paths` names them. `max_bytes` can shorten them too. For full nested lists, leave both out.
- The reply can end sooner when it reaches `max_bytes`.
- For a count, read `items.matched`.
