Tell the user the bound you resolved, and show how the confirmation read each condition: a bound or "has none" can select far more records than a person expects.

## Date and number conditions

A `set` question lists each condition with its `compare`. A condition whose `compare` is `date` or `number` also lists its `operators`, and it is stated as an object, never as a bare value:

| Meaning | Form |
| --- | --- |
| A range | one lower and one upper bound together: `{"after":"2023-12-31","before":"2025-01-01"}` is "in 2024" |

- A date-time that names no zone is read in UTC. The confirmation states each bound in words with the instant it was resolved to; read that sentence to the user.
- A record whose field is missing or `null` meets no bound. "Not used since January" usually also means "or never used": ask the person, and add `or_absent` when they mean both.
- A value that cannot be read as a date or a number meets no bound.
- A bound need not appear in `said`. Convert what the person said ("since January", "older than 90 days") to an absolute date or number yourself when you plan, and tell the person the resolved bound: the confirmation shows it next to their words, with the count and names of the selected records, before anything is written.
- There is no "equal to" for a date or a number, and these conditions are never sent as a filter to the service: the list is read to its end and the bound is applied to its records.

## Has none

The text for this form is `absent` under `condition_forms.texts`, which a plan leaves out when its `condition_forms_seen` matches: use the copy you already have.

| Meaning | Form |
| --- | --- |
| No element of a list inside the record has one ("items with no tag") | `{"tags[].displayName":{"absent":true}}`; a record whose list is empty or missing is selected |

- `absent` is taken by every condition: text, a record's ID, an allowed value, a date, a number. It selects a record whose field is missing or null, and for anything but a date or a number also an empty text.
- It stands alone: not beside a value, a bound or a fragment, and not inside `any_of` or `none_of`. A refusal names the forms the condition does take.
- It is never sent to the service as a filter: the list is read to its end.
- The confirmation says in words which was read. Show it: "has none" can select far more records than a person expects.
