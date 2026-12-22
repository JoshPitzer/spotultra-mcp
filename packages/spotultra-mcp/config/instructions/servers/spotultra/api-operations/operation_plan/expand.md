Shows a child list's own conditions. In `lists`, a `child_list` condition shows only a count until expanded.

```json
{"goal":{"operations":["GET /v1/workspaces/{}/reports"]},"expand":[{"list":"<key under lists>","child":"<child_list member>"}]}
```

- `list`: the key under `lists` that holds the `child_list` condition. `child`: that condition's `member`, an operation ID.
- Send it with the same `goal` and `answers`; the plan does not change. Up to 64 entries.
- Expand before writing a child list's `where`: it offers only some of its records' fields. Not needed for `{"none":true}`.
- The person's condition is not among the expanded ones: the list cannot filter on it; ask the person.
