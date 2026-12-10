# operation_form

Returns everything needed to write one `operation_call`: its input keys, which are required, allowed values, response paths, and where to get each ID. Read-only.

Use it after `operation_search` gives an id and before that operation's first `operation_call`. Skip it when `operation_describe` already returned the same form (its `form` key).

```json
{"id":"fabric/567"}
```

## Reply → next call

Reply excerpt (`fabric/567`, list reports):

```json
{
  "method": "GET", "effect": "read",
  "slots": [
    {"key": "path:workspaceId", "required": true, "descriptor": {"type": "string", "format": "uuid"}},
    {"key": "query:recursive", "required": false, "descriptor": {"type": "boolean"}}
  ],
  "selectable_response_paths": ["response:value[].id", "response:value[].displayName"],
  "value_sources": {"members": [
    {"member": "path_parameters:workspaceId", "kind": "identity",
     "source": {"operation": "fabric/106", "identity": "response:value[].id", "match_on": ["response:value[].displayName"]}}
  ]}
}
```

The `operation_call` it leads to:

```json
{"id": "fabric/567", "input": {"path:workspaceId": "<id>"}, "select": ["response:value[].displayName"]}
```

| Reply field | Use |
|---|---|
| `slots[].key` | Keys of `input`, exactly as written: `path:x`, `query:$top`, `body:a.b.c` (dotted = nested body field). |
| `slots[].required` | Send every required key. `required_when_body_sent: true`: required only if any body key is sent. |
| `slots[].descriptor` | `type`, `format`, `minimum`, `max_length`, `pattern`. `permitted_values` (+ `values_closed: true`) = the only values accepted. `items.members` = fields of each array element. |
| `slots[].server_owned` | Set by the server (`descriptor.fixedValue`); leave it out of `input`. |
| `member_groups` | `{"members":["definition","creationPayload"],"choose":"exactly_one"}`: send keys under exactly one of these body members. |
| `required_wrappers` | `{"path":"principal","when":"always"}`: that body object must be present. `"when":"parent_present"`: required once its parent object is sent. |
| `selectable_response_paths` | Values for `operation_call` `select` and `match.path`. Empty = response has no body to select from. |
| `response_variants` | Per status. `lifecycle.kind` other than `terminal` (e.g. `fabric_core_lro` on 202) = long-running; its result arrives later through `operation_call`. |
| `file_downloads` | Non-empty = the response is a file, not JSON fields. |
| `response_limits` | Reply defaults and caps for `operation_call`: `defaultMaxItems` 20, `maxMaxItems` 100, `defaultMaxBytes`, `maxSelectPaths`. |
| `secret_inputs` | Inputs that can hold a secret. Send no secret; follow its `instruction`. |
| `deprecated` | Operation retires; it names the replacement. |

## value_sources: where each input's value comes from

`members[].member` names an input: `path_parameters:x` = slot `path:x`, `query_parameters:x` = `query:x`, `body:x` = `body:x`.

| `kind` | Get the value by |
|---|---|
| `identity` | Call `source.operation` (its own `operation_form` gives its inputs; `source.context` says which of this call's inputs it reuses). Find the record by a `match_on` path; take `source.identity`. Example: `fabric/106`, match `response:value[].displayName` = "Sales", take `response:value[].id`. |
| `fixed_values` | One of `source.values`, or the slot's `descriptor.permitted_values`. `meanings` maps user words to values (`"SemanticModel": ["dataset"]`). |
| `person` | The user's own value (a name, a description). |
| `option` | Your choice from the goal (`$filter`, `$expand`, format). |
| `runtime` | Paging input (`$top`, `$skip`). Send it when the slot is `required`; `operation_call` `match` reads across all pages itself. |
| `same_record` | Copy `source.record_member` from the record chosen for `source.input`. |
| `gap` | No operation lists it; the user states it. `lookup.sources` keyed by a sibling's value (e.g. `principal.type` → `Group` → `microsoft-graph/2`) names a list where one exists. |

`value_sources.choices[]` with `selected_by.member`: the value of that member picks which `branches[].members` apply.

Some replies are large (long `value_sources`); the keys above are what matters for the call.
