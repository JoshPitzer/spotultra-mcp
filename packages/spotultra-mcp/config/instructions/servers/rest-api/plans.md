Some requests cannot be met by one REST call with values you already hold. The operation may need an ID for something the user named, every record that meets a condition, or several operations in turn. Do not chain single calls and copy IDs between them yourself. Plan the request: the server works backward from the operation that achieves the outcome, looks up what the user named, and carries values from step to step.

Make a single call when you already hold every input the operation needs. Plan instead when any input must be looked up first, when the outcome takes more than one operation, or when it applies to a set of records.

## Before planning

Establish what the user needs, in their own words. The plan carries it. Do not fill gaps with assumptions. A name, a value, a choice or a scope the user did not state is a question for the user, not a default.

## Planning

1. Find the operation that achieves the outcome. When each record needs more than one operation, name them in the order they run for that record, and agree that sequence with the user when it changes what happens to their data. An operation that runs once before the others and returns what they need (create a folder, then move every report into it) is named first; see "A step that runs once before a set".
2. Plan the goal. Every input comes back showing where its value comes from. What is still missing comes back as questions, each saying why it is needed and what form the answer takes. Two more lists come back when they apply:
   - `optional`: inputs the operation accepts but does not require (they are listed here only, not also under `inputs`), each with its ref, its kind, for a record the members it can be matched by, and for an input with allowed values those values (and `meanings`, the names the corpus gives a value, where it gives any; a value can have several). Nothing asks about these. When the user's words cover one (a capacity, a folder, a description), answer its ref like any question.
   - `proposed`: inputs the plan filled by itself with a value an earlier goal operation returns (for example the workspace a previous step creates). Check each against the user's words. When the user meant a different, existing record, answer that ref and your answer replaces the proposal. An entry with `content` is a whole body input (an item definition, for example) copied unchanged from what the earlier goal operation named in `content.from` returns; see "Content from an earlier operation".
3. Answer from what the user said, putting their own words in `said`. `said` is the user's words as they said them, never your paraphrase and never a value you chose; marking a value as the user's when they did not state it is a false statement, not a default. Name a record the way the user named it, as member-value pairs on the members the question offers. Do not pass loose words. A name, ID or other value that identifies something is refused unless it appears in the user's words, and any value marked as your own is refused, except options that only shape the response.
4. Plan again with the answers until no question remains. An input marked blocked cannot be supplied through this server; tell the user why.

A value is checked when the plan is made against what its input can take (a GUID, a format, a length, an allowed value). One that cannot be sent is refused there with `answer_form_invalid`, naming what is wrong, before anything is read. A name given where an ID is needed is refused this way: name the record with `match` instead, or follow what the refusal says.

The conditions a list can be selected by are not repeated in every question. The plan carries them once under `lists`, keyed by the list's operation, with the texts that explain several values, part of a text, bounds and lists read for each record. A question that takes a `set` names its list under `set.conditions_in`: read the conditions there. A run that stops on such a question carries the same `lists`. Only lists a remaining question refers to are carried. The texts that explain the forms are carried once under `condition_forms`, and each list names the ones that apply to it under `forms`. A list read for each record (a `child_list` condition) is listed by its key and its list's name only; its own conditions are in `operation_describe` of that list's operation, under `value_sources.lists`.

Two more parts of a plan:

- A question of kind `choice` whose `answer_forms` holds `one_of` means the request cannot be sent without one of the listed inputs (the parts of a definition, the entries of a schedule) and nothing was given for any. It is not answered itself: answer one or more of the refs it lists, from the user's words.
- `copied_from_record` groups inputs whose values are copied from the record selected for another input (`record_of` and the refs). They are not in `inputs` and are never asked for.

## Answer forms

`answers` is keyed by ref. Every answer has `from` and exactly one form. `from` is `person` (with `said`), `run` (a token a run returned) or `client` (accepted only for options that shape the response). The question's `answer_forms` says which forms that input takes.

