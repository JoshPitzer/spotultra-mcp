# path

Find the operation behind a URL. Whole path, no host, no query string, every caller value as `{}`.

| URL | path |
|---|---|
| `GET https://api.fabric.microsoft.com/v1/workspaces/9f1c/reports?x=1` | `/v1/workspaces/{}/reports` |
| `POST https://api.powerbi.com/v1.0/myorg/groups/ab12/reports/cd34/Clone` | `/v1.0/myorg/groups/{}/reports/{}/Clone` |
| `DELETE https://onelake.dfs.fabric.microsoft.com/ws/lh.Lakehouse/Files/a/b.csv` | `/{}/{}/{}` |

```json
{"method":"POST","path":"/v1.0/myorg/groups/{}/reports/{}/Clone"}
```

- Any host matches; start at the version segment (`/v1/`, `/v1.0/myorg/`) when there is one. OneLake paths have none: workspace, item and file path are each one `{}`, a multi-segment file path included.
- Keep fixed resource words (`workspaces`, `reports`, `Clone`); replace IDs, names and sub-paths. Case is ignored.
- Must match the whole path, not a prefix. Add `method` to get one operation.
- Several items left: their `selector` says which query-string values (e.g. `comp=block`, `resource=filesystem`) pick each; match it to the URL. Many left: add `query` with the URL's query value or the action's words and `limit`, so the match ranks first.
- `total` 0: a URL value may be a query parameter in the catalog or vice versa. Drop or merge a segment, or search by words.
