List items in this reply: 1–100, default 20.

```json
{"max_items":5}
{"max_items":100}
```

- Every page is fetched and saved regardless; reply `items.total` counts all items, `items.returned` those shown.
- For the rest: operation_result `{"result":"<result>","offset":<items.returned>}`.
- Small value + reply `items.total` = a cheap count.
