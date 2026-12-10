# expand

Shows a child list's own conditions. In `lists`, a `child_list` condition shows only a count until expanded. A child list offers only some of its records' fields, so expand before writing its `where`, unless an earlier reply already showed them.

```json
{"goal":{"operations":["fabric/567"]},
 "answers":{},
 "expand":[{"list":"fabric/106","child":"fabric/657"}]}
```

- `list`: key under `lists` that holds the child_list condition.
- `child`: that condition's `member` (an operation ID).
- Up to 64 entries. Send with the same goal and answers; the plan is unchanged.
- The expanded entry appears under `lists`, in full: conditions, operators, values.
- Not needed for `{"none":true}`.

If the person's condition is not among the expanded conditions, the list cannot filter on it: ask the person.
