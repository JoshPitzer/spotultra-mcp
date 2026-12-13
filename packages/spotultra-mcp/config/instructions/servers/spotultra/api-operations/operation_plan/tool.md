Plans REST operations for `operation_run`. Planning sends nothing.

**Plan before you look anything up**, as the server instructions say: the run finds and checks every named record.

Use it when the person names records instead of giving IDs, means many records, or the job needs several operations. For one operation whose input values you have, use `operation_call`.

## Steps

1. Send the goal alone: `{"goal":{"operations":["fabric/567"]}}`, operation IDs from `operation_search` in run order. The reply shows every ref.
2. Answer by ref and call again with the same `goal` and all answers: nothing is stored between calls.
3. Repeat until `runnable: true`, `questions` is empty and every detail the person gave is answered.
4. Call `operation_run` with the same `goal` and `answers`.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}}
```

## Parameters

Required: `goal`.

| Parameter | Use it when | Example |
|---|---|---|
| `goal` | Always, identical on every call and on `operation_run`. | `{"operations":["fabric/567"]}` |
| `answers` | Answering refs from a reply: ref → exactly one answer form (`match`, `id`, `set`, `each`, `same_as`, `value`, `file`, `branch`, `from_record`, `token`). | `{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}` |
| `expand` | Seeing a child list's own conditions before writing a `where` on it. | `[{"list":"fabric/106","child":"fabric/410"}]` |
| `lists` | The person means records by conditions: shows the conditions each `set` may use. | `true` |

A ref is a `questions[].ref`, a `read_conditions[].ref`, or `g<N>/<member>` for a member under `inputs`, `optional`, an `optional` entry's `members` or a branch's `members`: N is the goal position, the member as the reply shows it (`path_parameters:workspaceId`, `body:displayName`), never an `operation_call` slot key (`path:workspaceId`). Copy refs from the reply.

## Reply → next call

| Reply shows | Do |
|---|---|
| `questions[]` | Required inputs still open: answer each `ref` in a form its `answer_forms` lists. Each form and key is defined in this tool's `answers` instructions (`"parameter":["answers"]`). |
| `optional` | Answer the inputs the person's words cover: a new name, a description, a setting. An entry with `members` is a choice not yet open: answering its `selected_by` input, its own ref with a `branch` from `branches`, or without `selected_by` any of its members, opens it. |
| `read_conditions` | Optional: `{"set":{"where":{...}}}` on `g<N>/list` keeps only matching records. |
| `lists`, `condition_forms` | The conditions a `set.where` may use and their forms, defined in the `lists` instructions (`"parameter":["lists"]`). |
| `proposed` | Filled from another step: no answer needed. |
| `searched`, `defaulted` | Filled by the run, as each `says` explains: no answer needed. |
| `unused_answers` | Answers dropped, as `says` explains: no answer needed. |
| `unchecked` | Values stated for inputs that name existing things, used as given. Where the person named the record, answer again with `match` as `remedy` says; otherwise confirm the value with the person. |
| `written_lists` | Body lists the person writes: answer with `each`. |
| `without_content`, `conditions_read_as` | Tell the person before running. |
| `blocked` | Inputs the plan cannot fill. |
| `runnable: true` and no `questions` | Call `operation_run`. |
| `code: answer_ref_unknown` | `details.valid_refs` lists this plan's refs and their forms. |
| `code: answer_form_invalid` | The message names the forms or members that ref accepts. |
