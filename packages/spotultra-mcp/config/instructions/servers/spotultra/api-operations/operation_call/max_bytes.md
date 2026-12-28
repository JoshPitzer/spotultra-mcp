Reply size limit: 256 bytes or more. Leave it out for no size limit. Applies with `max_items`; whichever is reached first ends the reply.

```json
{"id":"fabric/106","select":["id","displayName"],"max_items":100,"max_bytes":32768}
```

- What does not fit is left out: `truncated` is true and `truncated_paths` names where.
- A small value with whole records can return 0 items: narrow with `select` or raise it.
- A text file that does not fit is left out whole.
- The saved response keeps everything: read the rest with `operation_result`.
