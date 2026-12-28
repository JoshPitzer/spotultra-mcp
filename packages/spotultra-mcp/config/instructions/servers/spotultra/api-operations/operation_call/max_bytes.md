Reply size limit: 256 bytes or more. Leave it out for no size limit. Applies with `max_items`; whichever is reached first ends the reply.

```json
{"id":"fabric/106","select":["id","displayName"],"max_items":100,"max_bytes":32768}
```

- What does not fit is left out: `truncated` is true and `truncated_paths` names where.
- A small value with whole records can return 0 items: narrow with `select` or raise it.
- A text file that does not fit is left out whole. A large one, such as a long log, is left out also without `max_bytes`, and a higher value does not bring it in: read it at `download.path` or with `operation_result`.
- The saved response keeps everything: read the rest with `operation_result`.
