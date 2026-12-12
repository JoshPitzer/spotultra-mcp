The task when you don't know the endpoint: one goal as an object, or 2–4 words.

```json
{"query":{"action":"list","resource":"reports","scope":"workspace"},"limit":10}
{"query":{"action":"refresh","resource":"semantic model"},"limit":10}
{"query":"delete semantic model","limit":10}
{"query":"export report file","limit":10}
{"query":"list lakehouse tables","provider":"fabric","limit":10}
```

- As an object: `action` is the verb and `resource` what it acts on; give at least one. Put a parent container (`"workspace"`) or coverage (`"tenant"`, `"workspaces I can access"`, `"my workspace"`) in `scope` only when the request says so. Omit names, IDs and values of the user's own items. An unknown field, or an action and resource with no meaningful word, is refused with a correction.
- In an object search, the action and resource determine the candidates. Scope helps order those candidates. Direct matches come first, followed by lexical matches. Conflicting actions rank last.
- Matches operation names, descriptions, paths and search terms; case and plurals are ignored.
- For text queries, items holding every word come first, then items holding most. In both formats, `holding_every_word` counts lexical matches across all supplied terms. Items holding too few are dropped, so each extra word can remove the right one: start short.
- Without a change verb (create, update, delete, run, export...), reads rank above writes. Add the verb, or set `effect`, to find a write.
- Words match anywhere in a description, so `total` includes operations that only mention a word. To list or count a whole resource, filter by `domain` or `area` instead.
- A word in `words_in_no_operation` was not searched. `suggested_words` gives the nearest catalog word (it can be a stem, e.g. `lakehous`): search again with the real word if it is what the person meant.
- No fit: use fewer words or the API's own terms (`update`, not `edit`; `groups` for Power BI workspaces; OneLake uses `blob`, `path`, `filesystem`). If a filtered listing still gives no fit, report what remains unverified.
- Omit it to list everything the filters keep.
