Start only. Goal records in the reply, 1–100. Default 50 for a list goal, 20 otherwise. For a goal repeated over a set it counts records across all parents. The run keeps every record either way.

```json
"max_items":100
```
When `result.records_listed` is below `result.total`, read the rest; `result.rest` names the call:
```json
{"run_id":"<run_id>","read":{"step":"g1","offset":100,"limit":200}}
```
