2–4 words for the task when you don't know the endpoint.

```json
{"query":"delete semantic model","limit":10}
{"query":"export report file","limit":10}
{"query":"list lakehouse tables","provider":"fabric","limit":10}
```

- Matches operation names, descriptions, paths and search terms; case and plurals are ignored.
- Items holding every word come first (`holding_every_word` counts them), then items holding most. Items holding too few are dropped, so each extra word can remove the right one: start short.
- Without a change verb (create, update, delete, run, export...), reads rank above writes. Add the verb, or set `effect`, to find a write.
- Words match anywhere in a description, so `total` includes operations that only mention a word. To list or count a whole resource, filter by `domain` or `area` instead.
- A word in `words_in_no_operation` was not searched. `suggested_words` gives the nearest catalog word (it can be a stem, e.g. `lakehous`): search again with the real word if it is what the person meant.
- No fit: use fewer words or the API's own terms (`update`, not `edit`; `groups` for Power BI workspaces; OneLake uses `blob`, `path`, `filesystem`). No fit after 2–3 rewordings and a filtered listing: the catalog has no such operation.
- Omit it to list everything the filters keep.
