Sends a statement again whose outcome is not known.

```json
{"language":"sql","workspace":"<workspace id>","resource":"<item id>","query":"<the same statement>","retry_confirmation":"<retry_confirmation>"}
```

- It comes with `retry_question` in a reply with `code: statement_outcome_unknown`: the reply to a statement was lost, so it may have run.
- First check whether it took effect, with another query, where you can. Otherwise ask the person `retry_question`. Send this only after a clear yes, with exactly the same statement and IDs.
- SQL is always asked about, a plain `SELECT` included, because its effect cannot be told from its text.
- Without a lost reply, leave it out: `retry_confirmation_invalid`.
