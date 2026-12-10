Resends a write whose earlier send had an unknown outcome. A reply with `retry_question` and `retry_confirmation` means that write is held: resending it without the token is refused.

```json
{"id":"fabric/304","input":{"path:workspaceId":"<workspace id>","body:displayName":"Archive"},"retry_confirmation":"<retry_confirmation>"}
```

- First read the current state: the earlier write may have taken effect. `retry_question` says what it may have done.
- Resend only if the person agrees: the earlier call unchanged (`id`, `input`, `from_result`, `from_file`), with the token added.
- Error `retry_confirmation_invalid`: nothing was sent; no write is held for that call.
