The ID of the item the statement runs on.

| `language` | Item |
|---|---|
| `sql` | Warehouse, lakehouse or SQL analytics endpoint |
| `kql` | KQL database, not the Eventhouse that holds it |
| `dax` | Semantic model |

An Eventhouse ID with `kql` fails with `item_lookup_failed`: find the KQL database in the same workspace and send its ID.
