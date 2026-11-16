# Planned operation chains from corpus value sources

Status: design accepted by the owner through the "Spotultra-mcp development" session; implemented with offline tests; not yet exercised against the tenant. Answers the open decision on reintroducing multi-operation workflows. It does not reintroduce the authored DAG definitions removed by [0005](0005-corpus-driven-api-operations.md). The rule in decision 6 that a set stops at the first record that does not complete is amended by [0019](0019-carrying-on-past-refused-records.md).

Date: 2026-11-13.

## Problem

`api-operations` found, described and called one operation at a time. A task that needed several operations cost the client model many turns. In each turn the model copied an output into the next input, read lists itself and chose records itself, and nothing stopped it from filling a gap with a guess. The owner asked for four things:

- the client model must establish what the person needs, and must not assume;
- it must be able to learn the operations;
- the chain must be worked out backward from the operation that achieves the goal;
- the chain must run mechanically, including over every record of a set.

## Decision

1. **The corpus's value-source layer is the only source of chains.** Each operation's `operation-contract-value-source.json`, with the release's `value-source-rules.json`, gives every input one kind and, where needed, one source. The server computes the backward chain from these files at request time. No chain, workflow or DAG definition is authored or stored in this repository.
2. **Shape in config; values from data.**
   - `config/sources/shape.json` defines the keys of every object, which keys are required, and the closed vocabularies that drive behaviour (kinds, paging modes, comparisons, absence rules, choice rules).
   - Any other key, missing key or unknown vocabulary value fails, naming the file and the JSON path. A rules-file failure makes the layer unavailable; a per-operation failure marks the layer degraded and makes only that operation unplannable.
   - Values are interpreted generically and need no code change.
   - The files are read once, when the server is selected, as the catalog does with contracts.
   - A corpus without the layer leaves every other tool working, and the new capability reports itself unavailable with the reason.
3. **Two tools.**
   - `operation_plan` is offline and read-only. It computes the chain, the state of every input (`stated`, `set`, `each`, `same_as`, `from_record`, `supplied_by_step`, `same_record`, `fixed`, `context`, `runtime`, `left_out`, `not_chosen`, `awaiting_choice`, `unresolved` or `blocked`), the questions still open and the blocked inputs.
   - `operation_run` runs a plan that has no questions. A `run_id` is also the handle for answering a stop, confirming, continuing and reading held results.
   - `operation_form` and `operation_describe` gain `value_sources`.
4. **Refusing to assume is structural.**
   - `goal.need` is the person's words.
   - Every answer carries `from`: `person` with `said`, `run` for a server-issued token, or `client`. `client` is accepted only for options.
   - Names, ids, existing values, fixed-value words and values for `external:*` gaps must appear in `said` (whole text normalised to NFC, case and separators ignored). A text fragment in a set condition is checked more strictly: it must stand alone in `said`, with separators kept (see "Part of a text"). The bound of a date or number condition is a free value and is not checked (see "Date and number conditions").
   - Ids are accepted only when the person said them or as tokens this server issued.
   - Inputs are tied together only by an explicit `same_as`.
   - Zero or several matches stop the run with candidates by name and by the members a record can be named by. A single match on a list that can only be read to its first page also stops, for the person to confirm. The server never picks.
5. **Sets and sequences are generic executor behaviour.**
   - A plan holds one set, or one set inside another whose list is read for each of its records (see "A set inside a set").
   - On an input that takes one identity, the goal operations repeat per record, in the order the client names them. Each goal operation must be tied to the current record through `same_as` or a hand-over.
   - On an input that takes many, the set fills the list and is split into requests within `max_items`, counted together with `max_items_shared_with`. Elements the person names one by one are split by the same rule, under one confirmation that shows the separate requests.
   - A value from the record being processed is bound with `from_record`, only from the person's words; when unstated, one question covers the whole set.
   - An identity condition given as an ID is compared with each record as stated, without reading its resource list; an ID no record holds gives an empty set that names the IDs seen. Given by name (`match`), it is resolved through its resource list, and the plan's binding shows the stated ID or name.
   - A condition on a member inside an array of the record (`tags[].displayName`, `subscriptions[].users[].identifier`, or an element itself, `admins[]`) is met when an element has the value; an empty or absent array meets none. Conditions that name the same array must all be met by one element of it, level by level: `subscriptions[].title` and `subscriptions[].users[].identifier` by one subscription, and two conditions on `subscriptions[].users[]` by one user of that subscription. Conditions on different arrays, and conditions outside arrays, are met independently. The planner's matcher (`satisfies`, `runs/match.ts`) and a condition resolved per record use the shared `allMet` (`shared/addresses.ts`). The `operation_result` filter reads arrays through the shared walker `valuesAt` and keeps its own meaning: each test is met by any element, compared with `===`.
