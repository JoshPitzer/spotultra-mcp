# query

2–4 words for the task when you don't know the endpoint.

```json
{"query":"delete semantic model","limit":10}
{"query":"export report file","limit":10}
{"query":"list lakehouse tables","limit":10}
```

- Matches operation names, descriptions, paths and search terms; ignores case and plurals.
- Items holding every word come first (`holding_every_word` counts them), then items holding most words. Items holding too few are dropped, so each extra word can remove the right one: start short.
- Without a change verb (create, update, delete, run, assign...), reads rank higher than writes. Add the verb to surface writes, or set `effect`.
- No hit: use fewer words or the API's own terms, e.g. `update` not `edit`, `list` not `show`, the endpoint's noun (`groups` for Power BI workspaces; OneLake uses storage terms: `blob`, `path`, `filesystem`, `container`). Check `suggested_words`.
- Omit `query` to list everything the filters keep, e.g. `{"domain":"warehouse","limit":50}`.
