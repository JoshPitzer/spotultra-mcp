When `status` is `running`, or unknown (e.g. after a lost call). Returns at once if the run is not running; otherwise when it stops running, or after about 50 s with `status` still `running`; then call again. Start, `answers`, `confirm` and `continue` may also reply `running`.

```json
{"run_id":"<run_id>","wait":true}
```
