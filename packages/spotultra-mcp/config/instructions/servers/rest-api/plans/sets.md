A set selects only by conditions the user stated, and its confirmation is the user's yes to the records it shows, never yours.

The conditions a list can be selected by are not repeated in every question. The plan carries them once under `lists`, keyed by the list's operation, with the texts that explain several values, part of a text, bounds and lists read for each record. A question that takes a `set` names its list under `set.conditions_in`: read the conditions there. A run that stops on such a question carries the same `lists`. Only lists that a remaining question or a goal's unanswered own list (`read_conditions`) refers to are carried; a run carries only those its questions refer to. The texts that explain the forms are carried once under `condition_forms.texts`, and each list names the ones that apply to it under `forms`. `condition_forms.sha256` names that wording: send it back as `condition_forms_seen` on a later `operation_plan` call while you still have the texts, and they are left out; any change of wording sends them again. A list of allowed values that appears more than once is carried once under `value_sets`, and a condition that uses it has `values_in` naming it in place of `values` and `meanings`. A `child_list` condition is one short row; `servers/rest-api/plans/sets/child-lists` says how to see its conditions. A goal that reads a list shows the conditions stated on it under its step's `where`, with `mapped_from` where a word was read as an allowed value: check them against the person's words before running.

## Stating conditions

- A condition whose name contains `[]`, such as `"tags[].displayName"` or `"admins[]"`, reads a field inside a list on the record: the record is selected when an element has the value, and a record whose list is empty or missing is not.
- Conditions inside the same list must all be met by one element of it.
- A condition whose value is another record (its compare is identity) takes the record's ID as a plain string, compared with each record as stated, or its name as `{"match":{...}}`, looked up in that record's list.
- Several values for one condition, or values to leave out, are stated with `any_of` or `none_of`, described in `servers/rest-api/plans/sets/values`.
- A text condition (its compare is `value`) is compared with the whole text when it is given as a plain value; part of a text is stated with `starts_with`, `ends_with` or `contains`, described in `servers/rest-api/plans/sets/values`.
- A condition whose compare is `date` or `number` is stated as an object, described in `servers/rest-api/plans/sets/dates-and-missing`.
- A condition whose compare is `child_list` is about another list read for each record, described in `servers/rest-api/plans/sets/child-lists`.

## Which of these have …

A read goal that returns one list can return only the records that meet conditions. The plan offers it under `read_conditions`, with the ref to answer (`g1/list`) and the list whose conditions apply (`conditions_in`).

- Answer that ref as a set: `{"from":"person","said":"which capacities are paused","set":{"where":{"state":"Paused"}}}`.
- The run reads the whole list, keeps the records that meet the conditions, and reports `conditions_read_as` (one sentence for each condition), `total` (the records kept) and `records_read` (the records read).
- When no record meets them the run ends `completed`: `result.total` is 0, `records_read` says how many records were read, and `notes` holds the sentence with the values the list does hold for that field. Nothing is wrong with the list: tell the user none was found, and offer the values that are there when they look like what the user meant. The same holds when the read is repeated over a set and no parent has a matching record, or when the set of parents itself is empty. A condition on a member the list returns for no record is different: that stops with `member_not_returned`.
- This is how a question about a list is asked when no later operation takes one of its records.

## In a confirmation

- `set.unreadable` lists conditions on a date or number where some records hold a value this server cannot compare (another date format, a word for a number): how many, of how many that have a value, with an example. Tell the user; when every value is unreadable the run stops with `values_unreadable` instead of showing an empty or misleading set.
- `set.gone` lists parent records that no longer existed when their inner list was read (someone deleted them meanwhile): they contribute nothing and the run goes on. Tell the user which. Any other failure of such a read stops the run.
