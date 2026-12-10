Send one REST operation (Fabric, Power BI, OneLake) and get its response. Use it for a single read or write when you know the operation id and its input values. For names instead of ids, or several dependent steps, use operation_plan and operation_run.

Steps: operation_search gives the id → operation_form gives slot keys, required slots, allowed values and selectable_response_paths → operation_call.

```json
{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>"}}
{"id":"fabric/567","input":{"path:workspaceId":"<id>"},"select":["id","displayName"],"max_items":50}
{"id":"fabric/567","input":{"path:workspaceId":"<id>"},"match":{"path":"response:value[].displayName","equals":"Sales"}}
{"id":"fabric/344","input":{"path:workspaceId":"<id>","body:displayName":"Copy","body:type":"Report"},"from_result":{"body:definition.parts":{"result":"<result>","path":"response:definition.parts"}}}
{"resume_token":"<token>"}
```

Every response is fetched in full (all pages) and saved. The reply shows a projection of it.

Reply fields to act on:
- `response.data`: the projected body. `response.headers`: declared response headers.
- `items`: `{total, returned}` for a list. total > returned → operation_result with `result` and offset.
- `truncated`: something was left out of this reply by max_items or max_bytes; it is still in the saved response.
- `result`: 64-hex handle of the saved response, for operation_result and from_result.
- `download.path`: where the response is saved on disk.
- `outcome`: completed, in_progress, failed, … With in_progress, `resume_token` follows the work.
- `match_outcome`: unique, no_match or multiple_matches when match was given.
- `retry_question` + `retry_confirmation`: an earlier send of this same write had an unknown outcome; see retry_confirmation.
- `next_step`, `result_read`, `next_request`, `status_read`: the next call to make, with its arguments or an instruction.
- On error: `code` and `reason`; `requests_attempted` 0 means nothing was sent; `outcome_uncertain` true means a write may have taken effect.
