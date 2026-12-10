Resumes a run whose `status` is `paused`.

```json
{"run_id":"<run_id>","continue":true}
```

- A run pauses when the signed-in account could not be used (sign in again; `spotultra_status` says how) or on an unexpected error. Fix what `stop.detail` names first.
- Writes already sent are not sent again.
- A run that is `stopped` (e.g. a file not found, a refused request) cannot continue: start a new run.
