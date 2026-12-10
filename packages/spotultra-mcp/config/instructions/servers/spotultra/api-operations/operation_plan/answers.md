# answers

Map of ref → one answer form. Resend all answers on every call; nothing is stored.

```json
{"answers":{
  "g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}},
  "g1/body:description":{"value":"Archived"}}}
```

Refs: `questions[].ref`, `read_conditions[].ref`, or `g<N>/<member>` for any member under `inputs` or `optional`.
Answer optional inputs the person's words cover; `questions` lists only required ones.
Inputs in state `supplied_by_step` need no answer.

## match — one named record

Keys: members in `answer_forms.match`, `match_also` or `narrow_by`. The key differs by API (`displayName`, `name`).
Whole value; case and outer spaces ignored. Looked up inside the parent record answered for the same step.
```json
{"match":{"displayName":"Silver","type":"Lakehouse"}}
```
Several fits stop the run and list candidates (answer them with `token`). For two or more named records use `set` with `any_of` (`each` only where offered).

## id — one record by ID

For an input the plan looks up from a list. An ID for an input with no lookup (`kind: gap`) is a `value`.
```json
{"id":"7c1e0b8a-..."}
```

## set — many records

Where `answer_forms` has `set` (or `set_of_files`). Later operations run once per record.
```json
{"set":"all"}
{"set":{"where":{"displayName":{"ends_with":"_old"},"type":{"any_of":["Report","Dashboard"]}}}}
{"set":{"folder":"exports"}}
{"set":{"files":["a.json","b.json"]}}
```
### set.where
Members from `lists[answer_forms.set.conditions_in].conditions`, with that condition's `operators`.
- Bare value: equals, case ignored. `{"displayName":"Sales"}`
- Several values: `{"any_of":[...]}`, `{"none_of":[...]}`
- Text fragment: `{"contains":"x"}`, `{"starts_with":"x"}`, `{"ends_with":"x"}`
- Missing / present: `{"absent":true}`, `{"present":true}`
- Siblings are AND; OR: `{"$or":[{...},{...}]}`
- Child list (member is an operation ID): `{"fabric/410":{"where":{"displayName":"Gold"}}}`, `{"fabric/410":{"none":true}}`. Use `expand` first to see that list's conditions.
- Dates, numbers, counts: see `condition_forms` in the reply.

`folder` / `files`: paths relative to `files_to_send` (from `spotultra_status`); one request per file.

## each — a list of records in one input, or a written list

Only where `answer_forms` has `each` (an input that holds several IDs at once). Several named records on any other input: `{"set":{"where":{"displayName":{"any_of":["A","B"]}}}}`.
```json
{"each":[{"id":"a1"},{"match":{"displayName":"B"}}]}
```
For a ref under `written_lists`: one object per element with the listed members; `{"file":"<path>"}` for a file member.
```json
{"each":[{"<member>":"x","<file member>":{"file":"x.json"}},{"<member>":"y","<file member>":{"file":"y.json"}}]}
```

## same_as — same record(s) as another input
```json
{"same_as":"g1/path_parameters:workspaceId"}
```
Use a ref in `answer_forms.same_as`; for an input with no question, any input reading the same list.

## value — the value itself

Text, number, boolean, object, or an allowed value from `answer_forms`/`optional` `values`. Also how two sets pair up when the plan asks (`"all_combinations"` or pairs).
```json
{"value":"Quarterly sales"}
{"value":true}
{"value":"Viewer"}
```

## file — content from a file
```json
{"file":"definition.json"}
```
Path relative to `files_to_send`. Where `answer_forms` has `file`.

## branch — pick one shape of the request

Ref `g<N>/choice:<member>`. Name or value of an entry in `answer_forms.branch`. Answer that entry's members in the same call.
```json
{"g1/choice:body:principal":{"branch":"User"},
 "g1/body:principal.id":{"value":"<object id>"}}
```

## from_record — copy a member of each record in a set

Where `answer_forms` has `from_record`. `set` and `member` come from it (`outer`/`ancestors` for nested sets). Copied unchanged.
```json
{"from_record":{"set":"g1/path_parameters:itemId","member":"displayName"}}
```

## token — candidate chosen after operation_run stopped
```json
{"token":"<token from the run reply>"}
```
Send on that run: `operation_run {"run_id":"...","answers":{"<ref>":{"token":"..."}}}`.
