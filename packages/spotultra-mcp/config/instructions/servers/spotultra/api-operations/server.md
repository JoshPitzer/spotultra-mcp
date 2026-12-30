Fabric, Power BI, OneLake and Microsoft Graph REST operations, through `spotultra_call` with `"server_id":"spotultra/api-operations"`.

**Plan first**, for named records or more than one REST call:

1. Name each operation by its method and path, with `{}` for each ID or name: `POST /v1/workspaces/{}/folders`. Use `operation_search` only for one whose path you don't know, and send the `id` it returns.
2. Plan once with `spotultra_call`, to see the questions. List all of the job's writes in one goal, in the order they run, also those that need an ID an earlier one returns, and the read of any other value they need from a new item, such as a new warehouse's connection string; only writes that must go ahead when another fails take a goal of their own. The lookups that turn names into IDs are added. Starting an item's job, such as a pipeline or notebook run, is a write too: list it after the item it runs, for example `POST /v1/workspaces/{}/items/{}/jobs/{}/instances`. Before you send the goal, check it against the request: everything to create, change or start is in it. Planning sends nothing. Plan before you write the files of an item's definition: the reply says which it takes. Then write all the files of all the items in one turn, long ones included. None needs another's result: put a placeholder text where an ID isn't known yet, and `fill` replaces it. Before you write code that reads data, `spotultra_query` what the code depends on and you haven't already read, such as column types, key dependencies, codes, dates, empty values, all in one turn. Before you write code, trace the values it will really get, empty ones included, through every function and branch, so the file is right when you write it.
   `{"tool":"operation_plan","arguments":{"goal":{"operations":["GET /v1/workspaces/{}/reports"]}}}`
3. Send the same `goal` with your `answers` to `operation_run`, not to the plan again: it starts when nothing is open, and otherwise sends nothing and returns the open questions. Confirming also waits for the run to finish, jobs included: send `confirm` without `wait`, and `wait` only if the reply says `running`. When the work is done, check it once, in one turn: read the figures the person asked for and compare the results with their source. Don't read again what a reply already shows, such as a created item or a finished job.
   `{"tool":"operation_run","arguments":{"goal":{"operations":["GET /v1/workspaces/{}/reports"]},"answers":{"g1/path_parameters:workspaceId":{"match":{"displayName":"Sales"}}}}}`

A read also takes `select` with the fields the person asked about, named as the plan lists them under the list's conditions, and returns every field without it. Don't search or list to check a name, its case, a table's schema or path, or whether a record exists: the run looks up each named record, asks when it finds none or several, and shows the chosen records for the person's approval before any write.

## Plan reply

Tables are `{"columns":[...],"rows":[...]}`. A ref is `g<N>/<member>`, N being the operation's position in `goal`: copy refs from the reply.

- `questions` rows `[ref, form]`: required inputs still open. Answer every ref.
- `optional` rows `[ref, form]`: answer those the person's words cover (a name, a setting, a place). Nothing is put in one you leave out, also when an earlier step made the record: its form's `returned` then lists the step and field to answer with.
- `forms[key]`: the answers a ref accepts, with their details; give exactly one.
- `values[key]`: allowed values.
- `record_sources[key]` rows `[set, members]`: refs whose record holds an ID, and the members that hold it.
- `written_lists` rows `[ref, members, optional, by_value, files, definition]`: lists you write yourself, such as a definition's `parts`. Answer the ref with `each`, and give each element every member except those under `optional`, where an entry that is no member, such as `a[]`, is a whole part, and those `by_value` `{member: {value: [members]}}` ties to another value. A member's own ref is `<ref>[].<member>`.
- `definitions[definition]`: the files that item takes, complete unless its `status` is `unavailable`: don't look them up elsewhere. `parts`: the paths, with each `{name}` yours to fill by `placeholders`; one with `for_file_name_in` is sent for each plain file name in that setting, one with `definition.format` only when that input is one of these values: left out, it is filled in where your files need it. `contents[path]`: what a file holds, or each element of its list with `type` `array`; leave out settings you don't need. Where one plan both creates and updates, `on_create`, `on_update` and `required_on` say which of the two a rule holds for.
- `notes`: what to know about operation `g<N>` before it is sent. Tell the person where it bears on what they asked.
- `runnable: true`: nothing is open.

## Answers

