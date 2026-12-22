Returns everything about one operation: its catalog record, request and response contract (without what the record or `form` states), deprecated fields and values, and the `form` `operation_form` returns, without what the record and `contract` state, where a slot's `enum_ref` is the key of its `deprecated_values`.

Use it when you need more than the inputs: the response shape, deprecations, or a retired operation's replacement. For the inputs alone use `operation_form`: describe replies can exceed 80 KB.

```json
{"id":"GET /v1/workspaces/{}/reports"}
```

## Parameters

| Parameter | Use it when | Example |
|---|---|---|
| `id` | Required: the method and path, an `id` from `operation_search`, or a `replaced_by[].id`. | `"GET /v1/workspaces/{}/reports"` |

## Reply → next call

| Reply shows | Do |
|---|---|
| `form` | The same as `operation_form`, without what the record and `contract` state: key `operation_call` `input` by the `form.slots` `key` column. |
| `description` | What the operation does and its limits. |
| `contract.response` | The full response shape; `always_present: false` means a field can be missing. |
| `deprecated` | The operation is going away: use `deprecated.replaced_by[].id`. |
| `deprecated_values` | Allowed values to avoid, keyed by `enum_ref`. |
| `retired` and no `form` | The operation no longer exists: describe the `retired.replaced_by[].id` that fits the task. |

Errors: `operation_not_found`: no such operation. `operation_ambiguous`: send the `id` of the one in `operations` that fits. `operation_not_current`: use the replacement `operations` names.
