The `result` of an `operation_call` reply: the handle of that saved response.

```json
{"result":"<result>","offset":20}
```

- The same value on every read of that response. A new `operation_call` returns a new handle.
- Only handles created in this session work; another session gets `result_unknown_or_expired`.
- Error `result_unknown_or_expired`: the handle is unknown or expired. Call the operation again and use its new `result`.
