Plans REST operations for `operation_run`. Planning sends nothing and keeps nothing between calls.

The server's instructions state the call order, the ref format, the reply's `questions`, `optional`, `forms`, `values`, `record_sources`, `written_lists` and `runnable`, and the forms `match`, `value`, `branch`, `from_record`, `set`, `returned`, `each` and `file`. Read them with `spotultra_search`:
`{"mode":"servers","server_id":"spotultra/api-operations"}`
This page adds only what they leave out.

## Calls

- List an earlier operation in `goal` only when its output is part of the job (read a definition, then create from it); the later input is filled from it.
- The writes of one goal are confirmed together, also those that take what an earlier step returns. Each is sent only if those before it completed.
- `operation_run` on a plan that is not ready sends nothing and returns `plan_not_runnable` with the open questions as this reply shows them. Call here again only to see refs an answer opens before you can answer them.

## Refs

The member is as the reply shows it (`path_parameters:workspaceId`), never an `operation_call` key (`path:workspaceId`).

## Reply

A table has `null` where a row has no value. A field few rows have is instead an object in the table, keyed by the row's `member` in `lists`, its `branch` in `branch` and its `ref` elsewhere; where rows share that key, the field stays a column.

- `questions`: leave a ref unanswered when its form has `default_when`. `ask`, where present, says what the person must decide.
- `operators[key]`: the operators a condition takes. `lists[key]`: a list's conditions (parameter `lists`).

Only when present:

| Key | Do |
|---|---|
| `if_omitted`, keyed by ref | What the service does when that optional ref is left out: applies `value`, takes the value of the `from` ref, or `effect`. Leave the ref out when that meets the request; answer it otherwise. For an optional ref not listed, the plan has no verified statement of what happens when it is left out. |
| `refused`, keyed by ref | Values the service refuses for that ref, each with what to do instead. |
| `by_job` `{ref: {jobType: form}}` | For these job types give the parameters of a run or a schedule there, in that form, never in the list `parameters`. |
| `at_most_one` `[[refs]]` | Answer refs under at most one of each list. |
| `read_as` rows `[ref, value, word]` | A value read from the person's word, a file's path or content given as an object (`JSON`, by path, or by list for several): tell the person when it is not plainly what they said. |
| `unchecked` rows `[ref, value, lists]` | A value naming an existing thing, used unchecked. With `lists`, the person named the record: answer `match`. Otherwise confirm the value with the person. |
| `without_content` | These refs are sent without content: tell the person; answer one if their words name the content or a file. |
| `conditions_read_as` | Tell the person how their conditions were read. |
| `read_conditions` rows `[ref, list]` | Optional: `"g1/list":{"set":{"where":{"displayName":"Sales"}}}` keeps only matching records. The ref of a single list is `g1/list`, whatever the list is called; an operation that returns several lists has one for each (`g1/list:<name>`); send `lists: true` to see their conditions. A run then returns only the lists you answer; `{"set":"all"}` asks for one whole. |
| `blocked` rows `[ref, reason]` | No answer can fill these: the plan cannot run; tell the person why. |
| `unused_answers` | Answers not used; nothing to do. |

## Forms

- `match`: the whole value is compared; case and outer spaces are ignored.
  - `match_also`: more members `match` may state, by kind: a date as `YYYY-MM-DD` (that day, UTC) or a date-time, a number as a number, a `fixed_values` member by the value's own name (`lists: true` shows the values).
  - `narrow_by` `{member: values key}`: `{"match":{"<member>":"<name>","<narrow_by member>":"<value>"}}`.
- `match_by_list` `{list: [members]}`: name the record by members of one of these lists; it is looked up in each list that has every member stated. `{"match":{"<member>":"<value>","<another member>":"<value>"}}`. Use it, not `value`, when the person named the record. An ID or token that fits several lists is asked at `<ref>/list:`: answer `branch`.
- `id`: an ID the person gave. `{"id":"<id>"}`
- `set` by conditions: parameter `lists`.
- `same_as`: the record(s) of another ref whose form has the same `set`. `{"same_as":"g1/path_parameters:workspaceId"}`
- `value`:
  - `format` `onelake-item-path`: a path under the item's root, beneath `Files`, `Tables` or a user folder, e.g. `Files/raw/sales.csv`.
  - `default_when` (a ref): once that ref is answered with `match`, leave this one unanswered; the run fills it and shows it at confirmation. Answer `value` only where the person states it.
- `values` (a values key): answer `value` with one of them; any other word is asked about.
  - `alone`: with one of these values, answer no other ref beside it in its object.
- `branch`: `forms` gives a member's form; answer the others with `value`, and the next reply asks about any that need more.
- `token`: a candidate an `operation_run` reply listed, on that run.
- `file` paths, `set_of_files`, `default_elements`, `one_of`, `accepts`: parameter `answers`.

## Errors

- `answers_refused`: nothing was planned. `error.message` says what is wrong with each refused answer, by ref, and `error.refused_answers` adds what it may use instead. An answer it does not name was fine: send it again with the corrected ones and the answers to `questions`, all in one call. For a ref that is not in the plan, `valid_refs` rows `[ref, form]` list the other refs it has, with a `null` form where the ref is already answered. An answer can open refs (a lookup's own inputs, a branch's members): plan with the answers that hold to see them.
- Other errors name what to fix.
