`read` keeps operations that change nothing; `write` keeps those that create, update, delete or start a job.

```json
{"provider":"power-bi","effect":"read"}
{"provider":"fabric","domain":"warehouse","effect":"write"}
```

- Set by what the operation does, not its verb: POST getDefinition is `read`.
- Case is ignored. Any other value returns an empty tree.
