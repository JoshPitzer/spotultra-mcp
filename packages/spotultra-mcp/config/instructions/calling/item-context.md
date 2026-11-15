Servers that list `workspaceId` and `itemId` under `required_context` serve one item. Send both, as UUIDs, with every search, describe and call on that server:

```json
{ "mode": "search", "server_id": "microsoft/eventhouse-item", "context": { "workspaceId": "<uuid>", "itemId": "<uuid>" } }
```

Getting the IDs is your job, not the user's:

1. If the user named a workspace, find it with `list_workspaces` on `microsoft/fabric-core`. If they named only the item, `search_catalog` on the same server finds it across workspaces.
2. List that workspace's items with `list_items` and pick the one of the right type: `Reflex` for Activator, `OperationsAgent`, `DataAgent` (or `AISkill` for older ones), `Ontology`, `Warehouse` or `SQLEndpoint`, and `KQLDatabase` for Eventhouse.
3. Take both IDs only from those results. Never ask the user to paste opaque IDs you can look up, and never guess one.
4. If several items match and the choice changes the result, ask the user which one they mean, by name. If none exists, say so; do not create one unless the user asked for that.

Send the same `context` on describe and on call. A digest described under one context is not valid under another.
