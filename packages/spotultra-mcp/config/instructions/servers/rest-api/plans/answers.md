`said` holds the user's words as they said them: never your paraphrase and never a value you chose.

## Answer forms

Every answer has `from` and exactly one form. `from` is `person` (with `said`), `run` (a token a run returned) or `client` (accepted only for options that shape the response). The question's `answer_forms` says which forms that input takes.

| Form | Use it for | Shape |
| --- | --- | --- |
| `match` | One record the user named | `{"from":"person","said":"...","match":{"displayName":"ABC"}}`, using only the members the question lists under `match` and `narrow_by`. A record can be named by more than its name: `{"match":{"connectionDetails.type":"MySql"}}` for "the MySql connection", with a nested member written by its dotted name. Several pairs must all match. Each value must appear in `said`. Matching is whole-value equality, ignoring case; part of a value matches nothing. A `narrow_by` member takes one of the allowed values the question lists, or the user's word for it. |
| `id` | One record the user gave by ID | `{"from":"person","said":"...","id":"<the id>"}`. The ID must appear in `said`; an ID inside a URL the user gave counts. |
| `token` | A record or handle a run returned | `{"from":"person","said":"...","token":"<token>"}` for the user's choice among candidates, or `"from":"run"` for a handle. Pass the token unchanged. |
| `set` | Every record, or every record that meets conditions | `"set":"all"` or `"set":{"where":{"type":"Report"}}`, with `where` naming only the conditions the question lists. Goal inputs only. Conditions are described in `servers/rest-api/plans/sets`. |
| `each` | Several named records for an input that takes a list | `"each":[{"match":{...}},{"id":"..."}]`. Only where the question offers `each`. |
| `same_as` | The same record as another input of the plan | `"same_as":"g1/path_parameters:workspaceId"`. The target must be read from the same list; the question lists the valid targets. |
| `value` | A free value or one of a fixed list | `"value":"ABC"`. A name or other identifying value must appear in `said`. A word for one of the allowed values is mapped through `meanings` first (a value can have several names: "dataset" is `SemanticModel`, "machine learning model" is `MLModel`), then through the value itself and its words ("data pipeline"), a word that ends in them ("Power BI report" is `Report`, "a paginated report" is `PaginatedReport`), and its last word ("pipeline"). A number that is a code is given as the number or by the name the question lists (a goal status 2 or "At risk"). An allowed value is taken only when the user's own words state it or one of its names; see "When the user's words do not settle a value" below. A word that was mapped is shown beside its value in the confirmation (`SemanticModel (from the word "dataset")`). |
| `file` | A text too long to pass, taken from a file the user named | `{"from":"person","said":"...","file":"notebooks/big.ipynb"}`, only where the question's `answer_forms` offers `file` (a request-body input the user writes). See `servers/rest-api/plans/files`. |
| `branch` | Which alternative of a choice | `"branch":"<name or value>"`, one of the branches the question lists. |
| `from_record` | A value taken from each record of the set | `"from_record":{"set":"<the set's ref>","member":"displayName"}`, for an input of a step that repeats over the set. With a set inside a set, the question also offers the outer set under `outer`: name its ref to take the value from the outer record. |

## Other parts of a plan

Two more parts of a plan:

