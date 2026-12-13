Finds the REST operation for a task. Its `id`, e.g. `fabric/567`, goes to `operation_form` and `operation_call` for one request, or to `operation_plan` for several.

Search by dimensions when you know the task, by `path` when you have the URL:

```json
{"dimensions":[<action>,<resource>,<part>,<parent>,<scope>,<selection>,<access>],"limit":10}
{"method":"GET","path":"/v1/workspaces/{}/reports"}
```

## Parameters

None is required. Filters combine with AND.

| Parameter | Use it when | Example |
|---|---|---|
| `dimensions` | You know the task, not the endpoint: a list of exactly seven values, text or `null`, in this order: `action`, `resource`, `part`, `parent`, `scope`, `selection`, `access`. | `[<action>,<resource>,<part>,<parent>,<scope>,<selection>,<access>]` |
| `limit` | Always on dimension and filter searches: without it every match returns. | `10` |
| `offset` | Paging: the reply's `next_offset`. | `10` |
| `provider` | The task is limited to one API. | `"power-bi"` |
| `domain` | Keeping one resource family: copy the value from an item. | `"semantic-models"` |
| `area` | Keeping one part of a domain: copy the value from an item. | `"paginated-reports"` |
| `method` | Keeping one HTTP verb, or picking one operation at a `path`. | `"DELETE"` |
| `effect` | Keeping only reads or only writes. | `"write"` |
| `path` | You have the URL: no host, no query string, each ID or name as `{}`. | `"/v1/workspaces/{}/reports"` |

A filter value that matches nothing returns `total: 0` with no hint, so copy `domain` and `area` from an item rather than guessing.

## Reply → next call

| Reply shows | Do |
|---|---|
| `items[]` | Read the top items' `description`, `path` and `effect`: the best fit is not always first. A `/groups/{}/` path acts on a named workspace; the same path without it, on My workspace. |
| `next_offset` not null | More matches: resend with `offset` set to it. |
| `values_in_no_operation` | No operation holds that value: change it. |
| `total: 0` | Change the least certain dimension, or remove a filter. |
| `deprecated_matches` | Those operations are left out of `items`: use the replacement each names. |
| An item with `retired`, or its `id` under `retired` in a dimensions search | Use its replacement. |
| Several items at one `path` with `selector` | `selector` names the query values that pick each; match them to the URL. |
