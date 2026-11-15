Two engines run queries the user or you supply. Each has a global server and an item-scoped server:

| Engine | Global | Item-scoped | Topic |
| --- | --- | --- | --- |
| Warehouse, or a Lakehouse's SQL analytics endpoint, T-SQL | `microsoft/warehouse` | `microsoft/warehouse-item` | `servers/data-engines/warehouse` |
| Eventhouse KQL database, KQL | `microsoft/eventhouse` | `microsoft/eventhouse-item` | `servers/data-engines/eventhouse` |

- The global server takes the workspace and item in each tool's arguments. The item-scoped server is bound to one item through the gateway `context` (`calling/item-context`).
- When nothing else decides, use the global server: it needs no `context`, only the IDs in the arguments.
- The global and item-scoped servers are different servers with different schemas and annotations. Choose from what the user asked for; never switch between them to avoid a confirmation.
- Always bound a query: `TOP` or a filter in T-SQL, `take` or a time filter in KQL. Results over the gateway's size limit are refused, not cut short.
- Both needed `Item.ReadWrite.All` and `Item.Execute.All` with the user's own Entra app.
