Keeps one API: `fabric`, `power-bi`, `onelake`, `kusto` or `microsoft-graph`.

```json
{"provider":"power-bi"}
{"provider":"onelake","effect":"write"}
```

- Case, spaces and separators are ignored (`Power BI` works). An unknown value returns an empty tree.
- Omit it to see every provider: a large reply.
