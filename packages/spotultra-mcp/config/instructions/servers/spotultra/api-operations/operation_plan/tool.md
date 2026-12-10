# operation_plan

Plans REST operations for `operation_run`. Read-only and offline: nothing is sent and no records are read.

Use it when the person names records instead of IDs, means many records, or the job takes several operations. For one operation whose IDs you already have, use `operation_call`.

## Loop

1. `{"goal":{"operations":["fabric/567"]}}` — operation IDs from `operation_search`, in run order.
2. Answer the reply by ref, then call again with the same `goal` and **all** answers (nothing is stored).
3. Repeat until `runnable: true`, `questions: []`, and every detail the person gave is in `answers`.
4. Call `operation_run` with the same `goal` and `answers`.

Send the goal alone first: the reply shows every ref (required ones under `questions`, the rest under `inputs` and `optional`). Do not guess refs: a parameter's section (path, query, body) is not visible before that reply. Later calls can answer everything at once.

## Reply

| Field | Use |
|---|---|
| `runnable` | `true`: ready for `operation_run`. |
| `questions[]` | `ref`, `ask`, `answer_forms` (the forms this ref accepts and their members). Required inputs still open. |
| `inputs` | Every input with `member`, `kind`, `state`. Members in state `awaiting_choice` take answers too. |
| `optional` | Inputs never asked about, with the forms they take (e.g. `match`). Answer the ones the person's words cover: a new name, a description, a flag, a folder. Ref: `g<N>/<member>`. |
| `read_conditions` | `g<N>/list`: filter the records a read returns, `{"set":{"where":{...}}}`. Optional. |
| `lists` | Per list (keyed by its operation ID): `conditions` for `set.where`, each with `operators` and allowed `values`. |
| `condition_forms` | Exact syntax of each condition form. |
| `proposed` | Inputs filled from another step (`supplied_by_step`). No answer needed. |
| `written_lists` | Body lists the person writes; answer with `each`. |
| `without_content`, `conditions_read_as` | Tell the person before running. |
| `blocked` | Inputs the plan cannot fill. |

## Refs

`g<N>/<member>`: N is the goal position (g1, g2, …). Member as shown in `inputs`/`optional`:
`path_parameters:workspaceId`, `query_parameters:recursive`, `body:displayName`, `body:target.path`.
Also `g<N>/choice:<member>` (pick a branch) and `g<N>/list` (read filter). Copy refs from the reply.

## Answer forms (exactly one per ref)

| Form | When | Example |
|---|---|---|
| `match` | One record named by the person; keys from `answer_forms.match`, `match_also` or `narrow_by`, together in one object | `{"match":{"displayName":"Sales"}}`, `{"match":{"displayName":"Q4","type":"Notebook"}}` |
| `id` | One record the plan would look up, when you have its ID. An ID for an input with no lookup (`kind: gap`) takes `value` | `{"id":"<uuid>"}` |
| `set` | Many records, including several named ones. Repeats later operations per record (`repeats_goal`); where `answer_forms.set` has `fills_list`, fills that one list instead, up to `max_items_per_request` per request | `{"set":"all"}`, `{"set":{"where":{"type":"Report","displayName":{"any_of":["A","B"]}}}}` |
| `each` | Only where `answer_forms` has `each` (an input that holds a list of IDs): each named record must be found | `{"each":[{"id":"a"},{"match":{"displayName":"B"}}]}` |
| `same_as` | Same record(s) as another input | `{"same_as":"g1/path_parameters:workspaceId"}` |
| `value` | Text, number, flag or allowed value | `{"value":"Quarterly"}`, `{"value":true}` |
| `file` | Content from a file in `files_to_send` | `{"file":"definition.json"}` |
| `branch` | `choice:` ref: pick one shape of the request; also sets the member that selects it. Answer that shape's members (see `inputs`) in the same call | `{"branch":"<name in answer_forms.branch>"}` |
| `from_record` | Per record of a set, copy one of its members | `{"from_record":{"set":"<set ref>","member":"displayName"}}` |
| `token` | After `operation_run` lists candidates | `{"token":"<token>"}` |

## Examples

Named record:
```json
{"goal":{"operations":["fabric/567"]},
 "answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}}
```

Every matching record (later operations repeat once per record):
```json
{"g1/path_parameters:workspaceId":{"set":{"where":{"displayName":{"starts_with":"Test"}}}}}
```

Branch and its members in one call:
```json
{"g1/choice:body:target":{"branch":"<name>"},
 "g1/body:target.<name>.<field>":{"value":"..."}}
```

Records that have, or lack, records in a child list:
```json
{"g1/path_parameters:workspaceId":{"set":{"where":{"<child operation id>":{"where":{"<member>":"<value>"}}}}}}
{"g1/path_parameters:workspaceId":{"set":{"where":{"<child operation id>":{"none":true}}}}}
```

Several operations: list each in run order; inputs one needs from another are filled for you (`proposed`).
```json
{"goal":{"operations":["<read operation>","<write operation>"]}}
```

## Errors

A refused answer (`answer_form_invalid`) names the forms or members that ref accepts. Fix that answer and resend everything.
