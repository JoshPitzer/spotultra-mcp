# limit

Most items in the reply. No default: without it every match returns, often hundreds.

```json
{"query":"refresh dataset","limit":10}
{"provider":"onelake","effect":"write","limit":1}
```

- Word and filter searches: set it, e.g. 10 to pick from, 50 to collect a whole area.
- Path searches usually match one operation and need none. Generic OneLake paths can match dozens; set it there.
- Count only: `limit:1`, then read `total` (includes retired, excludes `deprecated_matches`).
- More than fit: page with `offset`.
