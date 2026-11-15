`microsoft/powerbi-authoring` changes a semantic model through a stateful session. No item context in the gateway call; the session connects to a model first.

Every tool takes one `request` object with an `operation` field. Start with the tool's `Help` operation when unsure.

- Read-only tools observed: `connection_operations` (`Help`, `ConnectFabric`, `Disconnect`, `GetConnection`, `ListConnections`) and `dax_query_operations` (`Help`, `Execute`, `Validate`, `ClearCache`).
- Write tools observed, all marked destructive: `measure_operations`, `column_operations`, `table_operations`, `relationship_operations`, `model_operations`, `partition_operations`, `security_role_operations`, `calculation_group_operations`, `perspective_operations`, `user_hierarchy_operations`, `named_expression_operations`, `calendar_operations`, `culture_operations`, `object_translation_operations`, `function_operations`, `query_group_operations`, `database_operations`.

Guidance:

1. Connect first: `connection_operations` with `ConnectFabric`, giving the workspace and the semantic model. Model tools fail without a connection in the current session.
2. The session lives in the gateway's connection to this server. It can end when idle, when the gateway restarts or after a failure. If a tool reports no connection, connect again; do not assume earlier state survived.
3. Validate DAX with `dax_query_operations` `Validate` before adding it to a measure.
4. Every write tool changes the user's model. Follow `calling/writes`, and change one thing at a time so the user can check it.
5. `Disconnect` when the work is done.
