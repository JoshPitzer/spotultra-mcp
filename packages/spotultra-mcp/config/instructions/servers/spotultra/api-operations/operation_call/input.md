The operation's values, keyed by the slot keys operation_form lists. Key = `<location>:<name>`; location is path, query, header or body. Nested body fields use dots, as the form shows them.

```json
{"path:workspaceId":"<uuid>"}
{"path:workspaceId":"<uuid>","query:type":"Report"}
{"path:workspaceId":"<uuid>","body:displayName":"Sales","body:type":"Lakehouse"}
{"path:workspaceId":"<uuid>","body:definition.parts":[{"path":"a.json","payload":"<base64>","payloadType":"InlineBase64"}]}
```

- Give every required slot; omit an optional one to use the service default.
- Each value has the type the form shows (string, boolean, array, object). Use only permitted_values where the form lists them.
- A slot goes in exactly one of input, from_result or from_file.
