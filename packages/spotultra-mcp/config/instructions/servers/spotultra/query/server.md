SQL, KQL and DAX on one Fabric item. Call its tool `query` directly as `spotultra_query`; the arguments below are that tool's.

It needs the item's workspace ID and item ID. A planner run shows them; for a job that is only a query, `search_catalog` of `microsoft/fabric-core` finds them.

In KQL and DAX results, an integer beyond ±9007199254740991 comes back as text, so that it stays exact; give it as text in `where` too.

DAX may send other whole numbers as text too: filter with the value as the reply shows it.

DAX runs through Power BI's REST API, cut at 100,000 rows or 1,000,000 values, whichever comes first, and without `types`.
A query with more than one `EVALUATE`, or with an `INFO` function other than `INFO.VIEW.*`, runs through Microsoft's hosted tool instead, cut at 1,000 rows per table. Only that route gives `types`.
The query's text alone decides the route.
