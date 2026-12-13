At the start: the plan's answers, keyed by ref, in the forms the plan accepts (see `operation_plan` `answers`). Later, with `run_id`, when `status` is `needs_answer`.

```json
{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}},"start_token":"r7k2"}
{"run_id":"<run_id>","answers":{"g1/path_parameters:workspaceId":{"token":"<token>"}}}
```

- Names are looked up when the run reads the list. No match or several stop the run at `needs_answer` with `stop.reason` `no_match` or `several_matches`, and `questions[].facts.candidates` (first 20, each with `token`, `name`, `id`).
- All candidates: `read {"choices":true}`. Answer with the chosen `token`, or with `match` or `id`.
- Candidates are not ranked by likeness: find the person's record by name before choosing.
- A default the run cannot fill (`stop.reason` `default_unavailable`) is asked as the input's own question: answer with `value`. In a list, `null` at an element listed under `answer_forms.default.elements` keeps that element's default.
- Once the run has sent a write, only the question it stopped on can be answered.