- A question of kind `choice` whose `answer_forms` holds `one_of` means the request cannot be sent without one of the listed inputs (the parts of a definition, the entries of a schedule) and nothing was given for any. It is not answered itself: answer one or more of the refs it lists, from the user's words.
- An input that takes the signed-in user's Azure SQL access token carries `sql_token` with a `marker`: on the form under the input's `credential_input` (inside an array's elements, on that element member), and in the plan's question as `answer_forms.sql_token`. When the operation needs the token, for whatever reason it was chosen, give exactly that marker as the value, `{"from":"person","said":"...","value":"<marker>"}`, or in the element of the array that should carry it. Spotultra fills in the token when the request is sent, sets the other values the operation declares with it, and refuses a request that states other values for them. Never give a token or any other value there: it is refused. The preview, plan, confirmation and reply show only that the token will be or was filled.
- `copied_from_record` groups inputs whose values are copied from the record selected for another input (`record_of` and the refs). They are not in `inputs` and are never asked for.

Two more lists come back when they apply:

- `optional`: inputs the operation accepts but does not require (they are listed here only, not also under `inputs`), each with its ref, its kind, for a record the members it can be matched by, and for an input with allowed values those values (and `meanings`, the names the corpus gives a value, where it gives any; a value can have several). Nothing asks about these. When the user's words cover one (a capacity, a folder, a description), answer its ref like any question.
- `proposed`: inputs the plan filled by itself with a value an earlier goal operation returns (for example the workspace a previous step creates). Check each against the user's words. When the user meant a different, existing record, answer that ref and your answer replaces the proposal. An entry with `content` is a whole body input (an item definition, for example) copied unchanged from what the earlier goal operation named in `content.from` returns; see `servers/rest-api/plans/copy-content`.

## Fields deep inside a record

A `set` question names each condition by its path from the record, however deep the field lies: `principal.userDetails.userPrincipalName`, `properties.sqlEndpointProperties.provisioningStatus`. Use the name exactly as the question gives it, in the form its `compare` takes.

- A record that has no such field is never selected. A role assignment given to a group has no `principal.userDetails`, so a condition on the sign-in name leaves it out; that is not an error.
- A condition marked with `gap` (`principal.servicePrincipalDetails.aadAppId`, `external:microsoft-entra`) names something no list here can look up. State it as the exact value the person gave, such as the application ID; a name is refused. A condition that also shows `lookup` is the exception; see `servers/rest-api/plans/principals`.
- Text is compared as a whole value, ignoring case and outer spaces, as everywhere else, unless it is stated as part of a text (`servers/rest-api/plans/sets/values`).

## When the user's words do not settle a value

You work with the user, so when their words do not say which allowed value is meant, the plan does not guess and you must not choose: ask the user.

This applies to every input and condition with a fixed list of allowed values, and to every choice between kinds. The plan comes back not runnable, with a question whose `answer_forms` carries `clarify`:

- `ask_the_person`: the question to put to the user, in words they can answer ("For notifyOption, which do you mean: NoNotification, MailOnFailure or MailOnCompletion?"). Say it in the user's language and your own plain wording.
- `why`: what was unclear. The value you gave does not stand in their words (a paraphrase such as "don't send any notification"); or their word fits several values ("model"); or it is none of the values.
- `values`, with `meanings` where the corpus names them: every allowed value, the likely ones first.
- `likely`: the values the user's words come close to. They are a suggestion to put to the user ("did you mean …?"), never a choice already made.

Then answer the question's ref with the value and the user's reply in `said`. The value is taken because it now stands in their words. Never answer it from your own reading of what they probably meant, and never repeat the same answer with other words of your own in `said`: `said` holds what the user said.

## One record named by a date, a number or a type

| Meaning | Form |
| --- | --- |
| "the goal that ends on 31 December" | `"match":{"completionDate":"2026-12-31"}` (any time on that day in UTC; a date-time names an instant) |
| "the stage with order 1" | `"match":{"order":1}` |
| "the lakehouse named Sales" | `"match":{"displayName":"Sales","type":"lakehouse"}` |

- One record that fits is taken. Several stop the run with the candidates, as for a name; none is picked. Use this, not a set, when the user's words name one record: a set goes to a confirmation for however many match.
- A date or number need not stand in `said` literally (the user says "31 December"); an allowed value and a name must.

## A list the person writes

- A member under `files` takes `{"file":"<path>"}` in place of a text; see `servers/rest-api/plans/files` for the folder. In one list a member is a file in every element or in none.
- Values the user must state (a name, an allowed value) must each stand in `said`, as for any answer.
- When a write is planned with nothing for the input that holds its content, the plan says so under `without_content`. Tell the user: as planned, the item is created without it. When the user's words name a file or content, answer it; do not run the plan as it is.