6. **Writes stay safe.**
   - Reads run on their own and read lists to their end per the data's paging, under read limits for each list kept separate from single-call limits, and under a count of lists read per call (see "Child-list conditions").
   - Before a write, the run returns a confirmation: the goal, the stated answers, and every composed request with its targets by name; for a set, the count and names, grouped by outer record for a set inside a set, and a sentence saying so when a list returned only what the signed-in account can access.
   - A write runs only against a digest bound to the run, the account, the plan and the exact requests. A later write whose request is known in advance goes into the same confirmation, conditional on the earlier step. A write that depends on an earlier write's result is confirmed after the earlier writes have run for all records.
   - Records run one at a time. The run continues only on `completed`. `accepted` and `in_progress` pause or stop the run; `uncertain`, `failed` and `refused` stop it, and later requests are not sent. An accepted call is followed only where the contract's lifecycle or the value-source `state` says how.
   - A configured ceiling limits how many records one run writes to.
   - Retry-After is honoured for reads, with bounded retries, and between writes. A write that was sent is never resent.
7. **Run state lives in memory.** Runs and tokens are bound to tenant and account, expire, and are lost when the process ends. Nothing is written to disk, which keeps [0006](0006-user-data-directory-and-downloads.md) intact.

## Hand-overs and results (schema 2.7)

- A value handed over from an earlier goal operation is used with its entry's `context` applied: this operation's other inputs take the values the producer was sent. An entry that lists `unbound` inputs is not used, and the identity is resolved through its list instead.
- A handle's `runtime.source.context` binds the producer's inputs from this operation's, so the person is asked once. A state's `context` binds every input of the state read to the producer.
- Where a producer's job result is fetched by another operation (`state.result`) that the plan does not include, the plan and the run name it under `follow_ups`. The run never fetches it unasked. When such a producer is accepted, the run hands back a token for the value the result operation needs.

## Date and number conditions

Amended 2026-11-15, at the architect's decision for case 4 of the planned-run gaps. The offline suite passed on the working tree (365 tests, 360 pass, 5 skipped, 0 fail); nothing was run against a tenant.

- The corpus marks a list condition with `compare: "date"` or `compare: "number"`. The kind says how the member is read; the direction is in the answer. Such a condition carries no `filter` (the shape refuses one) and is applied after reading.
- A `where` entry for such a condition is an object of operator words: `before` and `after` on a date, `below` and `above` on a number, one of them or one lower with one upper for a range; `absent: true` alone; or a bound with the modifier `or_absent: true`. A bare value, an operator of the other kind, two bounds on the same side and an unreadable bound are refused with `answer_form_invalid`, naming the operators the condition takes. An object given for a condition that takes one value is refused the same way. The same reading applies to an answer given on the condition's own ref.
- The operator words, the compare kinds each serves, its comparison and its side of a range are data in `config/planning/where.json`, with the modifier's name and the patterns that read a date and a number. The planner and the run matcher share one reader, `src/planning/where.ts`. The set question lists `operators` and `or_absent` for each such condition, so a later operator or a condition that takes fewer forms is a change of data and of that list, not of the answer form.
- Bounds are exclusive. A date bound is `YYYY-MM-DD` or a date-time. A date without a time is its whole day in UTC: `before` is before the day begins and `after` is after it ends. A date-time with no zone is read in UTC, in a bound and in a record. Dates are compared as instants and numbers as numbers; a number held as canonical number text is read as a number, because lists are read unprojected.
- A record whose member is missing or `null` meets no bound, and neither does a value that cannot be read. `absent` is met only by a missing or `null` member; `or_absent` adds those records to a bound. Inside an array the array rule comes first: an empty or missing array meets no condition, `absent` included.
- A bound is a free value and is not checked against `said`. People rarely say an ISO date, and the text check matches substrings, which is wrong for numbers (`60` is found in "600"). The client converts a relative phrase to an absolute bound when it plans; the plan digest fixes it, and the confirmation shows the set input's `said` beside its binding, which holds each condition's `tests`, with the count and names of the selected records. There is no server-side relative form.
- A condition with `tests` is never bound to a request filter.

