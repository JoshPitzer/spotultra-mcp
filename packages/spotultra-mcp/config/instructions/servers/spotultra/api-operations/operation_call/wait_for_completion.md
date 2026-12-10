Whether to wait for long-running work.

```json
{"wait_for_completion":false}
{"wait_for_completion":true}
```

- Omitted: wait until done, on first calls and resume_token calls alike. If the wait ends first, the reply has outcome in_progress and a resume_token.
- false: do not wait. A first call returns at once with a resume_token; a resume_token call checks once.
- true: like omitted, and also keeps waiting where the default stops with stop_reason checked_once.
