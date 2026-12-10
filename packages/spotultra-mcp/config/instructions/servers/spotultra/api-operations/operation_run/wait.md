Waits while `status` is `running`, or when the status is unknown (e.g. after a lost call).

```json
{"run_id":"<run_id>","wait":true}
```

- Returns at once if the run is not running; otherwise when it stops running, or after about 50 seconds still `running`: then call again.
- The start, `answers`, `confirm` and `continue` may also reply `running`.
