Keeps only items holding this text in any field. Use it when you don't know which field holds the text.

```json
{"result":"<result>","search":"finance","select":["id","displayName"]}
{"result":"<result>","search":"finance","where":[{"path":"response:value[].type","equals":"Workspace"}]}
```

- Literal text, any case, in every field of the item, nested and unselected fields included.
- In a text file: the lines that hold the text, each with its `offset`.
- With `where`, an item must match both.
- To test one field, use `where`.
