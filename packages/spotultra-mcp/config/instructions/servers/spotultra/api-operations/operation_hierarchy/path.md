Finds where a known endpoint sits: the whole path, no host, no query string, each caller value as `{}`.

```json
{"path":"/v1.0/myorg/reports/{}/ExportTo"}
{"path":"/v1/workspaces/{}/<resource>/{}","method":"PATCH"}
```

- `{}` and `{<name>}` match alike; case is ignored. Everything else must match the whole path, not a prefix.
- A host or a query string in the value matches nothing.
- One path can hold several verbs: add `method` to keep one.
