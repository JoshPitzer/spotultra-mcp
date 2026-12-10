Keeps one area: an `areas[].id` from an earlier reply. Works without `domain`.

```json
{"area":"report-export"}
{"provider":"fabric","domain":"spark","area":"custom-pools"}
```

- Case, spaces and separators are ignored; plurals are not. A wrong value returns an empty tree.
- One area id can sit in two domains (`custom-pools` is under `capacities` and `spark`): add `domain` to keep one.