| Form | Use it for | Shape |
| --- | --- | --- |
| `match` | One record the user named | `{"from":"person","said":"...","match":{"displayName":"ABC"}}`, using only the members the question lists under `match` and `narrow_by`. A record can be named by more than its name: `{"match":{"connectionDetails.type":"MySql"}}` for "the MySql connection", with a nested member written by its dotted name. Several pairs must all match. Each value must appear in `said`. Matching is whole-value equality, ignoring case; part of a value matches nothing. A `narrow_by` member takes one of the allowed values the question lists, or the user's word for it. |
| `id` | One record the user gave by ID | `{"from":"person","said":"...","id":"<the id>"}`. The ID must appear in `said`; an ID inside a URL the user gave counts. |
| `token` | A record or handle a run returned | `{"from":"person","said":"...","token":"<token>"}` for the user's choice among candidates, or `"from":"run"` for a handle. Pass the token unchanged. |
| `set` | Every record, or every record that meets conditions | `"set":"all"` or `"set":{"where":{"type":"Report"}}`, with `where` naming only the conditions the question lists. A condition whose name contains `[]`, such as `"tags[].displayName"` or `"admins[]"`, reads a field inside a list on the record: the record is selected when an element has the value, and a record whose list is empty or missing is not. Conditions inside the same list must all be met by one element of it. A condition whose value is another record (its compare is identity) takes the record's ID as a plain string, compared with each record as stated, or its name as `{"match":{...}}`, looked up in that record's list. Several values for one condition, or values to leave out, are stated with `any_of` or `none_of`, described under "Or and except" below. A text condition (its compare is `value`) is compared with the whole text when it is given as a plain value; part of a text is stated with `starts_with`, `ends_with` or `contains`, described under "Part of a text" below. A condition whose compare is `date` or `number` is stated as an object, described under "Date and number conditions" below. A condition whose compare is `child_list` is about another list read for each record, described under "Conditions on a list read for each record" below. Goal inputs only. |
| `each` | Several named records for an input that takes a list | `"each":[{"match":{...}},{"id":"..."}]`. Only where the question offers `each`. |
| `same_as` | The same record as another input of the plan | `"same_as":"g1/path_parameters:workspaceId"`. The target must be read from the same list; the question lists the valid targets. |
| `value` | A free value or one of a fixed list | `"value":"ABC"`. A name or other identifying value must appear in `said`. A word for one of the allowed values is mapped through `meanings` first (a value can have several names: "dataset" is `SemanticModel`, "machine learning model" is `MLModel`), then through the value itself and its words ("data pipeline"), a word that ends in them ("Power BI report" is `Report`, "a paginated report" is `PaginatedReport`), and its last word ("pipeline"). A number that is a code is given as the number or by the name the question lists (a goal status 2 or "At risk"). An allowed value is taken only when the user's own words state it or one of its names; see "When the user's words do not settle a value" below. A word that was mapped is shown beside its value in the confirmation (`SemanticModel (from the word "dataset")`). |
| `file` | A text too long to pass, taken from a file the user named | `{"from":"person","said":"...","file":"notebooks/big.ipynb"}`, only where the question's `answer_forms` offers `file` (a request-body input the user writes). See "A value from a file". |
| `branch` | Which alternative of a choice | `"branch":"<name or value>"`, one of the branches the question lists. |
| `from_record` | A value taken from each record of the set | `"from_record":{"set":"<the set's ref>","member":"displayName"}`, for an input of a step that repeats over the set. With a set inside a set, the question also offers the outer set under `outer`: name its ref to take the value from the outer record. |

## Fields deep inside a record

A `set` question names each condition by its path from the record, however deep the field lies: `principal.userDetails.userPrincipalName`, `properties.sqlEndpointProperties.provisioningStatus`. Use the name exactly as the question gives it, in the form its `compare` takes.

- A record that has no such field is never selected. A role assignment given to a group has no `principal.userDetails`, so a condition on the sign-in name leaves it out; that is not an error.
- A condition marked with `gap` (`principal.servicePrincipalDetails.aadAppId`, `external:microsoft-entra`) names something no list here can look up. State it as the exact value the person gave, such as the application ID; a name is refused. A condition that also shows `lookup` is the exception; see "People, groups and service principals".
- Text is compared as a whole value, ignoring case and outer spaces, as everywhere else, unless it is stated as part of a text (below).

## People, groups and service principals

Some operations take a principal only as its Microsoft Entra object ID (`principal.id`), and some lists can be selected by who holds a role. Where another operation makes the same change and takes a user's sign-in name (email address), the plan question names that operation (for a workspace role, for example, `power-bi/245`); take the operation from the question, not from this page. Use that operation when the user named a user by email address and no object ID is known, even when a Microsoft server offers a tool for the same change: Fabric's own tool for a workspace role takes only an object ID. It applies to users only; a group or a service principal has no such operation.

Whether a name can be looked up depends on the optional directory lookup, which the user chooses at setup. `spotultra_status` reports it under `directory_lookup`, kind by kind (`users`, `groups`, `service_principals`).

- The plan asks for the kind of principal first (`principal.type`). The ID is not asked until the kind is known.
- **Lookup enabled for that kind.** The question offers `match` with the members a principal of that kind can be named by: `{"from":"person","said":"...","match":{"userPrincipalName":"kelly@example.com"}}`, or `displayName` or `mail`. Use `mail` for a guest, whose sign-in name is not the address people know. The name is sent to the directory as a filter, so only matching principals are read. Several principals with the same name stop the run and are shown as candidates; none is ever picked. An object ID the user states is still accepted, as `value`, and is used as stated without a lookup.
- **Lookup not enabled.** The question says so and gives the ways forward for that kind of principal; tell the user all of them. For a user where a counterpart exists there are three: give the object ID exactly as the user states it; plan the operation the question names, which takes the sign-in name; or enable the directory lookup in setup. For a group, a service principal, or a user with no counterpart there are two: the object ID, or enabling the lookup. A `match` is refused, and so is a name passed as `value`, when the plan is made. Never compose, guess or search for the ID yourself.
- **A kind with no directory list** (the entire tenant, a service principal profile): only the exact ID as the user states it.
- **In a set.** A condition on a principal's ID that shows `lookup` takes `{"match":{...}}` when the condition named by `lookup.by` (the principal's type) is stated in the same `where` with one kind listed under `lookup.match`: `"where":{"principal.type":"User","principal.id":{"match":{"userPrincipalName":"kelly@example.com"}}}`. Without `lookup`, or without the type, state the exact ID as text.

## Part of a text

A `set` question lists `starts_with`, `ends_with` and `contains` under `operators` for each text condition that takes them: conditions whose `compare` is `value`, except the few that are exact values (a time zone ID, for example), which list only `any_of` and `none_of`.

| Meaning | Form |
| --- | --- |
| The text contains a fragment ("whose name contains Test") | `"set":{"where":{"displayName":{"contains":"Test"}}}` |
| The text starts with it ("whose path starts with C:\Users") | `{"starts_with":"C:\\Users"}` |
| The text ends with it ("ending in -old") | `{"ends_with":"-old"}` |

