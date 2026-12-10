Number of matches to skip, for the next page. Default 0.

```json
{"query":"list reports","limit":10,"offset":10}
```

- Use the reply's `next_offset`; `null` means no more matches.
- Resend the same `query` and filters.
- An offset past the last match returns no items.