## Child-list conditions

Amended 2026-11-15, at the architect's direction for case 5 of the planned-run gaps, from the two case reviews. Offline tests only; nothing was run against a tenant.

- The corpus marks a list condition with `compare: "child_list"`. It is about another list, read for each record: `child` names it (`operation`, `records`) and `child.context` binds its inputs, `from` the parent list's own input and `from_member` the record's identity, which is the condition's `member`. The child list's own `lists` entry holds its paging and conditions; nothing of it is copied into the parent.
- The condition's key in `where` is the child list's operation ID (`"power-bi/183"`), because it has no member of its own on the record and every child list of one parent is bound by the same identity. The corpus check refuses two conditions on one list that name the same child operation.
- It is stated as `{"<operation>": {"where": {...}}}`. `where` is one more operator word in `config/planning/where.json`, the only one a `child_list` condition takes. The inner object names conditions of the child list and is read by the same code as the outer `where`, so each inner condition takes its own form (a value, or date and number operators) and its value is checked against `said` as any other. Anything else, an empty `where` included, is refused with `answer_form_invalid` and the child list's condition names.
- The meaning is "at least one": a record is selected when at least one record of its child list meets every inner condition. A record whose child list is empty is not selected. "The latest child record" is not built: the corpus states no member that orders a child list and no rule that the newest record is the one with the greatest value, and ordering by position in the response would be an assumption. The set question says so in `child_list`, so that "the last refresh failed" is not planned as "a refresh failed".
- Inside a child list only conditions that need no further list are offered: values, allowed values, dates and numbers, members inside arrays included. An identity condition (it would need a lookup inside every child read) and a child list of the child list are not offered and are refused by name.
- The set question lists each child-list condition with the child operation's name, its `operators`, and the child list's conditions. A list with more child lists than `max_child_lists_detailed` (`config/planning/limits.json`) names them without their conditions, because a workspace list has dozens; an answer that names such a list with an unknown or empty `where` is refused with that list's condition names.
- The plan gains one step per stated child-list condition, with role `child_list` and no identity source. Its inputs are bound when the plan is made: `record_member` for the parent's identity and `context` for the parent list's own inputs. A child list the corpus does not describe, or one whose context binds nothing from the record, blocks the plan; it is never read once for all records.
- The run applies the record's own conditions first, then reads the child list once for each record left, through the same cached list read as every other list. A record is kept when a child record meets the inner conditions. A child list that was not read to its end stops the run with `list_incomplete` unless a record read from it already matches, which is conclusive for "at least one". A failed child read stops the run, as any failed list read does. A stated child-list condition whose step or list is missing stops the run with `child_list_unreadable`; it never leaves the set unfiltered.
- A child list returns what its operation returns with its optional inputs unset. Where that is a recent window (a refresh history returns the last 60 entries unless `$top` asks for more), the condition holds over that window. The corpus carries no `reach` for such lists yet.
- Read cost: one child read per record that met the record's own conditions. Two limits bound it, both per `operation_run` call. `max_list_reads` (`config/runs/limits.json`) counts lists read in the call, child lists and all others, each list once however many pages it has; a list already held by the run is not counted. Reaching it pauses the run with reason `read_budget` and the count, the limit and `resumable: true` as facts. The time budget `call_budget_ms` is checked before every per-record read, for child lists and for conditions resolved once per record. Either pause is continued with `continue`: the selection is worked again from the lists the run holds, so no list is read twice. Selection comes before any write, but the same count also covers list reads that are goals, so the pause text does not say whether anything was sent; the run's steps do.
- The write ceiling `max_set_size` is still checked after selection, so a large parent list costs its child reads before the ceiling can stop the run.

