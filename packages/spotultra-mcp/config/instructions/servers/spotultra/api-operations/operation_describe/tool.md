Returns everything about one operation: its catalog record, full request and response contract, deprecated fields and values, and the same `form` `operation_form` returns.

Use it when you need more than the inputs: the response shape, deprecations, or a retired operation's replacement. For the inputs alone use `operation_form`: describe replies can exceed 80 KB.

```json
{"id":"fabric/567"}
```

## Parameters

| Parameter | Use it when | Example |
|---|---|---|
| `id` | Required: the operation from `operation_search`, or a `replaced_by[].id`. | `"fabric/567"` |

## Reply → next call

| Reply shows | Do |
|---|---|
| `form` | The same as `operation_form`: key `operation_call` `input` by `form.slots[].key`. |
| `description` | What the operation does and its limits. |
| `contract.response` | The full response shape; `always_present: false` means a field can be missing. |
| `deprecated` | The operation is going away: use `deprecated.replaced_by[].id`. |
| `deprecated_values` | Allowed values to avoid, keyed by `enum_ref`. |
| `retired` and no `form` | The operation no longer exists: describe the `retired.replaced_by[].id` that fits the task. |

Error `operation_not_found`: no such id.
