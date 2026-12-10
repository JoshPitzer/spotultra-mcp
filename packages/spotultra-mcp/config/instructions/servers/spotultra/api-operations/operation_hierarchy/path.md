Finds where a known endpoint sits. Give the path after the host, without the query string.

```
https://api.fabric.microsoft.com/v1/workspaces/{workspaceId}/lakehouses/{lakehouseId}?x=1
→ {"path":"/v1/workspaces/{}/lakehouses/{}"}

https://api.powerbi.com/v1.0/myorg/groups/{groupId}/reports
→ {"path":"/v1.0/myorg/groups/{}/reports"}
```

`{}` and named parameters such as `{lakehouseId}` match alike, and case is ignored. Everything else must match exactly: a shorter path does not match longer ones. One path can hold several methods (GET, PATCH, DELETE), so add method to keep one.
