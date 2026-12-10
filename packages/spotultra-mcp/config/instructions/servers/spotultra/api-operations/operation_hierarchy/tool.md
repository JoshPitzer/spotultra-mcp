Shows the REST catalog as a tree: provider > domain > area > action names, with operation counts. Read-only. Returns no operation IDs.

Use it to learn the catalog's provider, domain and area ids, to count operations, or to find where a known endpoint sits. Then call operation_search with the same filters to get IDs such as fabric/567.

Filters are optional and combine with AND. No filters returns every provider, which is large: start with provider.

```
{"provider":"fabric"}                               every Fabric domain and area
{"provider":"power-bi","domain":"reports"}          one domain's areas and actions
{"provider":"fabric","area":"tables","effect":"read"}   read-only operations in one area
{"provider":"onelake","method":"PUT"}               OneLake PUT operations
{"path":"/v1/workspaces/{}/lakehouses/{}"}          where an endpoint sits
```

Reply:

```
{"total":16,"operation_count":16,"providers":[{"id":"power-bi","plane":"PowerBI","operation_count":16,
 "domains":[{"id":"reports","operation_count":16,
  "areas":[{"id":"report-pages","operation_count":4,"actions":["get-page","list-pages"]}, ...]}]}]}
```

- `id`: the value to pass as provider, domain or area.
- `operation_count`: active operations at that level. `deprecated_count` and `retired_count` appear when there are any. `total` counts all of them.
- `actions`: distinct action names of the active operations. Several operations can share one name, such as a My workspace and a group variant, so the list can be shorter than the count.
- `{"total":0,"operation_count":0,"providers":[]}`: nothing matched, which includes a misspelled value. Remove a filter to see the valid ids.
