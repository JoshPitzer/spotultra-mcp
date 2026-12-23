Forms used less often. The others are in the tool instructions.

- A refused answer lists the names it may use in `members`, or what a step returns in `returns`: a name inside another is joined to it with a dot.
- `file`: a relative path is looked up in the default folder, `files_to_send`. A `fill` value brings no quotes: write any it needs around the text in the file.
- `set_of_files`: one request per file, with paths as for `file`. A file from another folder is named from that folder on, such as `exports/a.json`. `{"set":{"folder":"exports"}}` or `{"set":{"files":["a.json","b.json"]}}`
- `from_record` `{set, members}`: for each record of that set, copy one of those members. `{"from_record":{"set":"g1/path_parameters:notebookId","member":"displayName"}}`. On an input that takes an ID, `set` is another ref that names one record and the ID is read from that record's member, both as the ref's `from_record` rows list them: `{"from_record":{"set":"<set>","member":"<member>"}}`.
- `default_elements` (beside `default_when`): only those list elements are filled. Answer `value` as a list: `null` at each of them, the person's value at every other element.
- `one_of` `[refs]`: the request needs at least one of them: answer those the person's words cover.
- `accepts`: the forms a `value` must take, such as `guid`; a name is not one of them, so ask the person for the value.
- `each_element`: the allowed values apply to each element of a list value.
- `members` and `opened_by` beside a `branch` under `optional`: a choice not yet open. Answering `opened_by`, the choice's ref with a `branch`, or one of `members` opens it.
