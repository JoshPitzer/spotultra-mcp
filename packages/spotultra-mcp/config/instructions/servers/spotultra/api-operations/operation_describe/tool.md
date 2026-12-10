# operation_describe

Everything about one operation before you call it: all of operation_form (the inputs), plus the response contract, where each input's value comes from, and any deprecation or retirement.

```json
{"id":"fabric/567"}
```

## When

- You need more than the inputs: the response fields, whether the call finishes at once or runs as a job, deprecated fields or values, or where to get an input's value. Use operation_describe.
- You only need the inputs: use operation_form, which returns the same `form` in a smaller reply.
- You already know the slot keys: go straight to operation_call.

## Read the reply

| Field | Use it for |
|---|---|
| `form.slots[].key` | operation_call `input` keys, e.g. `path:workspaceId`, `query:recursive`, `body:displayName`. |
| `form.slots[].required` | What you must supply. |
| `form.slots[].descriptor` | `type` and `format`; `permitted_values` (a closed list when `values_closed` is true); `instruction`, which says how to fill the slot. |
| `form.selectable_response_paths` | The response paths operation_call `select` accepts. |
| `form.response_variants[].lifecycle` | `terminal`: the answer is in the reply. A job (`accepted_…`, long-running): operation_call follows it to the result by default. |
| `form.value_sources.members[]` | Where an input's value comes from, by `kind`. `identity`: `source.operation` lists valid values, e.g. workspaceId comes from fabric/106 at `response:value[].id`. `fixed_values`: `source.values`. `person`: the user states it. `runtime`: operation_call sets it, e.g. page size. `gap`: no list exists. |
| `form.value_sources.lists[]` | `reach`: what the defaults return. `conditions`: which inputs filter the result. |
| `contract.response.variants[]` | The full response shape. `always_present: false` means the field can be missing. `pagination` is for reference only, because operation_call follows pages itself. |
| `description` | What the operation does, and limits such as formats that only work for some item kinds. |
| `deprecated` | The operation is going away. Use `deprecated.replaced_by[].id`. |
| `deprecated` on a contract member | That response field is going away, with its replacements. |
| `deprecated_values` | Enum values to avoid, keyed by `enum_ref`. |

## Retired ID

The reply has `retired` and no `form`:

```json
{"id":"fabric/659","retired":{"replaced_by":[{"id":"fabric/792","operation":"SQLPools_GetSQLPoolsConfiguration","description":"..."}],"message":"... Use fabric/792 ... instead."}}
```

Describe the `replaced_by[].id` that fits your task, then call that operation.

## Next

```json
{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>","query:recursive":false}}
```

Send this to operation_call. Use the same `id`, and key `input` by `form.slots[].key`.