## Members at any depth

Amended 2026-11-15, for case 6 of the planned-run gaps, from the two case reviews. Offline tests only; nothing was run against a tenant.

- The corpus offers a condition on a member any number of objects deep (`principal.userDetails.userPrincipalName`, `properties.publishDetails.componentPublishInfo.sparkLibraries.state`). The planner and the matcher needed no change: a condition is keyed by its member's path from the record, the shape sets no depth, and the matcher reads one property per segment.
- A record in which an object on the path is absent or `null` does not hold the member and meets no value or bound stated for it.
- A deep identity the corpus marks as an external gap (`aadAppId`, `external:microsoft-entra`) is compared with each record as the exact value the person stated, like `principal.id`.
- The corpus now binds a nested identity to the scope its enclosing object names (`target.oneLake.itemId` to `target.oneLake.workspaceId`, with `from_member`), so such a condition is resolved once per record. A record that does not hold the condition's member cannot meet it, so no list is read for it; before, the resource list was read for every record left, with whatever inputs the record could fill.

## A set inside a set

Amended 2026-11-15, for case 6 of the planned-run gaps, from the MCP review. It replaces "A plan holds at most one set" in decision 5 and takes "more than one set per plan" off the deferred list. Offline tests only; nothing was run against a tenant.

- Two inputs of one goal operation may each take a set when the list of one is read under the records of the other: the inner list's `context` binds one of its inputs from the goal input that holds the outer set (`fabric/575`, a workspace's role assignments, under the workspaces of `fabric/577`). The planner decides which is the inner one after every supplier is known, from the plan's own bindings, so the order of the answers does not matter. The plan's `set` is the inner set and carries `outer`, the outer set's ref; no new binding kind or plan state exists.
- Two levels only. Refused with `plan_set_limit`, each with its own text in `config/planning/errors.json`: two sets that are not nested this way and any third set (`second_set`); either set filling a list input, because a filling set is already split into requests (`nested_fill`); an inner set with a condition resolved through another list or a child-list condition (`nested_condition`), because such a condition is resolved before any record exists and its inputs would need the outer record. A refusal can never select a wrong record.
- The run selects the outer set as any set. It then reads the inner list once for each outer record, with the inner list's inputs bound to that record, through the same cached list read as every other list, and applies the inner conditions. Each inner record becomes one item that carries its outer record; a `set`, `from_record` or `same_record` binding on the outer set reads that record.
- An outer record with no matching inner record contributes nothing. An empty outer set, or no inner match under any outer record, stops with `empty_set`, qualified as caller-scoped when either list is. An inner list not read to its end stops with `list_incomplete`. A failed inner read stops the run before any write, as any failed list read does, and the stop names the outer record.
- The write ceiling `max_set_size` counts the inner records of all outer records together. Read cost is one inner read per outer record, bounded as child reads are: `max_list_reads` per call and the time budget before each inner read, both continued with `continue` without reading any list again.
- The confirmation's `set` holds the total, `group_count`, and `groups`: for each outer record its name, ID, count and targets, each target with the `show` members of its list, because the records of a nested list often have no name of their own (a role assignment). Groups and targets are each capped at `max_names`. One digest covers every write; writes run one at a time across the groups and stop at the first that does not complete.
- Every set confirmation, nested or not, now carries `scope` when a list it was selected from returns only what the signed-in account can access. Before, that sentence appeared only on no-match and empty-set stops.

## Several values and excluded values

Amended 2026-11-15, for case 7 of the planned-run gaps, from the two case reviews; the developer took each review's recommendation and, where they gave none, the option that can never select a wrong record. Offline tests only; nothing was run against a tenant.

