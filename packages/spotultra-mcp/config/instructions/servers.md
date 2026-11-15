Every server is reached through `spotultra_gateway` by its `server_id`. Choose by what the user wants, then load the topic in the last column:

| The user wants | `server_id` | Topic |
| --- | --- | --- |
| A workspace or an item as a thing: finding it, who can use it, how it is organised or defined | `microsoft/fabric-core` | `servers/fabric-core` |
| Figures from a semantic model, or what a model or report contains, when you can already identify it | `microsoft/powerbi` | `servers/power-bi/query` |
| A semantic model that works differently: its calculations, its structure or who may see which data | `microsoft/powerbi-authoring` | `servers/power-bi/authoring` |
| A report or semantic model the user cannot name exactly, or a quick answer without choosing one | `microsoft/fabric-iq` | `servers/power-bi/discovery` |
| Rows read from or changed in a Warehouse or a Lakehouse's tables, with T-SQL | `microsoft/warehouse`, `microsoft/warehouse-item` | `servers/data-engines/warehouse` |
| Events, logs or telemetry held in an Eventhouse database, with KQL | `microsoft/eventhouse`, `microsoft/eventhouse-item` | `servers/data-engines/eventhouse` |
| Something about one particular Activator, Operations Agent, Data Agent or Ontology | one server per item | `servers/item-servers` |
| How a product works or how to do something, from Microsoft's public documentation | `microsoft/learn` | `servers/learn` |
| Anything a tool search on the servers above does not find, through the REST operations in this installation's catalog | `spotultra/api-operations` | `servers/rest-api` |

When two rows seem to fit, prefer the more specific server: a query or a model change goes to its own server, not to Fabric Core. Microsoft's servers come first: when one of them has a tool for the job, use it, even if the REST catalog holds an operation for the same thing. The REST route is the fallback for what a live tool search on the fitting Microsoft server does not find, or when no row fits; search it before telling the user something cannot be done.

Rules that apply to all of them:

- A server whose entry lists `workspaceId` and `itemId` under `required_context` serves exactly one item. See `calling/item-context` for how to obtain and send them.
- Do not call two servers to compare results, and do not switch servers after a refusal without the user's direction.
- The user's own access decides what each server returns. The gateway adds no permissions.
