# offset

Number of matches to skip. Resend the same `query` and filters.

```json
{"query":"list reports","limit":10,"offset":10}
```

- Next page: use the reply's `next_offset`; `null` means no more.
- Page n at limit k: `offset = (n-1)*k`, e.g. page 3 at limit 4 → `8`.
- Last page: `offset = floor((total-1)/k)*k`.
- Default 0.
