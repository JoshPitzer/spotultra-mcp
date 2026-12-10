The operations the person wants done: IDs from `operation_search`, in the order they run for each record. Required on every call.

```json
{"goal":{"operations":["fabric/567"]}}
{"goal":{"operations":["fabric/513","fabric/509"]}}
```

- Send the identical goal on every follow-up and on `operation_run`: refs depend on it.
- List only the operations the job needs. Lookups that turn names into IDs are added for you.
- List an earlier operation only when its output is part of the job, e.g. read a definition, then create from it. The later step's input is then filled from the earlier one (`proposed`).
- Steps are numbered by position: `g1`, `g2`. Refs start with the step: `g2/path_parameters:workspaceId`.
