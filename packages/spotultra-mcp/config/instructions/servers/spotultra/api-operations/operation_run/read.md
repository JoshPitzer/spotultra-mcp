Pages what the run holds, at any status: `{"run_id":"<run_id>","read":{<selector>,"offset":0,"limit":50}}` (`limit` 1–200). Next page: `offset` + entries returned, while below `total`.

| Selector | Returns |
|---|---|
| `"step":"g1"` | That goal step's records; over several parents, `{parent, record}`. |
| `"step":"g1/list:<name>"` | One list of an operation that returns several, asked for or not, from this run's own read. |
| `"step":"<input ref>","records_read":true` | Every record the lookup for that input read, picked or not: why a name did or did not match. |
| `"choices":true` | Every candidate for the open question, with `token`. Not paged. |
| `"confirmation":true` | Every pending write (files: path, size, SHA-256). |
| `"targets":true` | The records a set write targets. |
| `"evidence":true` | Records found through a related list, and IDs used though missing from the list. |
| `"items":true` | Each record with each step's outcome; parents with no records. |
| `"not_completed":true` | Records whose steps did not all complete, with the reason. |