- A `where` entry for a condition whose `compare` is `identity`, `fixed_values` or `value` is one value, as before, or an object with one key holding a non-empty list: `{"any_of": [...]}` or `{"none_of": [...]}`. Both words are operators in `config/planning/where.json` and are read by `src/planning/where.ts`, like the date, number and child-list words; there is one grammar. A bare list, an empty list, a list or a further `any_of`/`none_of` inside the list, both words on one condition and a modifier beside the list are refused with `answer_form_invalid`, naming the two words. A bare list for a text condition was accepted before when its JSON text appeared in `said`, and then selected nothing.
- Each entry of the list is resolved exactly as a single value is, by the same code, under its own ref `<condition ref>/each:<index>`: checked against `said`, mapped to an allowed value, compared as text, or looked up in the condition's list in a step of its own that runs before the selection. A word that maps to no allowed value, and a name that matches no record or several, is asked about at that ref, and the answer (a value, or a candidate's token) replaces only that value. The binding holds the resolved values under `alternatives` (`operator`, `of`).
- `any_of`: the record's member equals one of the values. A record whose member is absent or `null` equals none and is not selected.
- `none_of`: the record's member equals none of the values. A record whose member is absent or `null` equals none and **is selected**: "every connection except the Azure Data Lake ones" includes a connection with no type. The confirmation says so in words.
- Inside an array of the record, `any_of` keeps the array rule: some element has one of the values, and with other conditions on the same array one element must meet them all. `none_of` means **no element has any of the values**; a record whose array is empty, absent or not an array is selected. This is the "no element" meaning the array decision left to this case. It is evaluated on its own, never as "some element without the value". `none_of` beside another condition on the same array is refused (`where_array_excluded`), because "one element meets both" and "no element has the value" select different records.
- Inside a child-list condition `any_of` is taken: some record of the child list has one of the values. `none_of` there is refused (`where_child_excluded`): "a child record without the value" and "no child record with the value" select different records, and a person who says "except" usually means the second, which a child-list condition cannot state. "No record of the child list" stays unbuilt, as the child-list section says.
- A condition resolved once per record (its resource binds an input `from_member`) takes one value only; a list is refused (`where_per_record`), and the set question lists no operators for it.
- In the inner set of a set inside a set, a list of the set's own values is taken; a value looked up through another list is refused with `plan_set_limit`, as a single such value is.
- A condition stated with `any_of` or `none_of` is never sent as the list's request filter, a one-entry list included: every filter input takes one value, and an excluded value sent as a filter would select the opposite records. The list is read in full and the condition applied to its records.
- An excluded value that no record read carries stops the run with `exclusion_unmatched` before any confirmation, naming the value and the values the list holds. The planner's word check ignores separators and the matcher does not, so "Azure Data Lake Storage" passes the check and equals no `AzureDataLakeStorage`; without the stop that exclusion would exclude nothing and the set would be every record. It applies to text values and to identities stated as their value. An allowed value is one the corpus lists and a looked-up identity already stops on no match, so neither needs it: "except lakehouses" where there are none selects every record. In a set inside a set the check runs over the inner records of all outer records together.
- An included value among several that no record carries does not stop the run; the run notes it, and the set holds what the other values matched. No value matching is an empty set, as before.
- A value whose lookup was not resolved makes the record fail the condition, for both words, so an unresolved exclusion can never keep a record.
- The confirmation's `set` gains `records_read`, so an exclusion shows how many records were read beside how many are left, and `conditions_read_as`, one sentence for each condition stated with either word, with looked-up records by name. There is no second confirmation for an exclusion: count, names, `records_read`, the stop above and the write ceiling `max_set_size` apply.
- Not built: "or" between different fields (`where` is keyed by field, and a disjunction across fields changes how filters and per-record lookups combine; two plans cover it); `or_absent` beside `any_of`; `any_of`/`none_of` on dates and numbers, which have no equality.

## Part of a text

Amended 2026-11-15, for case 9 of the planned-run gaps, from the two case reviews; the developer took each review's recommendation and, where they differed or gave none, the option that can never select a wrong record. Offline tests only; nothing was run against a tenant.

