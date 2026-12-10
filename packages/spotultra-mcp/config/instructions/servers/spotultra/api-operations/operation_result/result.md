The `result` value from an operation_call reply. It names that saved response.

```json
{"result":"9e09…b193"}
```
- Pass the same value on every call that reads the response. A new operation_call returns a new result.
- `result_unknown_or_expired`: the saved response is gone, for example after a server restart. Run the same operation_call again and use its new result.
