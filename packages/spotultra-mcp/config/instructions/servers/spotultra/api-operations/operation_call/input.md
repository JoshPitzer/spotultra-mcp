The operation's values, keyed by the slot keys `operation_form` lists: `<location>:<name>`, location `path`, `query`, `header` or `body`; nested body fields use dots.

```json
{"id":"fabric/567","input":{"path:workspaceId":"<workspace id>","query:recursive":false}}
{"id":"fabric/304","input":{"path:workspaceId":"<workspace id>","body:displayName":"Archive"}}
{"id":"fabric/509","input":{"path:workspaceId":"<workspace id>","body:displayName":"Loader","body:definition.format":"ipynb"}}
```

- Give every required slot; leave an optional slot out to use the service default.
- Each value has the type the form shows. Where the form lists `permitted_values`, use one of them.
- A slot goes in only one of `input`, `from_result` or `from_file`.
- Error `compose_refused`: nothing was sent. Each `violations[]` entry names a `key` and a `code`: `missing_required` (add it), `unknown_member` (not a slot key of this operation), `wrong_type` (use the form's type), `constraint_violated` (`bound` names the rule, e.g. `format`).
