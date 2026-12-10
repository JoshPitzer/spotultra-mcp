# goal

Required on every call. Send the identical goal on each follow-up and on `operation_run`; refs depend on it.

```json
{"goal":{"operations":["fabric/567"]}}
```

## goal.operations

Operation IDs from `operation_search`, in the order they run for each record.

- List the operations the person asked for. Lookups that turn names into IDs are added for you; do not list them.
- List an earlier operation only when its output is part of the job, e.g. read a definition, then create from it:
  `{"operations":["<get definition>","<create>"]}`. The second step's input is filled from the first (`proposed`).
- Steps are numbered by position: the first is `g1`, the second `g2`. Refs start with that step: `g2/path_parameters:workspaceId`.
