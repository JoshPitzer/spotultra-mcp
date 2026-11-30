The `where` form of a `child_list` condition selects a record when at least one child meets the predicate. The `count_where` and `latest_where` forms described in `values` have separate count and recency semantics.

Some records have a list of their own that only a second read returns: a dataset's refresh history, a workspace's items. A `set` question lists each such list as a condition whose `compare` is `child_list`.

- `where` selects any matching child. For "datasets whose last refresh failed", use `latest_where` only when discovery advertises source ordering; it selects the newest child first, then tests status. A history or tie without enough ordering evidence remains undetermined.
- Inside `where`, use the conditions the question lists for that list, each in its own form: a value, `any_of` or a text fragment where the condition lists it, or the date and number operators. Every value must be in `said`, as elsewhere. The entry of such a list gives the names of its conditions; `operation_describe` of the list's operation shows how each is compared, and an answer that names a condition the list does not have is refused with the names it has.
- It can stand beside the record's own conditions in the same `where`. Those are applied first.
- The run reads the list once for each record left, so a large set costs many reads. The list's step in the run reports how many reads it made (`reads`), how many records they returned (`records_read`), and how many parent records were read and matched. A target selected through such a list shows under `matched_in` the records of that list that met the conditions (how many, and the first few with their values), so the user sees why it was selected. A run that pauses with `read_budget`, or on its time budget, is continued with `continue`; nothing is read twice and nothing has been written by then unless the run's steps say so.
- A list the service returns only in part by default, such as a refresh history limited to its most recent entries, is tested over what it returns.

## Has none

"Has no record in that list" is stated with `none`; `absent`, for a field of the record itself, is in `servers/rest-api/plans/sets/dates-and-missing`.

| Meaning | Form |
| --- | --- |
| It has no such record ("pipelines with no failed run") | `{"<that list's operation>":{"none":{"status":"Failed"}}}`; a record with no record in that list is selected as well |

- With `none`, a record whose list could not be read to its end is never taken as having none: the run stops.
- The confirmation says in words which was read. Show it: "has none" can select far more records than a person expects.
