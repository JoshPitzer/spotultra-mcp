Reads a response `operation_call` saved, or a text file a run read, without calling the API again: the next page, fewer fields, or only the items that match.

Use it when an `operation_call` reply has `items.returned` below `items.total` or `truncated: true`, or you need part of a list you already fetched. Call `operation_call` again only for fresh data.

```json
{"result":"<result>","offset":20}
```

## Parameters

Required: `result`. Filtering and paging work on list responses; for a single object use `select` only. A text file, such as a log, is a list of lines: use `search`, `offset`, `max_items` and `max_bytes`, not `select` or `where`.

| Parameter | Use it when | Example |
|---|---|---|
| `result` | Always: the `result` of the `operation_call` or `operation_run` reply, in this session. | `"<result>"` |
| `offset` | The next page: the reply's `next_offset`. | `20` |
| `max_items` | Items in this reply, 1 or more (default: every item). | `100` |
| `max_bytes` | Reply size, 256 bytes or more (default: no limit). | `16384` |
| `select` | Only some fields. | `["id","displayName"]` |
| `where` | Items whose field matches, by full path. | `[{"path":"response:value[].state","equals":"Active"}]` |
| `search` | Items holding some text in any field. | `"finance"` |

## Lines of a text file

```json
{"result":"<result>","search":"<text>"}
{"result":"<result>","offset":1200,"max_items":60}
```

- `search`: each line that holds the text, as `{"offset", "text"}` in `response.data`.
- To read around a line, send its `offset`, less a few lines, without `search`: the lines come as one text.
- Without `max_items` and `max_bytes`, one reply holds everything asked for, up to the whole file. With either, a long part comes in several replies: send `items.next_offset` as the next `offset`. Only `truncated: true` means that a line was cut, because it is larger than `max_bytes`: raise it or leave it out.

## Reply → next call

| Reply shows | Do |
|---|---|
| `items.total`, `items.matched`, `items.returned` | Items in the saved list, left after `where` and `search`, and in this reply. |
| `items.next_offset` | More matches: resend with `offset` set to it. |
| `truncated: true` (not a text file) | `truncated_paths` names what was cut, lists inside items included: raise or leave out `max_items` and `max_bytes`, or `select` fewer fields. |
| `code: result_unknown_or_expired` | The handle is not from this session or has expired: call `operation_call` again. |
| `code: invalid_projection_request` | A `where` path is not a full path, or the response is not a list. A text file takes no `where`. |
