Adds `lists` to the reply: the conditions a `set` `where` may use, keyed by each `answer_forms.set.conditions_in`, with `condition_forms`.

```json
{"goal":{"operations":["fabric/567"]},"lists":true}
```

- Send it with the same `goal` and `answers` when the person means records by conditions ("every report whose name starts with Test"). The plan does not change.
- A record the person named needs `match`, not `lists`.
- Without it, a reply shows only the lists of `read_conditions`, of `expand`, and of a `set` answer whose list another question still offers.
