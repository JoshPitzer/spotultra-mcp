`microsoft/fabric-core` administers the Fabric platform. No item context. It needs Fabric sign-in and at least Viewer on one workspace.

Reads observed: `list_workspaces`, `get_workspace`, `list_workspace_roles`, `get_workspace_role`, `list_items`, `get_item`, `get_item_definition`, `list_folders`, `get_folder`, `list_capacities`, `search_catalog`, `get_knowledge`.

Writes observed: `create_workspace`, `update_workspace`, `delete_workspace`, `add_workspace_role`, `update_workspace_role`, `delete_workspace_role`, `create_item`, `update_item`, `delete_item`, `update_item_definition`, `bulk_move_items`, `create_folder`, `update_folder`, `delete_folder`, `move_folder`. The server offered 41 tools in November 2026, so search it for anything not named here.

Not on this server:

- Everything in the tenant regardless of the user's membership, and other tenant administration, is not offered here: this server returns only what the signed-in user can access. Try `servers/rest-api`.
- The files and tables inside a Lakehouse are not items. Query tables through `servers/data-engines`; file transfer is a REST matter, `servers/rest-api`.
- Refreshing a semantic model is a REST operation, `servers/rest-api`.

Guidance:

- To list the user's workspaces, describe and call `list_workspaces`. It returns the workspaces the signed-in user can access, a page at a time; follow its paging until done before telling the user the list is complete.
- `list_items` and `get_item` give the `workspaceId` and item `id` that the item-scoped servers need.
- `get_item_definition` returns definition parts and can be large. `get_knowledge` returns authoring guidance for Notebook, Dataflow, Lakehouse, Report and SemanticModel definitions.
- When calling `create_item` with `Details.type` set to `PaginatedReport`, set the RDL part’s `path` in `Details.definition.parts` to the exact `Details.displayName` followed by `.rdl`, preserving spaces. For `Blank paginated report`, use `Blank paginated report.rdl`.
- A call that reads or changes an item or its definition can start a long-running operation and return an operation ID instead of the result. Search this server for a tool that follows an operation; when it has none, search `spotultra/api-operations` for the item's create operation, whose long-running operation the executor follows itself, or for the operation-state read, and pass the operation ID to `operation_send` as `lro_operation_id`. Do not repeat the original call to get the result.
- `add_workspace_role` and `update_workspace_role` take the principal only as its Microsoft Entra object ID. When the user named a user by email address and no object ID is known, do not ask for the ID first: the REST catalogue has an operation that makes the same grant and takes the sign-in name (`servers/rest-api/plans/principals`). For a group or a service principal there is no such operation; the object ID, or the optional directory lookup, is needed.
- Writes need the right workspace role. `delete_workspace` removes the workspace and everything in it. Follow `calling/writes` before any write.
