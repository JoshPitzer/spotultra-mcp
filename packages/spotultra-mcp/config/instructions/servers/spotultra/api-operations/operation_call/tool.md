Sends one REST operation and returns its response.

Use it for one request whose input values you have. For named records or more than one REST call, use `operation_plan` and `operation_run`.

Writes are sent immediately, without confirmation: get the person's agreement first.

## Steps

1. The operation: its method and path, or an `id` from `operation_search` when you do not know the path.
2. `operation_form {"id":"GET /v1/workspaces/{}/reports"}` → its slot keys, which are required, allowed values.
3. `operation_call` with `input` keyed by those slot keys exactly.

```json
{"id":"GET /v1/workspaces/{}/reports","input":{"path:workspaceId":"<workspace id>"},"select":["id","displayName"]}
```

## Parameters

Required: `id` (except with `resume_token`); `input` when the operation has required slots.

| Parameter | Use it when | Example |
|---|---|---|
| `id` | Always. | `"GET /v1/workspaces/{}/reports"` |
| `input` | The operation takes values. | `{"path:workspaceId":"<id>","body:displayName":"Sales"}` |
| `from_result` | A body value is in an earlier saved response. | `{"body:definition.parts":{"result":"<result>","path":"response:definition.parts"}}` |
| `from_file` | A body value, or part of it, is in a file: write the value as in `input`, with `{"file":"<path>"}` in place of what the file holds. | `{"body:definition.parts":[{"path":"<part path>","payload":{"file":"<path>"},"payloadType":"InlineBase64"}]}` |
| `select` | Only some fields. | `["id","displayName"]` |
| `max_items` | List items in this reply (default: every item). | `50` |
| `max_bytes` | Reply size (default: no limit, but a large file is not in the reply). | `16384` |
| `match` | The one list record with an exact value. | `{"path":"response:value[].displayName","equals":"Sales"}` |
| `wait_for_completion` | `false`: return at once instead of waiting for long-running work. | `false` |
| `lro_operation_id` | Following a Fabric long-running operation: with the same `id`, no `input`. | `"<operation_id>"` |
| `resume_token` | Following work whose reply gave one: send it alone. | `"<resume_token>"` |
| `retry_confirmation` | Resending a write whose earlier outcome was unknown, after the person agrees. | `"<retry_confirmation>"` |

A slot goes in only one of `input`, `from_result` or `from_file`.

## Reply → next call

| Reply shows | Do |
|---|---|
| `outcome: completed` | Done. The body is in `response.data`; a file is at `download.path`, and a small JSON or text file, such as a log, is in both. |
| A text file with `items.returned` 0 | The text is too large for a first reply, or larger than `max_bytes`. The whole file is at `download.path`. Find its lines with `operation_result` and `search`, or read all of it there: that tool has no size limit unless you set `max_bytes`. |
| `items.total` > `items.returned`, or `truncated: true` | The rest is saved: read it with `operation_result` and the reply's `result`. Do not call the operation again. |
| `outcome: in_progress` | Follow with `lro_operation_id` (reply has `operation_id`) or `resume_token` (reply has one). |
| `outcome_uncertain: true` | The write may have taken effect. Read the current state before sending anything again. |
| `deprecated` | Use the replacement it names. |
| `requests_attempted: 0` | Nothing was sent. Fix what `code` names and call again. |
| `code: api_error_response` | Microsoft refused the request: read `http_status`, `error_code`, `error_message`. |
