With `run_id` and no other action, at any status: pages data the run holds without changing it. Pass one selector plus optional `offset` (default 0) and `limit` (1–200, default 50). Follow `next_offset`, or `offset` + entries returned while below `total`.

| selector | returns | when |
|---|---|---|
| `"step":"g1"` | that step's records (or per-record results); for a goal repeated over a set, each with `parent` {name, id} | records beyond the reply; every record of a set run |
| `"step":"…","records_read":true` | every record the step's list returned, not only those picked; per parent for lists read once per parent | why a record was or was not picked; which similar names exist |
| `"choices":true` | every candidate for the open question: token, ID, distinguishing fields. Not paged | `needs_answer` |
| `"confirmation":true` | every pending write request (files: path, size, SHA-256) | `needs_confirmation`, before asking the user |
| `"items":true` | each record the run works on, with each step's outcome | the reply's `items` is cut short |
| `"not_completed":true` | records whose steps did not all complete, with the reason | result counts any not completed |
| `"targets":true` | record-set run (reply has `record_set`): selected targets, parent, withheld, request item | checking scope before confirming |
| `"evidence":true` | record-set run: records from a related list of another kind, and IDs used though missing from the list, with their proof | checking in-kind or outside-list targets |

Step keys come from the reply's `steps[].step`: `g1` is the first goal operation, `g1/path_parameters:workspaceId` the lookup that filled that input.

```json
{"run_id":"<run_id>","read":{"step":"g1","offset":0,"limit":200}}
{"run_id":"<run_id>","read":{"step":"g1/path_parameters:workspaceId","records_read":true}}
{"run_id":"<run_id>","read":{"confirmation":true,"offset":50}}
```
