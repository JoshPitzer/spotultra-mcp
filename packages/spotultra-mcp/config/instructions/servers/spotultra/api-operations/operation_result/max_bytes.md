Reply size limit: 256–32768 bytes, default 8192.

```json
{"result":"<result>","select":["id","displayName"],"max_bytes":32768}
```

- Whole items that don't fit are left for the next page: `truncated: true` and `items.next_offset`.
- `returned: 0` with `truncated: true`: one item is larger than `max_bytes`. Raise it or `select` fewer fields; the same arguments return the same nothing.
