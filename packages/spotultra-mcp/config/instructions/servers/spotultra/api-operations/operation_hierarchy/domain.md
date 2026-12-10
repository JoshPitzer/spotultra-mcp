Keeps one domain: a `domains[].id` from an earlier reply.

```json
{"provider":"power-bi","domain":"semantic-models"}
```

- Case, spaces and separators are ignored; plurals are not. A wrong value returns an empty tree.
- Domains are not item types (environments are under `spark`): take the id from a reply.
- One domain id can exist under several providers (`reports` in `fabric` and `power-bi`): add `provider` to keep one.
