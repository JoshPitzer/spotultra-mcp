These servers each serve exactly one Fabric item. Every search, describe and call needs that item's `workspaceId` and `itemId` in `context`; see `calling/item-context`.

| Item | `server_id` | Topic |
| --- | --- | --- |
| Activator (Reflex) | `microsoft/activator` | `servers/item-servers/activator` |
| Operations Agent | `microsoft/operations-agent-query`, `microsoft/operations-agent-configure` | `servers/item-servers/operations-agent` |
| Data Agent | `microsoft/data-agent` | `servers/item-servers/data-agent` |
| Ontology | `microsoft/ontology` | `servers/item-servers/ontology` |
| Files, folders and table metadata in a Lakehouse or other OneLake item | `microsoft/onelake` | `servers/item-servers/onelake` |

- Several of these servers publish tools with no read-only or destructive annotations. Decide from each tool's name and description, and treat anything that is not clearly a getter as a write.
- An item existing does not mean its server is ready: a Data Agent must be published, an Operations Agent needs a playbook and knowledge source to do useful work. A scoped tool search is the check.
- Do not create, change or delete an item merely to make a server reachable. If the item the user means does not exist, say so and ask.
