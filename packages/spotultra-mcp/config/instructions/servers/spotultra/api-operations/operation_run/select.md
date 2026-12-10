Start only. Fields of the goal's records to return; dotted for nested. Default: every field. Valid names are the goal operation's `selectable_response_paths` (`operation_describe`); an unknown name is refused with the valid ones.

```json
"select":["displayName","id","type"]
"select":["displayName","owner.email"]
```
