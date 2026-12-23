The statement, in the language `language` names.

**`sql`** (T-SQL)

- Every cell comes back as text and there are no `types`. NULL and empty text both come back as `""`: to tell them apart, test in the query, for example `CASE WHEN Name IS NULL THEN 1 ELSE 0 END AS NameIsNull`.
- Only the first result set comes back, and never the number of rows a statement changed.
- The tables of a lakehouse and of a SQL analytics endpoint are read-only.

**`kql`**

- A management command, such as `.show tables`, starts with its dot: put no comment before it. Any other text is a query and cannot change data.
- A query past the service's own limits fails with that error and returns no rows: aggregate or filter first.

**`dax`**

- Each `EVALUATE` returns a table. With several, the reply lists them under `tables`.
- Several `EVALUATE`s, or an `INFO` function other than `INFO.VIEW.*`, limit each table to 1,000 rows; any other query returns up to 100,000 rows or 1,000,000 values. `may_be_cut: true` marks a table at its limit.
- Column names differ between the two, for example `Sales Region` and `Sales[Region]`: use the names in the reply.