- A `where` entry for a condition whose `compare` is `value` is one value, compared with the whole text as before, or an object with exactly one key holding a non-empty string: `{"starts_with": "..."}`, `{"ends_with": "..."}` or `{"contains": "..."}`. The three words are operators in `config/planning/where.json` (primitives `starts`, `ends`, `contains`) and are read by `src/planning/where.ts` (`parseFragment`); there is still one grammar. The parsed form is one entry of `SetCondition.tests`, the field date and number bounds use.
- Only these three. No wildcards and no regular expressions: a pattern from the client cannot be checked against the person's words, and `*` or `%` in a fragment are ordinary characters. Two keys in one object are refused, so "starts with A and ends with Z" on one field is not stated.
- Comparison: both the fragment and the record's text go through the planner's `normalized` (Unicode NFC, outer white space trimmed, lower case), the normalization whole-value matching uses, then `startsWith`, `endsWith` or `includes`. A record whose member is absent, `null` or not a string does not match. `operation_result`'s `contains` keeps its own comparison and is not used here.
- A fragment applies only to a `value` condition that carries no `basis`. A `value` condition with a `basis` was made by a corpus ruling as an exact value (a time zone ID, an experiment ID): it lists no fragment operators and refuses one with `where_whole`. This follows the corpus rule text for `sets`.
- **The stated check is stricter than for a whole value.** A whole value that is not in `said` selects nothing at worst; a wrong fragment selects many records. So a fragment must occur in `said` (both normalized as above, separators kept) with no letter or digit directly before or after it (`statedAlone` in `src/planning/words.ts`, the edge pattern in `config/planning/words.json`). "Test" is refused when the person said "Testing"; "e" is refused unless it stands alone. The refusal is `answer_not_stated` with its own text (`fragment_not_in_said`).
- Minimum length: `fragment.min_length` in `config/planning/where.json`, set to 1, so no length is refused today. The reviews recommend no minimum because fair fragments are short ("HR", "QA", "starts with M"); the value lives in configuration so the owner can raise it. Known gap: a one-letter word that stands alone in `said` ("a") passes the check. The confirmation, the count and the write ceiling `max_set_size` are the guards.
- The planner cannot check that the person said "contains" rather than "is". The confirmation shows `said` beside the binding, and `conditions_read_as` gains one sentence for each condition stated as a fragment.
- A fragment is taken wherever a single text value is: as an entry of `any_of` or `none_of` (under its own ref, like every entry), on a member inside an array (some element meets it; with `none_of`, no element does), inside a child-list condition, in the inner set of a set inside a set, and as an answer on the condition's own ref. An excluded fragment that no record read meets stops the run with `exclusion_unmatched`, for the reason an excluded value does; an included one among several is noted.
- Never sent as a request filter: `value` conditions never are.
- An object on a text condition that is not one of the three forms is `answer_form_invalid` with the forms it takes (`where_fragment`). Before, it was reported as `answer_not_stated`.
- Naming one record (`match`) takes no fragment, by both reviews' recommendation: `match` stays whole-value, and a fragment that happens to match one record would select it without the person seeing the others.
- The set question lists the three words under each text condition's `operators` and explains them once under `fragment`.
- Not built: a fragment in `match`; wildcards and patterns; several fragments on one field joined by "and"; a rendered check that the person asked for a part rather than the whole.

## Limits of the structure

The server has no channel to the person. `said`, `from: "person"` and the confirmation digest are all supplied by the client model, which also received the confirmation it passes back. The server cannot tell the person's words from text the model wrote, or the person's yes from the model's. The structure does not make assuming impossible. It makes assuming an explicit false statement (a value marked as the person's, a quote, a digest passed without agreement) instead of a silent default, and it refuses every shortcut that does not require such a statement. The single-operation write path has the same property. Carrying confirmations to the person directly through MCP elicitation, on clients that support it, is being investigated and is not built.

Other facts kept for the person:

