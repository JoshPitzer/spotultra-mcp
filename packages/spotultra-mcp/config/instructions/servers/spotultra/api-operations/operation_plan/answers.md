Answers by ref: each ref maps to exactly one form. Resend all answers on every call; nothing is stored.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}}
```

- Refs: `questions[].ref`, `read_conditions[].ref`, or `g<N>/<member>` for any member under `inputs` or `optional`, or a member of `answer_forms.branch[].members`. Copy them from the reply.
- `questions` lists only required inputs: also answer the optional ones the person's words cover (a new name, a description, a setting).
- Inputs in state `supplied_by_step` need no answer.

## Forms

`match`: one record named by the person. Keys from `answer_forms.match`, `match_also` or `narrow_by`; they differ by API (`displayName` in Fabric, `name` in Power BI). Whole value; case and outer spaces ignored. Several fits come back from the run as candidates to pick from.
```json
{"match":{"displayName":"Silver","type":"Lakehouse"}}
```

`id`: one record by an ID the person gave. A record the person named takes `match`, even when you hold its ID. An ID for an input with `kind: gap` is a `value`.
```json
{"id":"<workspace id>"}
```

`set`: many records; later operations repeat for each. Conditions from `lists[answer_forms.set.conditions_in].conditions` (send `"lists": true` to see them), forms named in `condition_forms`, defined under Condition forms in the `operation_plan` tool instructions.
```json
{"set":"all"}
{"set":{"where":{"displayName":{"starts_with":"Test"},"type":{"any_of":["Report","Dashboard"]}}}}
{"set":{"where":{"fabric/410":{"none":true}}}}
```
- A bare value means equals, case ignored. Siblings are AND; `$or` for OR.
- A member that is an operation ID is a child list: `{"where":{...}}` or `{"none":true}`. Use `expand` first to see its conditions.
- Where `answer_forms` has `set_of_files`: `{"set":{"folder":"exports"}}` or `{"set":{"files":["a.json","b.json"]}}`, paths in `files_to_send`, one request per file.

`each`: only where `answer_forms` has `each` (an input that holds several IDs), or for a list under `written_lists`: one object per element, `{"file":"<path>"}` for a file member.
```json
{"each":[{"id":"<id>"},{"match":{"displayName":"B"}}]}
{"each":[{"path":"notebook-content.ipynb","payload":{"file":"loader.ipynb"},"payloadType":"InlineBase64"}]}
```

`same_as`: the same record(s) as another input.
```json
{"same_as":"g1/path_parameters:workspaceId"}
```

`value`: text, number, boolean, object, or an allowed value (case ignored).
```json
{"value":"Quarterly sales"}
```

`file`: content from a file in `files_to_send`, where `answer_forms` has `file`.
```json
{"file":"definition.json"}
```

`branch`: for a `g<N>/choice:<member>` ref, one entry of `answer_forms.branch`. Answer that entry's members in the same call. An entry's `member_forms` gives, for each required member looked up in a list, the `ask` and `answer_forms` its own question would show. When a member's `answer_forms` equal those of a member shown earlier in the same question, its entry gives `answer_forms_as` with that member in their place. That member may be the same one, shown for an earlier branch.
```json
{"g1/choice:body:principal":{"branch":"User"},"g1/body:principal.id":{"match":{"userPrincipalName":"<sign-in name>"}}}
```

`from_record`: per record of a set, copy one of its members. `set` and `member` from `answer_forms.from_record`.
```json
{"g1/body:description":{"from_record":{"set":"g1/path_parameters:notebookId","member":"displayName"}}}
```

`token`: a candidate an `operation_run` reply listed; send it on that run.

## Other keys in `answer_forms`

- `match_by_list`: the lists a `match` can name the record in, each with the members a match may state. A match whose members only one list has is looked up there; one that fits several lists is asked about.
```json
{"match":{"name":"customer","schema_name":"dbo"}}
```
- `existing`: the value names a thing that already exists, of the kind given (`onelake-path`). A `value` is sent as stated and listed under `unchecked`; where `match` or `match_by_list` is offered, name the record instead.
- `default`: once the input named in `says` is answered with `match` in the list named there, the plan fills this input by default: leave it unanswered then. The run reads `list`, takes the record whose identity is the value of `identity_from`, and joins `parts` with `separator`. Answer with `value` only where the person states the value. Where `default` lists `elements`, only those elements of the list are filled by default: answer with `value` as a list, `null` at each of them and the person's value at every other element.
- `form`: the shape a `value` must take. `evidence` quotes the source; `named` is a known format, such as `onelake-item-path`: a path under the item's root, beneath `Files`, `Tables` or a user-created folder, for example `Files/raw/sales.csv`.

## Errors

- `answer_ref_unknown`: `details.valid_refs` lists this plan's refs and their forms.
- `answer_form_invalid`: the message names the forms or members that ref accepts.
