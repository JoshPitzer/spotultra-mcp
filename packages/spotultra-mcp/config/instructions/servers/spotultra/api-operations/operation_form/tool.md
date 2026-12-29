Returns what one `operation_call` needs: the operation's slot keys, which are required, allowed values, response paths, and where each input's value comes from.

Use it before that operation's first `operation_call`. Skip it when `operation_describe` already returned the same `form`.

```json
{"id":"GET /v1/workspaces/{}/reports"}
```

## Parameters

| Parameter | Use it when | Example |
|---|---|---|
| `id` | Required: the method and path, or an `id` from `operation_search`. | `"GET /v1/workspaces/{}/reports"` |

## Reply → next call

| Reply shows | Do |
|---|---|
| `slots` `key` | The `input` keys of `operation_call`, exactly: `path:workspaceId`, `query:recursive`, `body:definition.parts`. |
| `slots` `required` | Send every required slot. `required_when_body_sent: true`: required once any body slot is sent. |
| `slots` `descriptor` | The value's `type` and `format`; `permitted_values` are the only values accepted when `values_closed` is true. |
| `slots` `server_owned` | Leave it out: the server sets it. |
| `member_groups` | `choose`: send slots under `exactly_one` or `at_most_one` of the listed body members. |
| `required_wrappers` | That body object must be present (`when: always`), or once its parent is sent (`when: parent_present`). |
| `response_variants` `selectable_paths` | Values for `operation_call` `select` and `match.path`. |
| `response_variants` `lifecycle.kind` | `terminal`: the answer comes in the reply. Anything else: long-running work that `operation_call` follows. |
| `file_downloads` | Present: the response is a file. |
| `secret_inputs` | Inputs that can hold a secret: send none; follow its `instruction`. |
| `value_sources.members` | Where each input's value comes from, keyed by member, by `kind`: `identity` (look it up in `source.operation` by a `match_on` path, take `source.identity`), `fixed_values` (one of `source.values`), `person` (the person states it), `option` (your choice), `runtime` (paging), `same_record`, `gap` (no list has it: the person states it). Member `path_parameters:x` is slot `path:x`; a member without `required` has its slot's. An entry with `operations` holds for each of them. Each `operation` named also has the fields under `source_operations[operation]`, and a number in `paging`, `context`, `meanings` or `reason` is a key of `pagings`, `contexts`, `meaning_lists` or `reasons`. |

Errors: `operation_not_found`: no such operation. `operation_ambiguous`: send the `id` of the one in `operations` that fits. `operation_not_current`: use the replacement `operations` names. `operation_retired`: use the id in `error.retired.replaced_by`.
