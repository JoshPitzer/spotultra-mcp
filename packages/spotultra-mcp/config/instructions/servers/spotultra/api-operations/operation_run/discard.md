When `status` is `needs_confirmation` and the user rejects the writes. Nothing in the confirmation is sent and the run ends `stopped`. Writes sent at earlier stages stay.

```json
{"run_id":"<run_id>","discard":true}
```
