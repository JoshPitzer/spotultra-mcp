Keeps one HTTP verb: `GET`, `POST`, `PUT`, `PATCH`, `DELETE` or `HEAD`. Case is ignored.

```json
{"area":"report-export","method":"POST"}
{"provider":"fabric","method":"DELETE"}
```

- The verb does not say whether an operation changes data: some POSTs only read. Use `effect` for that.
- An unknown value returns an empty tree.
