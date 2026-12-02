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
| Files, folders or table metadata in one Lakehouse or other OneLake item: browse, read, download or delete them | `microsoft/onelake` | `servers/item-servers/onelake` |
| How a product works or how to do something, from Microsoft's public documentation | `microsoft/learn` | `servers/learn` |
| Work the fitting Microsoft tools do not cover in full, including sets and repeated work that may fit a REST bulk operation or plan | `spotultra/api-operations` | `servers/rest-api` |

When two Microsoft rows seem to fit, prefer the more specific server. Use a live tool search and prefer a Microsoft tool when it covers the full request. For a set or repeated work, finding a tool for one item leaves the route open. Check for applicable Microsoft bulk tools and Spotultra REST bulk operations or plans before building a client-side loop. Choose an existing route whose semantics, limits, scope and review process fit the whole request. Search REST when no Microsoft row fits or when the fitting tools leave part of the request uncovered.

Rules that apply to all of them:

- A server whose entry lists `workspaceId` and `itemId` under `required_context` serves exactly one item. See `calling/item-context` for how to obtain and send them.
- Do not call two servers to compare results. Do not switch servers to get around a permission or policy refusal. When a route fails for a technical reason (a protocol error, an unsupported format, a missing operation), use another route that does the same work.
- Follow `calling/writes` for approval. If a write's outcome is uncertain, check the current state before sending it again. A write that Microsoft rejected, or a job that ran and failed, did not take effect: correct the request and send the corrected one. A reply with `successful_write_response: true` was not rejected: Microsoft applied the write, so read the state and do not send it again.
- The user's own access decides what each server returns. The gateway adds no permissions.
