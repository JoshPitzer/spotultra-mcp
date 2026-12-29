Forms used less often. The others are in the tool instructions.

- `answers_refused` names every refused answer in `message`, by ref, and lists the questions still open. `refused_answers`, by ref: the names it may use in `members`, or what a step returns in `returns`: a name inside another is joined to it with a dot.
- `file`: a relative path is looked up in the default folder for files to send, whose path `spotultra_status` shows under `files_to_send`. A `fill` value brings no quotes: write any it needs around the text in the file.
- `set_of_files`: one request per file, with paths as for `file`. A file from another folder is named from that folder on, such as `exports/a.json`. `{"set":{"folder":"exports"}}` or `{"set":{"files":["a.json","b.json"]}}`
- `from_record` `{set, members}`: for each record of that set, copy one of those members. `{"from_record":{"set":"g1/path_parameters:notebookId","member":"displayName"}}`. On an input that takes an ID, `set` is another ref that names one record and the ID is read from that record's member, both from a row of the `record_sources` key the form's `from_record` gives, never the ref's own: `{"from_record":{"set":"<set>","member":"<member>"}}`.
- `default_elements` (beside `default_when`): only those list elements are filled. Answer `value` as a list: `null` at each of them, the person's value at every other element.
- `one_of` `[refs]`: the request needs at least one of them, or exactly one where `ask` says so: answer those the person's words cover. A ref no other key lists stands for every ref under it.
- `accepts`: the forms a `value` must take, such as `guid`; a name is not one of them, so ask the person for the value.
- `each_element`: the allowed values apply to each element of a list value.
- Beside a list written with `each`, an answer to a member or a `choice:` of its elements fills the elements that leave it out: one value, or a list with one for each element. It is refused where an element states another value or the list is too short. A list whose elements hold only the choice gets one element wherever it is left out.
- In an element, `[]` as a list of objects is sent as an empty list; leave the list out to send none.
- `members` and `opened_by` beside a `branch` under `optional`: a choice not yet open. Answering `opened_by`, the choice's ref with a `branch`, or one of `members` opens it.
