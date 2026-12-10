Reply size limit: 256–32768 bytes, default 8192. Applies with max_items; whichever is reached first ends the reply.

```json
{"max_bytes":32768}
{"max_bytes":1024}
```

- What does not fit is left out and reply `truncated` is true; `truncated_paths` names where.
- Raise it to see more in this reply, narrow with select, or read the saved response with operation_result.
