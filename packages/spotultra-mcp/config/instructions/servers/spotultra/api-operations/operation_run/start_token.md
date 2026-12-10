At the start only: a new random string for each run.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}},"start_token":"k9x2q7"}
```

- The same token always returns the same run, even after it ended. If a start call errors or times out with no reply, repeat it unchanged to get that run's reply.
- To run again, after a discard or a stop included, use a new token.
