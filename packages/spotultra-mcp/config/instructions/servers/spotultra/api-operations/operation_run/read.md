Pages data the run holds, at any status, without changing it: `run_id`, one selector, and optional `offset` (default 0) and `limit` (1–200, default 50).

```json
{"run_id":"<run_id>","read":{"step":"g1","offset":0,"limit":200}}
{"run_id":"<run_id>","read":{"choices":true}}
{"run_id":"<run_id>","read":{"confirmation":true}}
```

| Selector | Returns | When |
|---|---|---|
| `"step":"g1"` | That step's records; over several parents, each as `{parent, record}` | Records beyond the reply; every record of a set run |
| `"step":"…","records_read":true` | Every record the step's list returned, not only those picked | Why a record was or was not picked; similar names |
| `"choices":true` | Every candidate for the open question, with `token`. Not paged | `needs_answer` |
| `"confirmation":true` | Every pending write request (files: path, size, SHA-256) | `needs_confirmation`, before asking the person |
| `"targets":true` | The records a set write targets | Checking scope before confirming |
| `"evidence":true` | Records found through a related list, and IDs used though missing from the list | Checking targets outside the list |
| `"items":true` | Each record the run works on, with each step's outcome | The reply's `items` is cut short |
| `"not_completed":true` | Records whose steps did not all complete, with the reason | Counts show records not completed |

- Step keys come from the reply's `steps[].step`: `g1` is the first goal operation; `g1/path_parameters:workspaceId` the lookup that filled that input.
- Next page: `offset` + entries returned, while below `total`.
- Parents with no records appear only under `items`.
