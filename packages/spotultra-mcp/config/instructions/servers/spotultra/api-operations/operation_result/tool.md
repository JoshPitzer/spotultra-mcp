Reads a response `operation_call` saved, without calling the API again: the next page, fewer fields, or only the items that match.

Use it when an `operation_call` reply has `items.returned` below `items.total` or `truncated: true`, or you need part of a list you already fetched. Call `operation_call` again only for fresh data.

```json
{"result":"<result>","offset":20}
```

## Parameters

Required: `result`. Filtering and paging work on list responses; for a single object use `select` only.

| Parameter | Use it when | Example |
|---|---|---|
| `result` | Always: the `result` of the `operation_call` reply, in this session. | `"<result>"` |
| `offset` | The next page: the reply's `next_offset`. | `20` |
| `max_items` | Items in this reply, 1 or more (default: every item). | `100` |
| `max_bytes` | Reply size, 256 bytes or more (default: no limit). | `16384` |
| `select` | Only some fields. | `["id","displayName"]` |
| `where` | Items whose field matches, by full path. | `[{"path":"response:value[].state","equals":"Active"}]` |
| `search` | Items holding some text in any field. | `"finance"` |

## Reply → next call

| Reply shows | Do |
|---|---|
| `items.total`, `items.matched`, `items.returned` | Items in the saved list, left after `where` and `search`, and in this reply. |
| `items.next_offset` | More matches: resend with `offset` set to it. |
| `truncated: true` | `truncated_paths` names what was cut, lists inside items included: raise or leave out `max_items` and `max_bytes`, or `select` fewer fields. |
| `code: result_unknown_or_expired` | The handle is not from this session or has expired: call `operation_call` again. |
| `code: invalid_projection_request` | A `where` path is not a full path, or the response is not a list. |