- One key only, holding the fragment as text. There are no wildcards and no patterns: `*` and `%` are compared as the characters they are. "Starts with A and ends with Z" on one field cannot be stated.
- Case, outer spaces and the Unicode form are ignored, on the fragment and on the record's text, as for a whole value. `contains` "Test" also selects "Contest" and "Latest": say so to the person when it matters.
- A record without the field, or whose field is not text, is not selected. Many records have no name; "every connection whose name contains X" never selects them.
- The fragment must stand in `said` as a separate piece of text, written as the user wrote it: "Test" is refused when the user said "Testing", and a letter that only occurs inside other words is refused. The refusal says which it is: the text is not in the user's words at all, or it stands only inside a longer word. Separators are not ignored here, unlike a whole value. Never shorten or extend what the user said.
- Use it only when the user asked for part of a text ("contains", "starts with", "ends with", "beginning with"). When they named a value ("the workspace named Test", "type File"), state the plain value. The server cannot tell which the user meant; the confirmation shows their words beside how the condition was read.
- A fragment may be an entry of `any_of` or `none_of`: `{"any_of":["Lake",{"starts_with":"Test"}]}`, `{"none_of":[{"contains":"Test"}]}` for "except those whose name contains Test". An excluded fragment that no record has stops the run with `exclusion_unmatched`, as an excluded value does.
- It works on a field inside a list of the record (some element's text contains the fragment) and inside a `child_list` condition.
- It is never sent as a filter to the service: the list is read to its end and the fragment compared with each record.
- A fragment no record has is an empty set. In a plan with a write the run stops with `empty_set`, lists values the list holds, and sends nothing. In a plan that only reads, nothing found is an answer, not a stop: the run ends `completed` with a `total` of 0 and the same sentence under `notes`. A plain value that records hold only inside a longer text also gives an empty set; the stop or the note then says how many records contain it and that part of a text is stated with `contains`. Ask the user which they meant before planning again.
- The confirmation lists the selected records by name with their count, and under `conditions_read_as` one sentence for every stated condition, whatever its form ("displayName contains \"Test\", ignoring case and outer spaces"). Show it to the user: a short fragment can select far more records than they expect.
- Naming one record with `match` takes no fragment: `match` is the whole value, and part of a value matches nothing. To act on one record by part of its name, ask the user for the full name, or let a set with a fragment show what it selects.

## Or and except

A `set` question lists `any_of` and `none_of` under `operators` for each condition that takes them: conditions whose `compare` is `identity`, `fixed_values` or `value`.

| Meaning | Form |
| --- | --- |
| One of several values ("File or Folder") | `"set":{"where":{"connectionDetails.type":{"any_of":["File","Folder"]}}}` |
| Every record except some ("except the Azure Data Lake ones") | `"set":{"where":{"connectionDetails.type":{"none_of":["AzureDataLakeStorage"]}}}` |

- Each entry of the list is one value, stated as a single value is: a value, an ID, or `{"match":{...}}` for a record of another list. Every one must appear in `said`. A bare list in place of the object is refused, and so is a list or another `any_of`/`none_of` inside the list.
- `any_of` selects a record whose value equals one of them. A record without the field is not selected.
- `none_of` selects a record whose value equals none of them. **A record without the field is selected too**: "except the File ones" includes a connection that has no type. Tell the person when that matters.
- On a field inside a list of the record (`tags[].displayName`), `any_of` means some element has one of the values, and `none_of` means **no element has any of them**; a record whose list is empty or missing is selected by `none_of`. `none_of` cannot stand beside another condition on the same list; it is refused with the reason.
- One condition takes one of the two, not both. Conditions on different fields must all hold. "Or" between two different fields ("type is File or the name is Test") cannot be stated: plan each as its own run.
- A word that maps to no allowed value, or a name that matches no record or several, is asked about at that value's own ref, `<condition ref>/each:<index>`. Answer that ref; the other values stay.
- These conditions are never sent as a filter to the service: the list is read to its end and the condition applied to its records.
- An excluded text value that no record has stops the run with `exclusion_unmatched` and sends nothing, because leaving out a value that is not there would select every record that meets the other conditions. The stop says how many records that is and lists the values the list holds, those records' values first: check the spelling with the person and plan again. An included value that no record has is reported in `notes`, and the set holds what the other values matched.
- The confirmation shows `records_read` beside `count`, and under `conditions_read_as` one sentence for each condition. A condition that also selects records without the field says how many of the selected records have none. Show both to the person before an "except" write: it can select far more records than they expect.
- Not taken: `none_of` inside a `child_list` condition (use `any_of` with the values to include, or do not plan it), either word on a condition that is looked up for each record (its entry lists no `operators`), and either word on a date or number.

## When the user's words do not settle a value

You work with the user, so when their words do not say which allowed value is meant, the plan does not guess and you must not choose: ask the user.

This applies to every input and condition with a fixed list of allowed values, and to every choice between kinds. The plan comes back not runnable, with a question whose `answer_forms` carries `clarify`:

- `ask_the_person`: the question to put to the user, in words they can answer ("For notifyOption, which do you mean: NoNotification, MailOnFailure or MailOnCompletion?"). Say it in the user's language and your own plain wording.
- `why`: what was unclear. The value you gave does not stand in their words (a paraphrase such as "don't send any notification"); or their word fits several values ("model"); or it is none of the values.
- `values`, with `meanings` where the corpus names them: every allowed value, the likely ones first.
- `likely`: the values the user's words come close to. They are a suggestion to put to the user ("did you mean …?"), never a choice already made.

Then answer the question's ref with the value and the user's reply in `said`. The value is taken because it now stands in their words. Never answer it from your own reading of what they probably meant, and never repeat the same answer with other words of your own in `said`: `said` holds what the user said.

## Which of these have …

A read goal that returns one list can return only the records that meet conditions. The plan offers it under `read_conditions`, with the ref to answer (`g1/list`) and the list whose conditions apply (`conditions_in`).

- Answer that ref as a set: `{"from":"person","said":"which capacities are paused","set":{"where":{"state":"Paused"}}}`. Every form a set takes is taken: several values, part of a text, bounds, `absent`, a list read for each record with `where` or `none`.
- It is optional. Without it the read returns every record.
- The run reads the whole list, keeps the records that meet the conditions, and reports `conditions_read_as` (one sentence for each condition), `total` (the records kept) and `records_read` (the records read).
- When no record meets them the run ends `completed`: `result.total` is 0, `records_read` says how many records were read, and `notes` holds the sentence with the values the list does hold for that field. Nothing is wrong with the list: tell the user none was found, and offer the values that are there when they look like what the user meant. The same holds when the read is repeated over a set and no parent has a matching record, or when the set of parents itself is empty. A condition on a member the list returns for no record is different: that stops with `member_not_returned`.
- This is how a question about a list is asked when no later operation takes one of its records.

## One record named by a date, a number or a type

`match` names one record. Besides the members a question lists under `match` and `narrow_by`, it takes the members under `match_also`: dates, numbers and members with allowed values of the same list.

| Meaning | Form |
| --- | --- |
| "the goal that ends on 31 December" | `"match":{"completionDate":"2026-12-31"}` (any time on that day in UTC; a date-time names an instant) |
| "the stage with order 1" | `"match":{"order":1}` |
| "the lakehouse named Sales" | `"match":{"displayName":"Sales","type":"lakehouse"}` |

- One record that fits is taken. Several stop the run with the candidates, as for a name; none is picked. Use this, not a set, when the user's words name one record: a set goes to a confirmation for however many match.
- A date or number need not stand in `said` literally (the user says "31 December"); an allowed value and a name must.

## A list the person writes

A list of the request body whose elements the user writes (the parts of a definition, the rows of a table) is answered as a whole. The plan lists such lists under `written_lists`, each with its ref, the members an element holds, and under `files` the members that take a file.

- Answer the list's ref with `each`, one object for each element: `"g1/body:definition.parts":{"from":"person","said":"create it from notebook.ipynb","each":[{"path":"notebook-content.ipynb","payloadType":"InlineBase64","payload":{"file":"notebook.ipynb"}}]}`.
- A member under `files` takes `{"file":"<path>"}` in place of a text; see "A value from a file" for the folder. In one list a member is a file in every element or in none.
- Values the user must state (a name, an allowed value) must each stand in `said`, as for any answer.
- When a write is planned with nothing for the input that holds its content, the plan says so under `without_content`. Tell the user: as planned, the item is created without it. When the user's words name a file or content, answer it; do not run the plan as it is.

## Has none

"Has no", "without", "not assigned", "never" are stated with `absent` or `none`. Every list's `condition_forms` carries the text under `absent`.

| Meaning | Form |
| --- | --- |
| The record has no value for a field ("workspaces with no capacity", "items without a description") | `"set":{"where":{"capacityId":{"absent":true}}}` |
| No element of a list inside the record has one ("items with no tag") | `{"tags[].displayName":{"absent":true}}`; a record whose list is empty or missing is selected |
| The record has no record in a list read for each record ("datasets never refreshed") | `{"<that list's operation>":{"none":true}}` |
| It has no such record ("pipelines with no failed run") | `{"<that list's operation>":{"none":{"status":"Failed"}}}`; a record with no record in that list is selected as well |

- `absent` is taken by every condition: text, a record's ID, an allowed value, a date, a number. It selects a record whose field is missing or null, and for anything but a date or a number also an empty text.
- It stands alone: not beside a value, a bound or a fragment, and not inside `any_of` or `none_of`. A refusal names the forms the condition does take.
- It is never sent to the service as a filter: the list is read to its end.
- With `none`, a record whose list could not be read to its end is never taken as having none: the run stops.
- The confirmation says in words which was read. Show it: "has none" can select far more records than a person expects.

## A set inside a set

Two inputs of one goal operation may each take a `set` when the list of one is read under the records of the other: every role assignment of a person in every workspace, every report of every workspace. Answer both inputs with `set`; the order does not matter.

`"g1/path_parameters:workspaceId":{"from":"person","said":"every workspace","set":"all"}` with `"g1/path_parameters:workspaceRoleAssignmentId":{"from":"person","said":"remove kelly@example.com","set":{"where":{"principal.userDetails.userPrincipalName":"kelly@example.com"}}}`

- The plan's `set` names the inner set and, under `read_for_each_record_of`, the outer one. The goal operations repeat once for each inner record.
- The run reads the outer list once, then the inner list once for each outer record, and applies the inner conditions. An outer record with no matching inner record contributes nothing; that is not an error. No match under any outer record is an empty set, and nothing is sent.
- The confirmation groups the targets by outer record, with the count in each group and the total, and each target with the fields its list is shown by. Each list shows at most 50 entries; `group_count` and each group's `count` say how many there are. When a list returns only what the signed-in account can access, the confirmation says so under `scope`, naming the lists: "every workspace" means every workspace that account can see.
- Writes run one record at a time across all groups and stop at the first that does not complete. All groups stay in the same run. Continue that run if it pauses between batches.
- It costs one read per outer record. A run that pauses with `read_budget`, or on its time budget, is continued with `continue`; nothing is read twice. An inner read the service refuses for one outer record stops the whole run before anything is written, and names that record: narrow the outer set to the records the account may read.
- Refused with `plan_set_limit`: two sets that are not one inside the other, a third set, a set that fills a list input next to another set, and an inner set with a condition on another list (a `match` on an identity condition, or a `child_list` condition). Name the outer record instead, or plan each as its own run.

## Date and number conditions

A `set` question lists each condition with its `compare`. A condition whose `compare` is `date` or `number` also lists its `operators`, and it is stated as an object, never as a bare value:

| Meaning | Form |
| --- | --- |
| Before or after a date | `{"before":"2026-01-01"}`, `{"after":"2025-06-30T12:00:00Z"}` |
| Below or above a number | `{"below":10}`, `{"above":60}` |
| A range | one lower and one upper bound together: `{"after":"2023-12-31","before":"2025-01-01"}` is "in 2024" |
| Never set | `{"absent":true}`, alone |
| A bound, or never set | add `"or_absent":true` to a bound: `{"before":"2026-01-01","or_absent":true}` |

- Bounds are exclusive. A date without a time stands for its whole day in UTC: `before` it means before that day begins, `after` it means after that day ends. A date-time that names no zone is read in UTC. The confirmation states each bound in words with the instant it was resolved to; read that sentence to the user.
- A record whose field is missing or `null` meets no bound. "Not used since January" usually also means "or never used": ask the person, and add `or_absent` when they mean both.
- A value that cannot be read as a date or a number meets no bound.
- A bound need not appear in `said`. Convert what the person said ("since January", "older than 90 days") to an absolute date or number yourself when you plan, and tell the person the resolved bound: the confirmation shows it next to their words, with the count and names of the selected records, before anything is written.
- There is no "equal to" for a date or a number, and these conditions are never sent as a filter to the service: the list is read to its end and the bound is applied to its records.

## Conditions on a list read for each record

Some records have a list of their own that only a second read returns: a dataset's refresh history, a workspace's items. A `set` question lists each such list as a condition whose `compare` is `child_list`. Its name is the list's operation ID, and `list` gives the operation's name.

State it as `where` holding conditions of that list:

`"set":{"where":{"power-bi/183":{"where":{"status":"Failed"}}}}`

- A record is selected when **at least one** record of its list meets all the conditions inside `where`. A record whose list is empty is not selected.
- It never means the latest record, every record or no record. "Datasets whose last refresh failed" cannot be planned this way: this selects datasets with any failed refresh in the history the service returns. Tell the person what it selects, or do not use it.
- Inside `where`, use the conditions the question lists for that list, each in its own form: a value, `any_of` or a text fragment where the condition lists it, or the date and number operators. Every value must be in `said`, as elsewhere. The entry of such a list gives the names of its conditions; `operation_describe` of the list's operation shows how each is compared, and an answer that names a condition the list does not have is refused with the names it has.
- It can stand beside the record's own conditions in the same `where`. Those are applied first.
- The run reads the list once for each record left, so a large set costs many reads. The list's step in the run reports how many reads it made (`reads`), how many records they returned (`records_read`), and how many parent records were read and matched. A page of those records read with `read` holds, for each record, `record` and `parent` (the name and ID of the record it was read under). A target selected through such a list shows under `matched_in` the records of that list that met the conditions (how many, and the first few with their values), so the user sees why it was selected. A run that pauses with `read_budget`, or on its time budget, is continued with `continue`; nothing is read twice and nothing has been written by then unless the run's steps say so.
- A list the service returns only in part by default, such as a refresh history limited to its most recent entries, is tested over what it returns.

## Content from an earlier operation

Some operations return content another operation accepts in its body: an item definition read by `Items_GetItemDefinition` and taken by `Items_CreateItem`, a schedule or setting read by one operation and written by another. Name both as goals, the read first. The plan then fills the body input from the read's response and lists it under `proposed` with `content`: its ref (`g2/body:definition`), the step that returns it, and under `instead` the refs of the inputs it stands for.

- Nothing asks for the content, and you never read it or pass it on. The run reads it, keeps it on this machine and puts it into the later request unchanged. Nothing can be edited on the way: a copied report keeps the dataset binding its definition holds.
- The other inputs of the later operation are still yours to answer from the user's words: the target workspace, the new item's name and type. The read's own inputs do not carry over.
- The proposal is used only when the user did not state the content themselves. An answer on any ref under `instead` replaces the whole proposal: the input then holds only what was answered. The proposal's own ref takes no answer.
- Only pairs the corpus declares are proposed: a read and a write of the same kind of record. Two earlier goals that both return the content block the input; plan one of them.
- The run sends the read without confirmation and stops once before the write. The confirmation shows the write's request with each long text as `{"bytes":…,"sha256":…}`, so a definition appears as each part's path, size and SHA-256. `bytes` is the length of the text as it is sent (base64 text for a payload), not the size of the file it encodes. Show the user the source, the target and the parts before they agree. The read's own result is not returned by the run.
- The size and SHA-256 identify what is sent. A service may store content in another form than it was sent in: a notebook read in its default form came back from Fabric with another SHA-256, while one read and created as `ipynb` came back identical. So a definition read back from the copy can have another SHA-256 although the bytes sent were the bytes read. Check a copy by reading it back and comparing what the user cares about, not by expecting the same hash.
- A definition read takes an optional `format` (`ipynb` for a notebook, for example), which decides the form of the parts it returns. It is not asked for: answer it when the user named a format or the copy needs one. The read's response often holds no `definition.format`; when the read was asked for a format, the run carries that value into the copied definition, and the confirmation shows it.
- With a set on the read ("every report in workspace A"), the read and the write repeat for each record, each write with its own record's content; take the name from each record with `from_record`. The type is one value for every record, so a set of mixed item types cannot be copied in one run.
- A read that returns no such content stops the run with `handed_value_missing` before anything is written. Content that does not fit the later operation's body, or a request body over 1 MB, stops it with `compose_refused` and the reason; nothing is sent.

## A step that runs once before a set

"Create a folder named Archive in workspace X and move every report in that workspace into it" is one plan: name the create first and the move after it, and answer the move's records with `set`.

- The plan fills the later operation's input (the target folder) with what the first operation returns and lists it under `proposed`. Leave that input unanswered; an answer naming an existing record replaces the proposal, and the first operation then hands nothing on and is refused.
- The plan's `set` lists such operations under `once`. They run one time, not once for each record, and they take no `from_record`. Several may stand in a row at the start, each handing a value to a later operation.
- The run stops twice. The first confirmation shows the one-time write, and already the set's count and names; its `set.confirmed_later` says that the writes for those records are not part of it and will be confirmed separately. After the user agrees and it has run, a second confirmation shows the set's requests with the returned value filled in, the records by name, and under `filled_by_earlier_steps` which value came from which step and, under `given`, what that step was given (the folder's name). Show each confirmation to the user; the second yes is as much theirs as the first.
- If the one-time write does not complete, nothing of the set is sent. It is never passed over, and the choice to carry on past records that fail is offered only with the set's own writes.
- If the second stage fails, or is never confirmed, what the first stage created stays. Nothing is removed and nothing is sent again. The run's `once` lists each one-time step with its outcome and, under `returned`, the value it handed on (the new folder's ID). Tell the user plainly what exists and what was not done. Removing it is a new plan, confirmed like any write.
- Refused: an operation that runs once and hands nothing to a later one (`goal_not_tied`, or `plan_set_limit` beside a set that fills a list), and one that comes after the set's operations. Plan those as their own run.

## A lookup that waits for a write

"Create a deployment pipeline and assign workspace X to its Test stage": the stage is looked up in a list that exists only once the pipeline does. Answer it as any named record, `{"match":{"displayName":"Test"}}`, with the user's words. The plan shows the lookup with the create under `after` and stays runnable.

- The run confirms and sends the first write, then reads the list under the new record, matches the user's words, and confirms the write that uses the record it found.
- When the name matches no record or several, the run stops with `needs_answer` after the first write has happened, and lists the candidates. Show them to the user and answer that question's ref with the token of the one they choose and their words in `said`. That is the only answer a run accepts once it has written; anything else is refused with `run_answers_refused`. Nothing is sent again.
- This works for one named record, or named records, of a goal operation's input, after an operation that runs once. A `set`, a condition, or a lookup after an operation that repeats over a set is still blocked: plan that part as its own run after the first.

## A value from a file

A text too long to pass in a call, such as a notebook's content, can be taken from a file on the user's machine. The file must be in the one folder for files to send, inside the user's `spotultra-data` folder; `spotultra_status` shows it as `files_to_send`. A file anywhere else is refused, also elsewhere under `spotultra-data` (the installed corpus, the user folder, the downloads) and when it is reached through a link or a parent folder. Ask the user to put it there. Nothing removes files from that folder: they stay until the user removes them.

- In a plan, answer the body input with `file` in place of `value`, where the question offers it: `{"from":"person","said":"create it from notebooks/big.ipynb","file":"notebooks/big.ipynb"}`. The path is relative to that folder. The user must have named the file.
- In a single call, `operation_compose` takes `from_file`, keyed by slot key, holding the input's value with the text given as `{"file":"<path>"}`: `"from_file":{"body:definition.parts":[{"path":"notebook-content.ipynb","payloadType":"InlineBase64","payload":{"file":"notebooks/big.ipynb"}}]}`.
- The server reads the file and writes it as the corpus says for that input: base64 where the input's sibling states it (`payloadType` `InlineBase64` beside `payload`) or the input takes bytes, otherwise as UTF-8 text.
- A request body that is itself the content of a file (an upload to OneLake, a library or a job file in Fabric) takes the file the same way, under the slot key `body:$root`: `"from_file":{"body:$root":{"file":"data/sales.csv"}}` in a single call, `file` in a plan answer.
- A file is streamed from disk into the request; its size is not bounded by the request-body limit. One request carries one file whole. Where Microsoft documents a size for the operation's request, the form states it as `max_decoded_bytes` for a body that is a file, and a larger file is refused with `file_too_large`, its size and the limit, before anything is sent. Where Microsoft documents none, there is no limit here: the service decides, and its refusal comes back with its status, code and message.
- Several files go in one run as a set, one request for each file, where the question offers `set_of_files`: answer the file input with `{"from":"person","said":"upload every file in Files/crm","set":{"folder":"Files/crm"}}` (every file in that folder of the folder for files to send and in the folders under it) or with `"set":{"files":["a.csv","b.csv"]}`. The user must have named the folder or each file. Another input of the same operation takes a value of each file with `from_record`, naming the file input as the set: `{"from":"person","said":"...","from_record":{"set":"g1/body:$root","member":"path"}}`. `path` is the file's path inside the folder for files to send, `name` its file name, `folder` the folder it is in, `bytes` its size. So a file lands where its own path says: to upload into `Files/crm` of a lakehouse, the files lie under `Files/crm` in the folder for files to send. One run inventories, reviews and sends the file set in batches. When it pauses, use `continue` with the same run ID. Review the full stage through `read: { confirmation: true }` and follow `next_offset` through the last page. Each request shows its target and the file path, size and SHA-256. Show that review to the user and use one digest for their approval of the stage. Refusals, uncertain outcomes and the second digest that carries on past failures work as for a set of records.
- A file must match the reviewed request when it is sent. If the run stops with `file_changed`, show the last progress report so the user can identify which files were already sent before planning the remaining files.
- The content is never returned. The confirmation and the request shown for review give `file` (the path inside the data folder), `bytes` and `sha256` of the text as sent, and `file_bytes` and `file_sha256` of the file itself. Show those to the user; they can compare the last two with the file on disk.

## Stopped between two confirmations

Once a run has written, its response carries `between_stages`: what has been sent, what has not, and how to go on. Read it to the user when they ask where things stand.

- A confirmation lasts 15 minutes. When it has expired, `confirm` is refused and nothing is sent; call the run with `continue` for a new confirmation of the same writes, show it, and pass its digest after the user agrees. Writes already sent are not sent again.
- A run is kept for an hour after it was last used and is lost when the server restarts. When it is gone (`run_unknown`), its last report is the record of what it did: plan the remaining operations as a new run and name what the first stage created, by the name the user gave it.

## Limits today

- A plan selects one set, or one set inside another (see "A set inside a set"). Any other second `set` answer, and any third, is refused with `plan_set_limit`: plan it as its own run.
- When a plan has a set, every goal operation must act on the set's records or run once before them and hand a value on (see "A step that runs once before a set"). An operation acts on the set's records when one of its inputs is the set itself, `same_as` the set, or a value an operation that repeats over the set hands over; content such an operation returns ties the operation that takes it in the same way. Any other operation is refused with `goal_not_tied`: plan it separately.
- A set, a condition, or a lookup after an operation that repeats over a set cannot use a value an earlier operation of the same plan returns; it is blocked. Run that operation first, then plan the rest.
- Content is carried between operations only whole and unchanged, and only between pairs the corpus declares (see "Content from an earlier operation"). Changing part of it on the way, and a request body over 1 MB, are not possible.
- At most 8 goal operations per plan; a set of files is one goal operation however many files it holds. Runs live in memory, for an hour after they were last used, and are lost when the server restarts.

## Running

Start `operation_run` with the same `goal` and `answers` you used for `operation_plan`, plus the returned `plan_sha256`. The server recomputes the plan before starting the run. Use the returned `run_id` for later requests on that run. Reads run on their own. A read goal that returns a list shows the first records and `total`; when it holds more than it shows, `records_listed` and `rest` say so and how to page them with `read`, so never conclude a record is missing from the ones shown. `select`, `max_items` and `max_bytes` given with the run shape what a read goal returns, for a list and for one record. When a name matches no record or several, the run stops with a question whose `ask` is a sentence ready to show ("Several records of /v1/connections have connectionDetails.type \"Web\""). The question's `answer_forms` holds only the forms an answer takes; what was read is beside it under `facts`: `records_read`, `list_complete` and the `candidates`; `for_client` there, when present, is the instruction for you (which ref to answer, and how), and is not shown to the user. Several matches are listed as candidates, each with its `id` and a `show` of the fields that tell it apart: the list's own display fields, the fields the answer used, and among records with the same name the fields that differ, so records without a name can be told apart; a field such as a type often matches several records. When more records match than are listed, the question says how many match and how many are listed, and `facts.candidates_cut_short` is true: ask the user for another field or the record's ID, because a record that is not listed cannot be chosen. With no match, every record of the list is listed as a candidate when the list was read to its end and holds no more than 20; otherwise the question says how many records were read, and `read` with that step pages through them. Show the candidates to the user and answer with the token of the one they choose; the run never picks.

Record sets can span batches under one run ID. Use `continue` on that run when it pauses. To show a whole stage for approval, page reviewed requests with `read: { confirmation: true }`, selected records with `read: { targets: true }`, and any in-kind reports or outside-list proof with `read: { evidence: true }`. Follow `next_offset`. A request's `request_item` links it to its records, including the records carried in one request under a contract's array limit.

Before anything is written, the run stops with a confirmation. It lists exactly what will be written and to which targets by name; for a set, it also gives how many and which. Show it to the user. The confirmation is the user's yes to what it shows, never yours: pass its digest only after the user has seen it and agreed. Writes are sent once and never resent. For a set, records run one at a time, and the run stops at the first one that does not complete, reporting each record.

Read a confirmation's targets with care, because a name alone can mislead:

- Every target has `name`, `id` and `show`: the fields its list is shown by, the fields the stated conditions used, and, where two targets share a name, the field that tells them apart (a lakehouse and its SQL analytics endpoint have one name and different `type`). Show the user what is under `show` whenever names repeat.
- `targets` at the top of the confirmation names every record a lookup found for the pending requests: the workspace, the folder, the one connection being deleted. A write to one record shows its name there, beside the request's URL.
- A target with `no_name: true` has no name; the text shown is the value of the field in `named_by`. The set says how many such records it holds under `unnamed`. Tell the user, and identify those records by what is under `show`.
- `excluded` lists records the operation does not take, each with the reason: they were selected by the conditions and left out, and nothing is sent for them. Say so to the user. A record of that kind that the user named directly stops the run with the reason instead.
- A list cut at 50 says so: `targets_listed` beside `count`, `names_listed` beside `selected`. Page through the rest with `read` before the user agrees to a set they cannot see in full.
- A confirmation shows the first requests in full, each with the target's `id`; when there are more, `shown_count` says how many are shown and `rest` how to page the others (`read` with `{"confirmation": true}`), while `requests` is the whole number.
- `set.unreadable` lists conditions on a date or number where some records hold a value this server cannot compare (another date format, a word for a number): how many, of how many that have a value, with an example. Such a record is never selected, not even by `absent`. Tell the user; when every value is unreadable the run stops with `values_unreadable` instead of showing an empty or misleading set.
- `converted` lists values that were read in one form and are sent in another because the receiving input takes that form (a date and time at midnight sent as a date). Show it. A value with no lossless reading stops the run with `format_misfit`.
- A record the user chose from candidates is under `targets` with `chosen: true`.
- When a list returns no value at all for the member a record was named by, the question says so (`facts.not_returned`): the name is not wrong, the list just does not carry it. Offer the user the candidates, or find the record's ID through another operation that lists the same records with names.
- `set.gone` lists parent records that no longer existed when their inner list was read (someone deleted them meanwhile): they contribute nothing and the run goes on. Tell the user which. Any other failure of such a read stops the run.
- An identity question whose operation does not take some records of its list says so under `answer_forms.records_not_taken`, with the reason.
- When the user does not agree, call the run with `discard`: the confirmation's writes are released and never sent, and the run ends. The reply is short: the status, the reason, `released` (the number of requests) and `record_count`.
- A run that stops with `failure_limit` has status `failed`, and it is the one failed run that can go on: `continue` gives a new confirmation for the records not yet sent; the count of failures in a row starts again and the user agrees again. Tell the user which records were refused first. Writes an earlier confirmation of the same run sent stay as they are. When a later write depends on what an earlier one returns, the run confirms it separately after the earlier writes are done; see "Stopped between two confirmations" for a confirmation that expires in between.

A confirmation for more than one record also carries `skip_failures`, with a second digest and what it means. Pass that digest instead only when the user said, in their own words, to carry on past records that fail ("skip the ones that fail and tell me which"); never choose it for them, and never offer it as the easier way. The run then passes over a record the service refuses with a definite answer, or whose request could not be sent: the rest of that record's steps are not sent and the run goes on with the next record. An uncertain outcome still stops the run, because the record may or may not have changed, and so do several records in a row that do not complete (the confirmation says how many), because a shared cause such as a missing permission would only repeat. Nothing is sent twice either way.

Some writes are only accepted by the service, which goes on working after it answers and reports no completion: a refresh is one. The run records such a write as `accepted`, with a note, and goes on to the next record. Its confirmation says so before the user agrees, under `starts_work` on the write: tell the user that the request only starts the work and that a later failure of the work is not reported by the run. The note names the operation that reads what the write started: the one the service's own `Location` points at, with its IDs, when the answer carries one, otherwise the read on the same path where the corpus has one (a refresh and its refresh history). Each record shows the headers the contract declares for the accepted answer, and names a declared header the service did not send under `headers_not_sent`. A run whose records are all completed or accepted ends `completed`; `counts` gives `accepted` its own number, and an accepted record is not listed under `not_completed`. `accepted` does not mean it succeeded: read the outcome from the service, through the operation that lists it (the refresh history for a refresh). Where the answer carried headers the operation declares, such as a request ID, each record shows them under `accepted`. A later step for the same record that needs the accepted one to have finished is not sent; that record is reported `not_sent` for it and the run ends `stopped` with reason `steps_after_accepted`.

A set's result gives `counts`, by record and by step, and `not_completed`: every record that is not done, with its state (`failed`, `refused` for a request that was not sent, `uncertain`, `not_sent` for a record the run did not reach), its `id` and `show`, and for a failed step the HTTP status and Microsoft's error code and message. Report these to the user by name; `not_completed_count` gives the total, and `read` with `{"not_completed":true}` pages through the rest. A run that carried on and ends with records refused has status `failed` and stop reason `records_failed`; the other records are done. Stop reason `failure_limit` means it stopped at that limit of records in a row, and the records after it were not sent.

Large results stay on the server; page through them with the run's `read`: `{"step":"<step>"}` for the records a step selected (for a lookup that stopped on a question, the records it read; for a goal, what it returned), `{"step":"<step>","records_read":true}` for every record that step read, not only the ones it selected (for a list read for each record, the records read for every parent), `{"items":true}` for each record's outcome. A confirmation that has sent nothing yet lists the set under `targets` and its requests, not also under `items`. A run with status `paused` (time, throttling or a long-running operation) goes on with `continue`. A write is never resent; a read that was still in progress with nothing to follow is read again. A run waiting on a confirmation that has expired also goes on with `continue`, to a new confirmation. A run with status `stopped` or `failed` cannot be continued, with one exception: a run whose stop reason is `failure_limit` takes `continue` for a new confirmation of the records not yet sent. For any other stopped or failed run, read its `stop`, and for a failed record its entry in `not_completed` or in `read` with `{"items":true}`, which carries Microsoft's error code and message when the service gave one, and check the current state before planning anything further.
