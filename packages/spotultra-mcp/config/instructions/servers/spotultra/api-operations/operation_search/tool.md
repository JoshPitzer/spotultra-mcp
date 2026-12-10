# operation_search

Finds the REST operation (Fabric, Power BI, OneLake) for a task. Each item's `id`, e.g. `fabric/567`, goes to `operation_call` (one request) or `operation_plan` (several).

## Pick the search

| You have | Send |
|---|---|
| A task, no endpoint | `{"query":"list reports","limit":10}` |
| A URL | `{"method":"GET","path":"/v1/workspaces/{}/reports"}`: drop host and query string, each ID/name/sub-path → `{}` |
| A resource family, want all of it | `{"domain":"semantic-models","effect":"write","limit":50}` or `{"area":"paginated-reports","limit":50}` |
| Only a count | `{"provider":"power-bi","effect":"read","limit":1}` → read `total` |

## Typical flow

1. `{"query":"delete semantic model","limit":10}`
2. Read the top items' `description`, `path` and `effect`; the best fit is not always first. Twins are common: a `.../groups/{}/...` path acts on a named workspace, the same path without `groups` on My workspace.
3. Narrow with the `domain`, `area` or `effect` values the items show (copy them; a guessed value that doesn't exist returns `total` 0), or call the chosen `id`.

## Complete sets and counts

- Words match anywhere in descriptions, so a query's `total` and even `holding_every_word` include operations that only mention the word. Count or list with `domain`/`area` filters, not a bare query.
- A resource can span several areas (definition, schedules, libraries...) and its shared operations (jobs, access, shortcuts, admin) sit in other domains. For "all of X": list X's domain, keep items whose `path` names X, then run one query for X to catch strays elsewhere.
- Counts per domain or area, live only (retired and deprecated counted apart): `operation_hierarchy` with the same filters, e.g. `{"provider":"onelake","effect":"write"}`.
- No fit after 2–3 rewordings and a filtered listing: the catalog has no such operation; say so and offer the closest.

## Reply

- Top level echoes `query`, `filters`, `offset`, `limit`.
- `items[]`: `id`, `provider`, `plane` (Fabric or PowerBI API family), `domain`, `area`, `action`, `capability` (domain/area/action), `operation`, `description`, `method`, `path`, `host`, `effect`, `execution_identity` (`delegated_only`: user sign-in; `application_only`: service principal; `either`), `fixed_query` (query values the call always sends). `execution_identity` cannot be filtered; read it from items. Only when relevant: `selector` (query-string values that pick this operation when several share a path), `retired` (use its replacement).
- `total`: every match, retired ones included (listed last). `next_offset`: pass as `offset` for the next page; `null` when done.
- `holding_every_word`: items holding every query word; they come first.
- `words_in_no_operation`, `suggested_words`: unknown or misspelled query words; reword.
- `least_held_word`: when no item holds every word, the word fewest shown items hold; replace or drop it.
- `deprecated_matches`: deprecated operations left out of `items` and `total`, each naming its replacement.

Per-parameter details and examples: `tool_instructions` with `"parameter":["path"]` (or any parameter).

## Through the gateway

`{"mode":"operations", ...}` is a shortcut that takes only `query`, `path`, `domain`, `method`, `offset`, `limit`. For `provider`, `area` or `effect` call the tool: `{"mode":"call","server_id":"spotultra/api-operations","tool":"operation_search","arguments":{...}}`.
