Finds, plans and sends Fabric, Power BI, OneLake and Microsoft Graph REST operations. `operation_call` sends a write at once; `operation_run` stops for the person's approval before any write.

**Plan first.** A job that names records goes to `operation_plan` before any lookup. Don't search or list to check a name, its case, a table's schema or path, or whether a record exists: the run looks up each named record in every list and schema that fits, asks when it finds none or several, and shows the chosen records before any write.

| Tool | Use it to |
|---|---|
| `operation_search` | Find an operation's `id` by dimensions or URL path. |
| `operation_hierarchy` | List providers, domains and areas, with counts. |
| `operation_form` | Get an operation's input keys for `operation_call`. |
| `operation_describe` | Get one operation in full: response, deprecations. |
| `operation_call` | Send one request whose values you have. IDs go in each call. |
| `operation_result` | Read more of a saved `operation_call` response, in the session that made it. |
| `operation_plan` | Plan a job that names records, covers many or chains operations. |
| `operation_run` | Run a plan, with approval before any write. |

- One request: `operation_search` → `operation_form` → `operation_call` → `operation_result`.
- Names, many records or several steps: `operation_search` → `operation_plan` until `runnable` → `operation_run`.
- An error with `requests_attempted: 0` sent nothing. A 401 or 403 means the signed-in account lacks a permission the API needs; an `operation_call` or write error names the scopes where Microsoft documents them.
