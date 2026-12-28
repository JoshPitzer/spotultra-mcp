Index of the first matching item to return. Default 0.

```json
{"result":"<result>","offset":20}
{"result":"<result>","where":[{"path":"response:value[].type","equals":"Report"}],"select":["displayName"],"offset":40}
```

- Next page: the same `where`, `search` and `select`, with `offset` set to the previous reply's `items.next_offset`.
- After an `operation_call` reply, start at its `items.returned`.
- A new `where` or `search` starts again at 0.
- In a text file: the first line to return, or with `search` the first matching line.
- No `items.next_offset`: no more matches.
