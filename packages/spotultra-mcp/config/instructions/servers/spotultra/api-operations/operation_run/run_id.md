Every call after the start: the `run_id` from the start reply, with exactly one action chosen by the last `status`.

```json
{"run_id":"<run_id>","wait":true}
```

| `status` | Action |
|---|---|
| `running` | `wait` |
| `needs_answer` | `answers` |
| `needs_confirmation` | `confirm` or `discard` |
| `paused` | `continue` |
| `completed`, `stopped`, `failed` | Final: start a new run to retry. |

- `read`, `status` and `cancel` work at any status.
- Errors: `run_request_invalid`: not exactly one action, or `start_token` sent with `run_id`. `run_unknown`: the run expired or the server restarted; plan and start a new run. `run_held_elsewhere`: another session started the run; ask for its status there. This session takes it over only after that session has ended.
