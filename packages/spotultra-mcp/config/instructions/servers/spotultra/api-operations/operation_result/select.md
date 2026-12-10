Fields to return for each item, up to 64. Omit for every field.

```json
{"result":"<result>","select":["id","displayName"]}
{"result":"<result>","select":["displayName","tags[].displayName"]}
```

- Short names resolve inside the list; full `response:` paths work too. `[]` goes into a nested list; a parent such as `tags` returns all its children.
- Error `path_not_selectable`: nothing was read; choose from the reply's `selectable`, which lists every valid path.
