Follow work an earlier reply left with outcome in_progress.

```json
{"resume_token":"<token>"}
{"resume_token":"<token>","wait_for_completion":false}
```

- Send it alone, or with wait_for_completion only.
- The original call's select and limits carry over.
- Each reply that is still in_progress returns a new token; use the newest.
- If the token is refused (unknown or expired), check a Fabric operation with lro_operation_id.
