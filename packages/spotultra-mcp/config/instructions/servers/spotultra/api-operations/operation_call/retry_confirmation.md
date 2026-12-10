Send again a write whose earlier send had an unknown outcome. A reply with `retry_question` and `retry_confirmation` means that write is held: resending it without the token is refused.

```json
{"id":"fabric/344","input":{"path:workspaceId":"<id>","body:displayName":"Sales","body:type":"Lakehouse"},"retry_confirmation":"<64-hex token>"}
```

- Repeat the earlier call unchanged (id, input, from_result, from_file) and add the token.
- retry_question says what the earlier send may already have done.
