Stops the run now: `status` `stopped`, `stop.reason` `cancelled`. Nothing more is sent; completed writes stay. A run keeps going when your call is lost, so this is the only way to stop it.

```json
{"run_id":"<run_id>","cancel":true}
```
