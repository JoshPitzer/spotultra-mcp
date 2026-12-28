Reply size limit: 256 bytes or more. Leave it out for no size limit.

```json
{"result":"<result>","select":["id","displayName"],"max_bytes":32768}
```

- Whole items that don't fit are left for the next page: `truncated: true` and `items.next_offset`.
- `returned: 0` with `truncated: true`: one item is larger than `max_bytes`. Raise it, leave it out, or `select` fewer fields; the same arguments return the same nothing.
- A text file: lines that don't fit are left for `items.next_offset`, without `truncated`. A line larger than `max_bytes` is cut, with `truncated: true`: raise it or leave it out.
