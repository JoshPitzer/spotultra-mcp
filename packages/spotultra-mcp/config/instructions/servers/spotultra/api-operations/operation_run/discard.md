Drops the pending writes when `status` is `needs_confirmation` and the person rejected them.

```json
{"run_id":"<run_id>","discard":true}
```

- Nothing in the confirmation is sent; the run ends `stopped`, `stop.reason` `discarded`. Writes sent at earlier stages stay.
- To run again, start with a new `start_token`: the old one returns this stopped run.
