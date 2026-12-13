Finds, plans and sends Fabric, Power BI, OneLake and Microsoft Graph REST operations, about 1,200, from the operations corpus. No `context`: IDs go in each call. Reads and writes: `operation_call` sends a write at once; `operation_run` stops for approval before any write.

**Plan first.** A job that names records goes to `operation_plan` before any lookup. Don't search or list to check a name, a record's exact name and case, a table's schema or path, or whether a record exists: the run finds each record itself, searching every schema and every list that fits, and stops with candidates when unsure and with the chosen records before any write.

Use instead: a `microsoft/*` tool when one call to it does the whole job with the IDs in hand.

Needs the operations corpus installed (`spotultra_status` shows `corpus.state`) and the sign-in permissions of the API each operation calls.

## Tools

| Tool | Use it to |
|---|---|
| `operation_search` | Find an operation's `id` by its dimensions or by URL path. |
| `operation_hierarchy` | See the catalog's providers, domains and areas, with counts. |
| `operation_form` | Get an operation's input keys before `operation_call`. |
| `operation_describe` | Get everything about one operation, including its response and deprecations. |
| `operation_call` | Send one request whose input values you have. |
| `operation_result` | Read more of a response `operation_call` saved, without calling again. |
| `operation_plan` | Plan a job that names records, covers many records or chains operations. |
| `operation_run` | Carry out a plan, with approval before any write. |

## Across tools

- One request: `operation_search` → `operation_form` → `operation_call` → `operation_result` for the rest.
- Names, many records or several steps: `operation_search` → `operation_plan` until no questions → `operation_run`.
- A `result` works only in the session that created it. A `run_id` is refused in another session (`run_held_elsewhere`) until the session that started it has ended.
- An error with `requests_attempted: 0` sent nothing.
