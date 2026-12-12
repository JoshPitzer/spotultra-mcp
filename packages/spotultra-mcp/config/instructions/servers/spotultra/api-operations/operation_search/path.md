Finds the operation behind a URL: the whole path, no host, no query string, each caller value as `{}`.

| URL | `path` |
|---|---|
| `GET https://api.fabric.microsoft.com/v1/workspaces/9f1c/reports?x=1` | `/v1/workspaces/{}/reports` |
| `POST https://api.powerbi.com/v1.0/myorg/groups/ab12/reports/cd34/Clone` | `/v1.0/myorg/groups/{}/reports/{}/Clone` |
| `DELETE https://onelake.dfs.fabric.microsoft.com/ws/lh.Lakehouse/Files/a/b.csv` | `/{}/{}/{}` |

```json
{"method":"POST","path":"/v1.0/myorg/groups/{}/reports/{}/Clone"}
```

- A host or a query string in the value matches nothing.
- Start at the version segment (`/v1/`, `/v1.0/myorg/`). OneLake paths have none: workspace, item and file path are each one `{}`, a multi-segment file path included.
- Keep fixed resource words (`workspaces`, `reports`, `Clone`); replace IDs, names and sub-paths. `{}` and `{reportId}` match alike; case is ignored.
- The whole path must match, not a prefix. Add `method` to get one operation.
- Several items left: their `selector` says which query values (e.g. `comp=block`, `resource=filesystem`) pick each; match them to the URL.
- `total: 0`: a URL segment may be a query parameter in the catalog, or the reverse. Drop or merge a segment, or search by dimensions.
