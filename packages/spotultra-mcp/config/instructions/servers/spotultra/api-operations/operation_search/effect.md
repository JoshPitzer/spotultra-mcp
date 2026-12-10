# effect

`read` keeps operations that change nothing; `write` keeps those that change data.

```json
{"area":"pipeline-schedules","effect":"write","limit":20}
{"query":"lakehouse","effect":"read","limit":10}
```

- Set by what the operation does, not its verb: POST getDefinition and checkStatus calls are `read`; token generation is `write`.
- Omit for both.
