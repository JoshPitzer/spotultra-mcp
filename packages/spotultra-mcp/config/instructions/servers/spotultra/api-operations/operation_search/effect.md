`read` keeps operations that change nothing; `write` keeps those that create, update, delete or start a job.

```json
{"query":"lakehouse","effect":"read","limit":10}
{"area":"workspace-roles","effect":"write","limit":20}
```

- Set by what the operation does, not its verb: POST getDefinition is `read`.
- Case is ignored. Any other value returns `total: 0`. Omit it for both.
