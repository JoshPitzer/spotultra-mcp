Most items in the reply. No default: without it every match returns, often hundreds.

```json
{"query":"refresh dataset","limit":10}
{"area":"paginated-reports","limit":50}
```

- Word and filter searches: always set it, e.g. 10 to choose from, 50 to collect an area.
- A path search usually matches one operation and needs none; OneLake paths can match dozens.
- `deprecated_matches` is not cut by `limit`.
- More matches than fit: page with `offset`.
