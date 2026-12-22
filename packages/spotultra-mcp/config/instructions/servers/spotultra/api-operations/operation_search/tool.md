Finds a REST operation's `id` (e.g. `fabric/567`) for `operation_form` and `operation_call`, or for `operation_plan`. When you know the method and path, skip the search and send those instead.

```json
{"dimensions":[<action>,<resource>,<part>,<parent>,<scope>,<selection>,<access>],"limit":10}
{"method":"GET","path":"/v1/workspaces/{}/reports"}
```

`spotultra_search` operations mode takes these parameters except `provider`, `area`, `effect` and `full`, which need `spotultra_call`.

Filters combine with AND. Always set `limit` with dimensions or filters: without it every match returns.

| Parameter | Use it when |
|---|---|
| `dimensions` | You know the task: exactly seven values, text or `null`, in that order. |
| `path` | You have the URL: no host or query string, each ID or name as `{}`. |
| `offset` | Paging: the reply's `next_offset`. |
| `provider` | One API: `fabric`, `power-bi`, `onelake`, `kusto`, `microsoft-graph`. |
| `domain`, `area` | One resource family or part of one: copy the value from `operation_hierarchy` or a path search item; a guess returns `total: 0` with no hint. |
| `method`, `effect` | One HTTP verb, or only `read`/`write` operations. |
| `full` | With `path`: `true` returns each whole item, `sources` included. Without it, a path search returns a short summary of each. |

| Reply shows | Do |
|---|---|
| `items` | Check the top items' path and method: the best fit is not always first. A `/groups/{}/` path acts on a named workspace; without it, on My workspace. |
| `by_name` | Inputs `operation_plan` looks up from a name: plan the operation instead of looking them up. |
| `sources`, `source_lists` | A row's `sources` number keys `source_lists`: the operations and inputs that supply its IDs. |
| `produced_for` | By row id: the operations that use what the row returns. |
| `linked_operations` | Name, method and path of operations the reply names that are not rows. Reuse these ids instead of searching again. |
| `values_in_no_operation`, `total: 0` | Change that value or the least certain dimension, or drop a filter. |
| `deprecated_matches`, `retired` | Use the replacement each names. |
| `selectors` | The query values that pick each operation at one path: match them to the URL. |
| `next_offset` | More matches: resend with `offset`. |
