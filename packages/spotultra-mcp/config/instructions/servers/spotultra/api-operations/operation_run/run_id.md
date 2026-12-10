Every call after the start: the `run_id` from the start reply, plus exactly one action chosen by the last `status`.

| status | action |
|---|---|
| `running` | `"wait":true` |
| `needs_answer` | `"answers":{…}` |
| `needs_confirmation` | `"confirm":"<digest>"` or `"discard":true` |
| `paused` | `"continue":true` |
| `completed`, `stopped`, `failed` | final; `read` still works; to retry, start a new run |

`read`, `status` and `cancel` work at any status.
```json
{"run_id":"5ee66b7c192607a37ebc9df2ab08d390","wait":true}
```
