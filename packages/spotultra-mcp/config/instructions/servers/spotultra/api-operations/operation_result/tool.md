Reads a response that operation_call saved, without calling the API again. Use it for the next page, fewer fields, or only the items that match.

When: operation_call replied with `items.returned < items.total`, or you need a subset of a list you already fetched. Call operation_call again only for fresh data.

```json
{"result":"<result>","offset":20}
{"result":"<result>","select":["id","displayName"],"max_items":100}
{"result":"<result>","where":[{"path":"response:value[].state","equals":"Active"}],"select":["displayName"]}
{"result":"<result>","search":"finance","select":["id","displayName"]}
{"result":"<result>","where":[{"path":"response:value[].kind","equals":"Table"}],"max_items":1}
```
The last example only counts: read `items.matched`.

Reply:
```json
{"response":{"data":{"value":[...]}},"items":{"total":74,"matched":12,"offset":0,"returned":12},"truncated":false}
```
- `total`: items in the saved list. `matched`: items left after where and search. `returned`: items in this reply.
- `next_offset`: present only when more matches remain; pass it as offset.
- `truncated: true`: the size cap moved whole items to the next page. No value is cut. With `returned: 0`, one item is bigger than max_bytes: raise max_bytes or select fewer fields.

Filtering and paging work on list responses. For a single object, use select only.
