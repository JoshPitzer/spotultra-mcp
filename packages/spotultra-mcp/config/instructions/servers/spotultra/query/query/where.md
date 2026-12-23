Keeps only the rows that meet every condition. The statement is not run again when `result` is given.

```json
{"result":"<result>","where":[{"column":"Region","equals":"East"}]}
{"result":"<result>","where":[{"column":"Name","contains":"north"},{"column":"Year","equals":2026}]}
```

- `column`: a name from `columns`, spelled exactly the same. When several columns have the name, one of them has to match.
- `equals`: the same value and type, and the same case. SQL cells are all text: send `"5"`, not `5`.
- `contains`: part of a text, a number or a boolean, any case.
- One of `equals` or `contains` in each condition.
- Error `column_unknown`: `columns` lists the table's columns.
