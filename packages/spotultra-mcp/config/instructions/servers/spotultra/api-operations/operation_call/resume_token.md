Follows work whose reply had `outcome: in_progress` and a `resume_token`.

```json
{"resume_token":"<resume_token>"}
{"resume_token":"<resume_token>","wait_for_completion":false}
```

- Send it alone, or with `wait_for_completion` only.
- The original call's `select` and limits carry over.
- Each token works once; a reply still `in_progress` gives a new one.
- Error `resume_token_unknown`: the token expired or was used. Read the current state with a read operation.
