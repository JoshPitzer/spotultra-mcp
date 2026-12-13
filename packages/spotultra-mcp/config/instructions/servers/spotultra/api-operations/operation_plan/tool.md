Plans REST operations for `operation_run`. Nothing is sent and no records are read.

Use it when the person names records instead of giving IDs, means many records, or the job needs several operations. For one operation whose input values you have, use `operation_call`.

Do not check names by hand first. `operation_run` resolves each name against its list and stops with the chosen records for confirmation before any write; several fits come back as candidates to pick from, not as a failure. Answer a record the person named with `match` even when you hold its ID: the run reads the same lists either way.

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

Refs are `g<N>/<member>`: N is the goal position, the member as `inputs` shows it (`path_parameters:workspaceId`, `body:displayName`), never an `operation_call` slot key (`path:workspaceId`). Copy refs from the reply.

## Reply → next call

| Reply shows | Do |
|---|---|
| `questions[]` | Required inputs still open: answer each `ref` in a form its `answer_forms` lists. Each form and key is defined in this tool's `answers` instructions (`"parameter":["answers"]`). |
| `named_records` | How the run resolves names, as above. |
| `optional` | Answer the inputs the person's words cover: a new name, a description, a setting. |
| `read_conditions` | Optional: `{"set":{"where":{...}}}` on `g<N>/list` keeps only matching records. |
| `lists`, `condition_forms` | The conditions a `set.where` may use, and the names of the forms they take (see Condition forms). Shown with `"lists": true`; without it, only for `read_conditions`, for `expand`, and for a `set` answer whose list another question still offers. |
| `proposed` | Filled from another step: no answer needed. |
| `unchecked` | Values stated for inputs that name existing things, used as given. Where the person named the record, answer again with `match` as `remedy` says; otherwise confirm the value with the person. |
| `defaulted` | Inputs the plan fills by default from a record of `list`, joined from `parts`; the run shows each filled value for confirmation. No answer needed; answer with `value` only where the person states another value. |
| `written_lists` | Body lists the person writes: answer with `each`. |
| `without_content`, `conditions_read_as` | Tell the person before running. |
| `blocked` | Inputs the plan cannot fill. |
| `runnable: true` and no `questions` | Call `operation_run`. |
| `code: answer_ref_unknown` | `details.valid_refs` lists the refs this plan has. |
| `code: answer_form_invalid` | The message names the forms or members that ref accepts. |

## Condition forms

`condition_forms.names` in a reply lists the forms its `lists` take. Each is defined here.

### `expressions`

Use $or with at least two nonempty where branches; ordinary sibling fields are AND. Every scalar field supports $or alone with at least two predicates using its advertised operators; text fields also support all_of. present:true is the inverse of absent:true. $coalesce takes fields in fallback order and one test. Numeric tests accept equal, above, below, at_least, at_most; field operands use {field: path} and require declared compatible comparison metadata. Child lists accept count_where with explicit where, count, optional distinct_by; latest_where requires declared ordering evidence.

### `absent`

Every condition also takes {"<member>": {"absent": true}}: the record has no value for the field (it is missing, null or an empty text). On a field inside a list of the record it means no element has a value, which includes a record whose list is empty or missing. It stands alone: never beside a value, a bound or inside any_of or none_of. Use it for 'has no', 'without', 'not assigned', 'never'. A list read for each record takes none instead, described with it. Every field with absent also supports present:true, its logical inverse, standing alone.

### `several_values`

A condition that lists any_of and none_of under operators also takes several values. {"<member>": {"any_of": ["A", "B"]}} selects a record whose value equals one of them; a record without the field is not selected. {"<member>": {"none_of": ["A"]}} selects a record whose value equals none of them, and a record without the field is selected too. On a field inside a list of the record, any_of means some element has one of the values, and none_of means no element has any of them. each is stated as a single value is, and one condition takes one of the two, not both. For alternatives between fields use record-level $or with at least two nonempty where objects; ordinary sibling fields still apply with AND.

### `fragment`

A condition that lists starts_with, ends_with or contains under operators is text, and also takes a fragment: {"<member>": {"contains": "Test"}} selects a record whose text contains it, {"starts_with": ...} one whose text starts with it and {"ends_with": ...} one whose text ends with it. One key only. A fragment also selects longer texts that hold it, begin with it or end with it. Case and outer spaces are ignored, as for a whole value; there are no wildcards. A record without the field is not selected. A fragment is also taken as an entry of any_of or none_of. A plain value is still compared with the whole text: part of a name selects nothing.

### `bounds`

A condition that lists before and after, or below and above, under operators is a date or a number and is stated with a bound, never a value: {"<member>": {"before": "2026-01-01"}}, {"after": ...}, {"below": 5}, {"above": ...}, or one lower and one upper bound together for a range. Bounds are exclusive for before, after, below and above. Numbers also support equal by itself, at_least and at_most for inclusive endpoints, or one lower and one upper bound. Equal endpoints require both bounds inclusive. A date bound without a time stands for its whole day in UTC: before it is before that day begins, after it is after that day ends. A record without a value meets no bound. {"absent": true} alone selects only the records without a value, and "or_absent": true beside a bound adds them.

### `child_list`

A child_list condition is about another list, read once for each record of this one; list gives that list's operation name, the condition's member is its operation ID, and conditions gives how many conditions that list has. State it as {"<member>": {"where": {...}}} with conditions of that list, as {"<member>": {"none": true}} for a record that has no record in that list at all, or as {"<member>": {"none": {...}}} for a record that has no record meeting those conditions. That list's conditions are not shown here: ask operation_plan for them with expand: [{"list": "<key under lists>", "child": "<member>"}] beside the same goal and answers, which returns this entry in full (each condition with its operators, values and meanings, count_comparisons, distinct_by, ordering and coverage) and leaves the plan unchanged. Expand whenever the person's words do not name one of that list's conditions plainly. operation_describe of that operation also shows fields under value_sources.lists, each with how it is compared, and an answer that names a condition the list does not have is refused with the names it has. With where, a record is selected when at least one record of that list meets all of them, and a record with no records in that list is not selected. With none it is the reverse, and a record whose list could not be read to its end is never taken as having none. The where form never means the latest record. Use count_where with explicit where and numeric count, optional scalar distinct_by, or latest_where with a nonempty where only where the entry shows latest: true. An entry with incomplete is a list that may not hold every record: with complete_below, it is decided only when fewer records than that are read, and a date bound does not change that; with retained_from, only within the window that field keeps, so only there does a where bounding that field from below inside the window help. There none, count_where and a where that finds no match may come back undetermined. A where that finds a match is decided, and so is latest_where when that list's ordering shows includes_newest. Incomplete reads and unknown distinct values may leave the result undetermined; write confirmation requires resolved targets.
