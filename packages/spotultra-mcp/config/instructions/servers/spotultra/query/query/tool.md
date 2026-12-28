Runs one statement on one item, or reads more of an earlier result without running it again.

```json
{"language":"sql","workspace":"<workspace id>","resource":"<item id>","query":"SELECT TOP 10 * FROM dbo.Sales"}
{"language":"kql","workspace":"<workspace id>","resource":"<KQL database id>","query":"Events | where Level == 'Error' | take 10"}
{"language":"dax","workspace":"<workspace id>","resource":"<semantic model id>","query":"EVALUATE SUMMARIZECOLUMNS('Date'[Year], \"Total\", [Total Sales])"}
{"result":"<result>","offset":100}
```

**A statement runs at once.** Before one that changes data, show the person the exact statement and get a clear yes. Changes are SQL such as `INSERT`, `UPDATE`, `DELETE`, `CREATE` or `EXEC`, and KQL management commands, which start with a dot, other than `.show`. DAX and other KQL cannot change data.

## Parameters

To run: `language`, `workspace`, `resource` and `query`. To read: `result`. The rest go with either.

| Parameter | Use it when | Example |
|---|---|---|
| `language` | Always when running: `sql`, `kql` or `dax`. | `"sql"` |
| `workspace` | Always when running: the item's workspace ID. | `"<workspace id>"` |
| `resource` | Always when running: the item's ID. | `"<item id>"` |
| `query` | Always when running. | `"SELECT 1 AS n"` |
| `retry_confirmation` | A reply had `retry_question` and the person agreed. | `"<retry_confirmation>"` |
| `result` | Reading more of an earlier result, instead of a statement. | `"<result>"` |
| `table` | The reply lists `tables` and you need another one (default 1). | `2` |
| `select` | Only some columns, by their names in `columns`. | `["Region","Total"]` |
| `where` | Only some rows. | `[{"column":"Region","equals":"East"}]` |
| `offset` | The next page: the reply's `next_offset`. | `100` |
| `limit` | Rows in this reply (default 100). | `500` |

## Reply → next call

| Reply shows | Do |
|---|---|
| `result` | Read more of it with `{"result":…}`: another page, table, column choice or filter. It works in this session only. |
| `total`, `matched` | Rows in the table, and rows that met `where`. |
| `next_offset` | More rows: read `result` with `offset` set to it. |
| `tables` | The statement returned several tables; this reply shows one. Read another with `table`. A `may_be_cut` column marks those that may be cut. |
| `may_be_cut: true` | The table reached the most the service returns, so rows may be missing: aggregate or filter in the query. |
| `columns` and `rows` empty, no `result` | The statement ran and returned no table. |
| `error` beside `result` | The statement ran; only this view of it failed. Read `result` again with the parameter corrected. |
| `code: request_form_invalid` | Nothing ran. Add the fields in `missing`, or keep one side of `conflicting`: `result`, or the fields for running. |
| `code: statement_rejected` | The service answered with an error. When it calls a lakehouse table that was written a short time ago an invalid object name, refresh the SQL analytics endpoint's metadata with `POST /v1/workspaces/{}/sqlEndpoints/{}/refreshMetadata` (`fabric/633`) and send the statement again. Otherwise correct the statement. When a SQL text holds several statements, earlier ones may have run: send again only the statement that failed, not any before it. |
| `code: statement_not_run` | Nothing ran. Fix the cause, then send it. |
| `code: statement_outcome_unknown` | The reply was lost or left it open, so the statement may have run. Ask the person `retry_question`; see `retry_confirmation`. |
| `code: statement_unanswered` | No result arrived, and nothing can have changed: send it again. |
| `code: result_unreadable` | The statement ran, but its result is lost. Do not run a change again to see it. |
| `code: result_unknown` | The handle is from another session or account. |
| `code: item_lookup_failed` | The KQL database could not be read by these IDs. |
