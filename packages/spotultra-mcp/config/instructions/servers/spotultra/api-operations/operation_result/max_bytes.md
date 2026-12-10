Size cap for this reply, 256–32768 bytes. Defaults to 8192.

```json
{"max_bytes":32768}
{"max_bytes":32768,"select":["id","displayName"]}
```
- Whole items that don't fit move to the next page: the reply has `truncated: true` and an `items.next_offset`. No value is cut.
- To get more items per reply, raise max_bytes, select fewer fields, or both.
- `returned: 0` with `truncated: true` means the next item alone is bigger than max_bytes. `next_offset` stays the same, so call again with a higher max_bytes or fewer fields, not the same arguments.
