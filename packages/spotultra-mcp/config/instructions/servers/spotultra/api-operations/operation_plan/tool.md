Plans REST operations for `operation_run`. Planning sends nothing and keeps nothing between calls.

## Calls

1. Send the goal: `{"goal":{"operations":["fabric/567"]}}`, IDs from `operation_search` in the order they run for each record. List only the job's operations: the lookups that turn names into IDs are added. List an earlier operation only when its output is part of the job (read a definition, then create from it); the later input is filled from it. Several writes that do not need each other's results may share one goal: they are confirmed together, and each is sent only if those before it completed, so writes that must not block each other go in separate runs.
2. Answer every `questions` ref, and each `optional` ref the person's words cover.
3. Send the identical `goal` and those `answers` to `operation_run`, not here again: a plan that is ready starts, and one that is not sends nothing and returns `plan_not_runnable` with the open questions as this reply shows them. Call here again only to see refs an answer opens before you can answer them.
4. For a read, give `operation_run` `select` with the fields the person asked about, e.g. `"select":["<member>"]`: the names are the members listed under the list's `conditions` in this reply. Without `select` every field of every record is returned.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}}
```

## Refs

`g<N>/<member>`: N is the operation's position in `goal`, the member as the reply shows it (`path_parameters:workspaceId`), never an `operation_call` key (`path:workspaceId`). Copy refs from the reply.

## Reply

Tables are `{"columns":[...],"rows":[...]}`, `null` where a row has no value. A field few rows have is instead an object in the table, keyed by the row's `member` in `lists`, its `branch` in `branch` and its `ref` elsewhere; where rows share that key, the field stays a column.

- `questions` rows `[ref, form]`: required inputs still open. Answer every ref in its form, except one whose form has `default_when`. `ask`, where present, says what the person must decide.
- `forms[key]`: what a ref takes. Its keys are the answers below that it accepts, with their details; give exactly one.
- `values[key]`: allowed values. `lists[key]`: a list's conditions (parameter `lists`).
- `optional` rows `[ref, form]`: answer those the person's words cover (a name, a setting).
- `runnable: true`: call `operation_run`.

Only when present:

| Key | Do |
|---|---|
| `if_omitted`, keyed by ref | What the service does when that optional ref is left out: applies `value`, takes the value of the `from` ref, or `effect`. Leave the ref out when that meets the request; answer it otherwise. For an optional ref not listed, the plan has no verified statement of what happens when it is left out. |
| `read_as` rows `[ref, value, word]` | A value read from the person's word: tell the person when it is not plainly what they said. |
| `unchecked` rows `[ref, value, lists]` | A value naming an existing thing, used unchecked. With `lists`, the person named the record: answer `match`. Otherwise confirm the value with the person. |
| `without_content` | These refs are sent without content: tell the person; answer one if their words name the content or a file. |
| `conditions_read_as` | Tell the person how their conditions were read. |
| `read_conditions` rows `[ref, list]` | Optional: `{"set":{"where":{...}}}` on that ref keeps only matching records. |
| `written_lists` rows `[ref, members]` | Body lists the person writes: answer with `each`. |
| `blocked` rows `[ref, reason]` | No answer can fill these: the plan cannot run; tell the person why. |
| `unused_answers` | Answers not used; nothing to do. |

## Forms

- `match` `[members]`: a record the person named, by those members; whole value, case and outer spaces ignored. Use it even when you hold the ID. `{"match":{"displayName":"Sales"}}`
  - `match_also`: more members `match` may state, by kind: a date as `YYYY-MM-DD` (that day, UTC) or a date-time, a number as a number, a `fixed_values` member as the person's word.
  - `narrow_by` `{member: values key}`: `{"match":{"<member>":"<name>","<narrow_by member>":"<value>"}}`.
- `match_by_list` `{list: [members]}`: name the record by members of one of these lists; it is looked up in each list that has every member stated. `{"match":{"<member>":"<value>","<another member>":"<value>"}}`. Use it, not `value`, when the person named the record. An ID or token that fits several lists is asked at `<ref>/list:`: answer `branch`.
- `id`: an ID the person gave. `{"id":"<id>"}`
- `set` (a list key): many records; later operations repeat for each. `{"set":"all"}`, or by conditions (parameter `lists`): `{"set":{"where":{"displayName":{"starts_with":"Test"}}}}`
- `same_as`: the record(s) of another ref whose form has the same `set`. `{"same_as":"g1/path_parameters:workspaceId"}`
- `value`: text, a number, a boolean or an object, as the person states it. `{"value":"Quarterly sales"}`
  - `format` `onelake-item-path`: a path under the item's root, beneath `Files`, `Tables` or a user folder, e.g. `Files/raw/sales.csv`.
  - `default_when` (a ref): once that ref is answered with `match`, leave this one unanswered; the run fills it and shows it at confirmation. Answer `value` only where the person states it.
- `values` (a values key): answer `value` with one of them, or with the person's word for one.
- `branch` (a choice), rows `[branch, members, optional, forms]`: answer `{"branch":"<branch>"}` and, in the same call, every member not under `optional`. A member's ref is `g<N>/` + `under` + member, with `{branch}` replaced by the branch: `g<N>/<under, with the branch in place of {branch}><member>`. `forms` gives a member's form; answer the others with `value`, and the next reply asks about any that need more.
- `token`: a candidate an `operation_run` reply listed, on that run.
- `from_record` rows `{set, members}`, on a ref that takes an ID: the ID is read from a member of the record another ref names. Copy a row's `set` and one of its `members`, and answer the `set` ref too. `{"from_record":{"set":"<set>","member":"<member>"}}`
- `each`, `file`, `set_of_files`, `from_record`, `default_elements`, `one_of`, `accepts`: parameter `answers`.

## Errors

- `answer_ref_unknown`: `error.ref` is not in this plan; `valid_refs` rows `[ref, form]` are, a `null` form where the ref is already answered. An answer can open refs (a lookup's own inputs, a branch's members): plan with the answers that hold to see them.
- `answer_form_invalid`: the answer to `error.ref` (to its condition `error.member`, where named) does not fit; `error.message` says what it takes.
- Other errors name what to fix.
