Fields to return for each item. Use it to keep replies small so more items fit.

```json
{"select":["id","displayName"]}
{"select":["owners[].name"]}
{"select":["response:value[].owners[].name"]}
{"select":["owners"]}
```
- Short names resolve inside the list; full `response:` paths work too.
- Use `[]` to go into a nested list. A parent such as `owners` returns all of its children.
- Up to 64 names. Omit select for every field.
- An unknown name is refused with `selectable`, the list of every valid path. Sending a made-up name is a quick way to see the field paths:
```json
{"result":"<result>","select":["?"],"max_items":1}
```
