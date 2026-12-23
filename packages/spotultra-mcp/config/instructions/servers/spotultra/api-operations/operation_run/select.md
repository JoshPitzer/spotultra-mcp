At the start only: fields of the goal's records to return, dotted for nested. Default: every field.

```json
{"goal":{"operations":["power-bi/174"]},"answers":{"g1/path_parameters:groupId":{"match":{"name":"Sales"}},"g1/path_parameters:datasetId":{"set":"all"}},"select":["datasourceType","connectionDetails.server"],"start_token":"p4d1"}
```

- Valid names are the members the plan lists under the list's `conditions`, and the goal operation's `response_variants` `selectable_paths` (`operation_form`); an unknown name is refused with the valid ones in `returns`, where a name inside another is joined to it with a dot.
