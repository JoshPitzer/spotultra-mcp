At the start only: size limit for a single, non-list goal response in the reply, 256 bytes or more. Leave it out for no size limit.

```json
{"goal":{"operations":["fabric/513"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}},"g1/path_parameters:notebookId":{"match":{"displayName":"Loader"}}},"max_bytes":32768,"start_token":"b2e5"}
```

- Raise it or leave it out when the response arrives cut short.
