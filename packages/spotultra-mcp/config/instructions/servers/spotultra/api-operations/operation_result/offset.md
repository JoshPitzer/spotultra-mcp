Index of the first matching item to return. Defaults to 0.

```json
{"result":"<result>","offset":20}
{"result":"<result>","where":[...],"select":[...],"offset":40}
```
- Next page: send the same where, search and select again, with offset set to the previous reply's `items.next_offset`.
- After an unfiltered operation_call, start at its `items.returned`.
- With a new where or search, start at 0.
- No `next_offset` means there are no more matches.
- If `next_offset` equals the offset you sent, `returned` was 0: raise max_bytes or select fewer fields.