- `match` `[members]`: a record the person named, by those members. Use it even when you hold the ID. `{"match":{"displayName":"Sales"}}`. `operation_call` has its own form of `match`: `{"path":"response:value[].displayName","equals":"Sales"}`
- `value`: text, a number, a boolean or an object, as the person states it. `{"value":"Quarterly sales"}`
- `branch` (a choice), rows `[branch, members, optional, forms]`: answer `{"branch":"<branch>"}` and, in the same call, every member not under `optional`. A member's ref is `g<N>/` + `under` + member, with `{branch}` replaced by the branch.
- `from_record` (a `record_sources` key): the ID is read from a member of the record another ref names, one of those rows but never the ref's own; answer that ref too. `{"from_record":{"set":"<set>","member":"<member>"}}`
- `set` (a list key): many records; later operations repeat for each. `{"set":"all"}`, or `{"set":{"where":{"displayName":{"starts_with":"Test"}}}}`

- `returned`: a value an earlier operation of the goal returns, for any input, listed in its form or not: its step and the field. `{"returned":{"step":"g1","member":"id"}}`. A field in a list, `value[].id`, gives a list input every value and any other input the value of one record; when several fit, the run asks which. A required ID or handle that one earlier step returns is filled in without an answer, and so is a definition or other content that one earlier step reads: it is then not under `written_lists`. When several steps return the ID or handle, it is a question whose form lists them.
- `each` (a `written_lists` ref, or an input holding several IDs): one object per element. In a written list each member is its plain value, never `{"value":...}`, and a member under `files` takes a `file` answer; where the service takes base64 a file's bytes are encoded for you, and typed text must already be base64. There a JSON file's content may also be given inline, as the object in the member's own place and never under `file`, unless its exact bytes matter: `{"each":[{"path":"settings.json","payload":{"language":"Python"}},{"path":"Main/main.py","payload":{"file":"<path>"}}]}`, or `{"each":[{"id":"<id>"},{"match":{"displayName":"B"}}]}`
- `file`, where the content comes from a file: its full path, `{"file":"<path>"}`. A text in the file is replaced, everywhere and as it is, by a value an earlier step returns with `{"file":{"path":"<path>","fill":{"<text>":{"step":"g1","member":"id"}}}}`.

For a reply key or a form not described here, read the planner's instructions with `spotultra_search`:
`{"mode":"servers","server_id":"spotultra/api-operations","tool":"operation_plan"}`

| Call | Use it to |
|---|---|
| `{"tool":"operation_search","arguments":{"path":"/v1/workspaces/{}/reports"}}` | Find an operation's `id` by `dimensions`, or by URL path. |
| `{"tool":"operation_hierarchy","arguments":{"provider":"fabric"}}` | List providers, domains and areas, with counts. |
| `{"tool":"operation_describe","arguments":{"id":"GET /v1/workspaces/{}/reports"}}` | Get one operation in full: response, deprecations. |
| `{"tool":"operation_run","arguments":{"goal":{…},"answers":{…}}}` | Run a plan; it stops for approval before any write. |
| `{"tool":"operation_form","arguments":{"id":"GET /v1/workspaces/{}/reports"}}` | Get an operation's input keys for `operation_call`. |
| `{"tool":"operation_call","arguments":{"id":"GET /v1/workspaces/{}/reports","input":{"path:workspaceId":"<workspace id>"}}}` | Send one request whose values, IDs included, you have. A write is sent at once: first show the person exactly what will change and get a clear yes. |
| `{"tool":"operation_result","arguments":{"result":"<result handle>","offset":20}}` | Read more of a saved `operation_call` response, or find lines in a text file such as a log, in the session that made it. |

## Tool parameters

For a tool's full details, call `spotultra_search` with `{"mode":"servers","server_id":"spotultra/api-operations","tool":"<tool name>"}`.

- `operation_search`: `dimensions`, `offset`, `limit`, `provider`, `domain`, `area`, `method`, `effect`, `path`, `full`
- `operation_hierarchy`: `provider`, `domain`, `area`, `method`, `effect`, `path`
- `operation_describe`: `id`
- `operation_form`: `id`
- `operation_plan`: `goal`, `answers`, `expand`, `lists`
- `operation_run`: `goal`, `answers`, `select`, `max_items`, `max_bytes`, `start_token`, `run_id`, `confirm`, `continue`, `discard`, `read`, `status`, `wait`, `cancel`
- `operation_call`: `id`, `input`, `from_result`, `from_file`, `retry_confirmation`, `resume_token`, `lro_operation_id`, `wait_for_completion`, `select`, `max_items`, `max_bytes`, `match`
- `operation_result`: `result`, `select`, `where`, `search`, `offset`, `max_items`, `max_bytes`
