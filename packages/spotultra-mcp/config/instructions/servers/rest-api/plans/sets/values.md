`none_of` also selects records that have no such field, and `contains` also matches inside longer words ("Test" selects "Contest"): show the user what a condition selected before a write.

## Part of a text

A `set` question lists `starts_with`, `ends_with` and `contains` under `operators` for each text condition that takes them: conditions whose `compare` is `value`, except the few that are exact values (a time zone ID, for example), which list only `any_of` and `none_of`.

- One key only, holding the fragment as text. There are no wildcards and no patterns: `*` and `%` are compared as the characters they are. "Starts with A and ends with Z" on one field cannot be stated.
- Case, outer spaces and the Unicode form are ignored, on the fragment and on the record's text, as for a whole value. `contains` "Test" also selects "Contest" and "Latest": say so to the person when it matters.
- A record without the field, or whose field is not text, is not selected. Many records have no name; "every connection whose name contains X" never selects them.
- The fragment must stand in `said` as a separate piece of text, written as the user wrote it: "Test" is refused when the user said "Testing", and a letter that only occurs inside other words is refused. The refusal says which it is: the text is not in the user's words at all, or it stands only inside a longer word. Separators are not ignored here, unlike a whole value. Never shorten or extend what the user said.
- Use it only when the user asked for part of a text ("contains", "starts with", "ends with", "beginning with"). When they named a value ("the workspace named Test", "type File"), state the plain value. The server cannot tell which the user meant; the confirmation shows their words beside how the condition was read.
- An excluded fragment that no record has stops the run with `exclusion_unmatched`, as an excluded value does.
- It works on a field inside a list of the record (some element's text contains the fragment) and inside a `child_list` condition.
- It is never sent as a filter to the service: the list is read to its end and the fragment compared with each record.
- A fragment no record has is an empty set. In a plan with a write the run stops with `empty_set`, lists values the list holds, and sends nothing. In a plan that only reads, nothing found is an answer, not a stop: the run ends `completed` with a `total` of 0 and the same sentence under `notes`. A plain value that records hold only inside a longer text also gives an empty set; the stop or the note then says how many records contain it and that part of a text is stated with `contains`. Ask the user which they meant before planning again.
- The confirmation lists the selected records by name with their count, and under `conditions_read_as` one sentence for every stated condition, whatever its form ("displayName contains \"Test\", ignoring case and outer spaces"). Show it to the user: a short fragment can select far more records than they expect.
- Naming one record with `match` takes no fragment: `match` is the whole value, and part of a value matches nothing. To act on one record by part of its name, ask the user for the full name, or let a set with a fragment show what it selects.

## Or and except

A `set` question lists `any_of` and `none_of` under `operators` for each condition that takes them: conditions whose `compare` is `identity`, `fixed_values` or `value`.

- Each entry of the list is one value, stated as a single value is: a value, an ID, or `{"match":{...}}` for a record of another list. Every one must appear in `said`. A bare list in place of the object is refused, and so is a list or another `any_of`/`none_of` inside the list.
- `none_of` selects a record whose value equals none of them. **A record without the field is selected too**: "except the File ones" includes a connection that has no type. Tell the person when that matters.
- On a field inside a list of the record (`tags[].displayName`), `any_of` means some element has one of the values, and `none_of` means **no element has any of them**; a record whose list is empty or missing is selected by `none_of`. `none_of` cannot stand beside another condition on the same list; it is refused with the reason.
- Conditions on different fields must all hold. "Or" between two different fields ("type is File or the name is Test") cannot be stated: plan each as its own run.
- A word that maps to no allowed value, or a name that matches no record or several, is asked about at that value's own ref, `<condition ref>/each:<index>`. Answer that ref; the other values stay.
- These conditions are never sent as a filter to the service: the list is read to its end and the condition applied to its records.
- An excluded text value that no record has stops the run with `exclusion_unmatched` and sends nothing, because leaving out a value that is not there would select every record that meets the other conditions. The stop says how many records that is and lists the values the list holds, those records' values first: check the spelling with the person and plan again. An included value that no record has is reported in `notes`, and the set holds what the other values matched.
- The confirmation shows `records_read` beside `count`, and under `conditions_read_as` one sentence for each condition. A condition that also selects records without the field says how many of the selected records have none. Show both to the person before an "except" write: it can select far more records than they expect.
- Not taken: `none_of` inside a `child_list` condition (use `any_of` with the values to include, or do not plan it), either word on a condition that is looked up for each record (its entry lists no `operators`), and either word on a date or number.
