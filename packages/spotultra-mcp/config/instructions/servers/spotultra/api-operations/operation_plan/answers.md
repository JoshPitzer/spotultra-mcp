Forms used less often. The others are in the tool instructions.

- `each` (an input holding several IDs, or a `written_lists` list): one object per element. `{"each":[{"id":"<id>"},{"match":{"displayName":"B"}}]}`. In a `written_lists` row every member is written as its plain value, never as `{"value":...}`; a file member takes `{"file":"<path>"}`, and where the service takes base64 (e.g. `payloadType` `InlineBase64`) the file's bytes are encoded for you while typed text must already be base64: `{"each":[{"path":"notebook-content.ipynb","payload":{"file":"loader.ipynb"},"payloadType":"InlineBase64"}]}`
- `file`: the content of a file, read where it is. Give its full path; a relative path is looked up in the default folder, `files_to_send`. `{"file":"/<folder>/definition.json"}`
- `set_of_files`: one request per file, with paths as for `file`. A file from another folder is named from that folder on, such as `exports/a.json`. `{"set":{"folder":"exports"}}` or `{"set":{"files":["a.json","b.json"]}}`
- `from_record` `{set, members}`: for each record of that set, copy one of those members. `{"from_record":{"set":"g1/path_parameters:notebookId","member":"displayName"}}`. On an input that takes an ID, `set` is another ref that names one record and the ID is read from that record's member, both as the ref's `from_record` rows list them: `{"from_record":{"set":"<set>","member":"<member>"}}`.
- `default_elements` (beside `default_when`): only those list elements are filled. Answer `value` as a list: `null` at each of them, the person's value at every other element.
- `one_of` `[refs]`: the request needs at least one of them: answer those the person's words cover.
- `accepts`: the forms a `value` must take, such as `guid`; a name is not one of them, so ask the person for the value.
- `each_element`: the allowed values apply to each element of a list value.
- `members` and `opened_by` beside a `branch` under `optional`: a choice not yet open. Answering `opened_by`, the choice's ref with a `branch`, or one of `members` opens it.
