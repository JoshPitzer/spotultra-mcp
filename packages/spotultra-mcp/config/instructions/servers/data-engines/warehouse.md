`microsoft/warehouse` and `microsoft/warehouse-item` execute T-SQL on a Fabric Warehouse or on a SQL analytics endpoint, which is how a Lakehouse's tables are queried with SQL.

One tool was observed on each: `execute_query`. Microsoft's documentation calls it `executeSQL`; use the name the live search returns.

- The tool is marked not read-only and destructive, because the same tool runs `SELECT` and statements that change data. Treat every statement that is not a plain `SELECT` as a write and follow `calling/writes`. Read the SQL before sending it.
- On the item-scoped server, send `workspaceId` and `itemId` in `context`. If the described schema also asks for them in `arguments`, repeat the same values there.
- A SQL analytics endpoint is read-only by nature; a Warehouse accepts writes. In an item listing a Lakehouse's endpoint is its own item of type `SQLEndpoint`, with its own ID.
- Find the workspace and item IDs with `list_items` on `microsoft/fabric-core`.
