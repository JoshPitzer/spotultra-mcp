Number of matches to skip, for the next page. Default 0.

```json
{"dimensions":[<action>,<resource>,<part>,<parent>,<scope>,<selection>,<access>],"limit":10,"offset":10}
```

- Use the reply's `next_offset`; none, or `null`, means no more matches.
- Resend the same `dimensions` and filters.
- An offset past the last match returns no items.
