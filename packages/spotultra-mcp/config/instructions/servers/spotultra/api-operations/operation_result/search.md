Keeps only the list items that contain this text in any field. Use it when you don't know which field holds the text.

```json
{"search":"finance"}
{"search":"finance","where":[{"path":"response:value[].state","equals":"Active"}]}
```
- Literal text in any case. It looks in every field, nested and unselected fields included.
- Combined with where, an item must match both.
- To test one field, or to get an exact match, use where.
