`microsoft/onelake` works with the files, folders and table metadata stored in one OneLake item, such as a Lakehouse. It is in preview. `itemId` is that item's ID. Spotultra finds the item's regional OneLake endpoint itself; there is nothing to look up first.

Tools observed:

- Reads: `onelake_list_items_data`, `onelake_list_files`, `onelake_blob_list`, `onelake_read_file`, `onelake_download_file`, `onelake_get_principal_access`, `onelake_list_namespaces`, `onelake_get_namespace`, `onelake_get_table_config`, `onelake_get_download_instructions`, `onelake_get_upload_instructions`.
- Writes, marked destructive: `onelake_create_directory`, `onelake_delete_directory`, `onelake_delete_file`, `onelake_blob_delete`.

- Start with `onelake_list_items_data`, then `onelake_list_files` with a narrow `path`. Paths are relative to the item, such as `Files/incoming`; never put the workspace or item in a `path`, and don't assume every item has a `Files` folder.
- Leave out an optional argument rather than sending `null`.
- `onelake_read_file` suits small text files. `onelake_download_file` returns a file inline up to 4 MB and a link beyond that.
- Upload and download instructions describe a separate transfer to OneLake storage; carrying out an upload is a write. Check the destination and whether it overwrites.
- `onelake_get_principal_access` can report no read access when the user can read; it is not a permission check.
- Deleting a file, blob or folder cannot be undone. Follow `calling/writes`, and never delete files from a table instead of using a table-aware operation.
- Listings take no continuation input and may stop at a limit. For complete listings, or rows rather than metadata, use `servers/rest-api` or `servers/data-engines/warehouse`. Workspaces, shortcuts and data access roles belong to `servers/fabric-core`.
- If the lookup reports no endpoint for the item, the item does not offer this server; use the REST operations instead.
