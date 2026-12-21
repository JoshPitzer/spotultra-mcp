Fabric, Power BI, OneLake and Microsoft Graph REST operations, through `spotultra_call` with `"server_id":"spotultra/api-operations"`.

**Plan first**, for named records or more than one REST call:

1. Find each operation's `id` with `operation_search`.
2. Plan once with `spotultra_call`, to see the questions. List only the job's operations, in the order they run: the lookups that turn names into IDs are added. Planning sends nothing.
   `{"tool":"operation_plan","arguments":{"goal":{"operations":["fabric/567"]}}}`
3. Send the same `goal` with your `answers` to `operation_run`, not to the plan again: it starts when nothing is open, and otherwise sends nothing and returns the open questions.
   `{"tool":"operation_run","arguments":{"goal":{"operations":["fabric/567"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}}}`

A read also takes `select` with the fields the person asked about, named as the plan lists them under the list's conditions, and returns every field without it. Don't search or list to check a name, its case, a table's schema or path, or whether a record exists: the run looks up each named record, asks when it finds none or several, and shows the chosen records for the person's approval before any write.

## Plan reply

Tables are `{"columns":[...],"rows":[...]}`. A ref is `g<N>/<member>`, N being the operation's position in `goal`: copy refs from the reply.

- `questions` rows `[ref, form]`: required inputs still open. Answer every ref.
- `optional` rows `[ref, form]`: answer those the person's words cover (a name, a setting).
- `forms[key]`: the answers a ref accepts, with their details; give exactly one.
- `values[key]`: allowed values.
- `runnable: true`: nothing is open.

## Answers

- `match` `[members]`: a record the person named, by those members. Use it even when you hold the ID. `{"match":{"displayName":"Sales"}}`
- `value`: text, a number, a boolean or an object, as the person states it. `{"value":"Quarterly sales"}`
- `branch` (a choice), rows `[branch, members, optional, forms]`: answer `{"branch":"<branch>"}` and, in the same call, every member not under `optional`. A member's ref is `g<N>/` + `under` + member, with `{branch}` replaced by the branch.
- `from_record` rows `{set, members}`: the ID is read from a member of the record another ref names; answer that ref too. `{"from_record":{"set":"<set>","member":"<member>"}}`
- `set` (a list key): many records; later operations repeat for each. `{"set":"all"}`, or `{"set":{"where":{"displayName":{"starts_with":"Test"}}}}`

For a reply key or a form not described here, read the planner's instructions with `spotultra_search`:
`{"mode":"servers","server_id":"spotultra/api-operations","tool":"operation_plan"}`

| Call | Use it to |
|---|---|
| `{"tool":"operation_search","arguments":{"path":"/v1/workspaces/{}/reports"}}` | Find an operation's `id` by URL path, or by `dimensions`. |
| `{"tool":"operation_hierarchy","arguments":{"provider":"fabric"}}` | List providers, domains and areas, with counts. |
| `{"tool":"operation_describe","arguments":{"id":"fabric/567"}}` | Get one operation in full: response, deprecations. |
| `{"tool":"operation_run","arguments":{"goal":{…},"answers":{…}}}` | Run a plan; it stops for approval before any write. |
| `{"tool":"operation_form","arguments":{"id":"fabric/567"}}` | Get an operation's input keys for `operation_call`. |
| `{"tool":"operation_call","arguments":{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>"}}}` | Send one request whose values, IDs included, you have. A write is sent at once: first show the person exactly what will change and get a clear yes. |
| `{"tool":"operation_result","arguments":{"result":"<result handle>","offset":20}}` | Read more of a saved `operation_call` response, in the session that made it. |