- Free values a person states, such as a time written as `06:00` from "6am" or the bound of a date or number condition written as `2026-01-01` from "since January", are not checked against `said`, because a correct value need not appear in the words. Every stated answer is shown with its `said` in each run response and in every confirmation.
- A write whose outcome was uncertain is remembered by the operation executor, by account and the digest of the exact request, for `uncertain_ttl_ms` (24 hours) in memory. The rule is the same for both routes: a later run that composes the same request stops with `uncertain_earlier`, and `operation_compose` and `operation_send` refuse it with `write_outcome_uncertain`. Each tells the client to read the current state first.

## Alternatives

- **Authored chain definitions (the 0004 DAGs, the legacy repository's chain runner):** rejected. They duplicate what the corpus now states and need a second format kept in step with it.
- **One tool with plan as a mode:** rejected. Planning is offline and read-only while running writes, so their annotations differ.
- **Stop when a set exceeds a request's element limit:** rejected in favour of splitting. The person asked for the whole set, and stopping would push the slicing back onto the model.
- **Persist runs in `spotultra-data`:** deferred. It would write response data outside downloads, which 0006 excludes.

## Consequences

- New `api-operations` folders: `sources/` (after `catalog/`), `planning/` (after `ports/`) and `runs/` (after `execution/`). The executor gains an internal invoker port that returns raw records and classified outcomes. See [data and configuration](../architecture/data-and-configuration.md).
- Configuration under `config/sources/`, `config/planning/`, `config/runs/` and `config/execution/invoke.json`.
- Deferred:
  - persisted runs;
  - a set more than two levels deep, two sets that are not nested, and a condition on another list inside a nested set;
  - lookups that need a value produced by a write in the same plan (blocked at planning);
  - the runtime handlers this server does not implement (blocked at planning).
- Offline tests only; see [testing](../development/testing.md) and [limitations](../limitations.md).

## Naming one record by more of its fields

Amended 2026-11-15, for case 8 of the planned-run gaps, from the two case reviews; the developer took each review's recommendation and, where they gave none, the option that can never pick a wrong record. Offline tests only; nothing was run against a tenant.

- Which members one record can be named by is the corpus's decision, not the MCP's: `match_on` of the identity source. The corpus now lists, after the name, every text member a person can state, at any depth inside objects (`connectionDetails.type`, `principal.userDetails.userPrincipalName`), by the same test that makes a member a text condition of a set. The planner, the lookup and the matcher needed no change: the question offers the listed members by their short name, a `match` answer may name those and the `select_by` members and no other, each value must be in the person's words, and a pair is compared as a whole value, trimmed and ignoring case. There is no partial match.
- Members with allowed values and booleans are not in `match_on`. One record is narrowed by an allowed value only through `select_by`, which the question offers as `narrow_by` and which maps the person's word to the value; a whole-value text comparison would bypass that mapping. A type or a flag usually yields a set, which the `set` answer covers.
- Descriptions stay out, as they do for set conditions. Members inside arrays stay out: `from_record` offers every `match_on` member as a value taken from the record being processed, and that must be one value.
- A broad member matches several records more often than a name does. The rule is unchanged and absolute: exactly one match on a list read to its end is selected, anything else stops with a question, and the server never picks. A write still waits for the confirmation, which names the record.
- Candidates are shown by name, and by the members the record can be named by: each candidate's `show` holds the list's `show` members, then every `match_on` member, the differing fixed-value members and the identity. A record without a name is named by the first `match_on` member that has a text value (a connection's path), so two unnamed records are told apart.
- The number of candidates listed is `max_candidates` in `config/runs/limits.json`. When more records match than that, the question says how many match and how many are listed, in words (`candidates_cut` in `config/runs/texts.json`) and as facts (`candidate_count`, `candidates_cut_short`), and says that a record not listed cannot be chosen by token: the person gives another member or the record's ID. There is no paging through matches only; `read` on the step returns every record read.
- `from_record` widens with `match_on`: a value taken from each record of a set may be any member the record can be named by.
- A hand-over still comes first: a source with a hand-over from an earlier step of the same plan is bound to it whatever `match_on` holds, and an answer overrides it as before.
- Not built: partial text matching (case 9); naming one record by a member with allowed values that the list cannot filter by, or by a boolean; naming one record by a member inside an array; choosing a match beyond the listed candidates by token.
