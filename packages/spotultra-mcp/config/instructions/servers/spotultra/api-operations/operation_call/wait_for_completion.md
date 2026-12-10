Whether to wait for long-running work.

```json
{"id":"fabric/572","input":{"path:workspaceId":"<workspace id>","path:reportId":"<report id>"},"wait_for_completion":false}
{"resume_token":"<resume_token>","wait_for_completion":true}
```

- Omitted: wait until the work is done (it can take 20 seconds or more). If the wait ends first, the reply has `outcome: in_progress`.
- `false`: return at once with `outcome: in_progress`. A Fabric long-running operation then gives `operation_id` (follow with `lro_operation_id`); other work gives `resume_token`. On a `resume_token` call: check once.
- `true`: like omitted, and also keeps waiting where the default stops with `stop_reason: checked_once`.
