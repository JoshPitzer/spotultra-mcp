Stops the run now: `status` `stopped`, `stop.reason` `cancelled`.

```json
{"run_id":"<run_id>","cancel":true}
```

- Nothing more is sent; completed writes stay.
- A run keeps going when your call is lost: this is the only way to stop it.
- On a run that is already final it changes nothing and returns its state.
