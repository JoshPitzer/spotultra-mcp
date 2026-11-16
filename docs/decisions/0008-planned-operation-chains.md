# Planned operation chains from corpus value sources

Status: design accepted by the owner through the "Spotultra-mcp development" session; implemented with offline tests; not yet exercised against the tenant. Answers the open decision on reintroducing multi-operation workflows. It does not reintroduce the authored DAG definitions removed by [0005](0005-corpus-driven-api-operations.md).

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
   - Names, ids, existing values, fixed-value words and values for `external:*` gaps must appear in `said` (whole text normalised to NFC, case and separators ignored). The bound of a date or number condition is a free value and is not checked (see "Date and number conditions").
   - Ids are accepted only when the person said them or as tokens this server issued.
   - Inputs are tied together only by an explicit `same_as`.
   - Zero or several matches stop the run with candidates by name. A single match on a list that can only be read to its first page also stops, for the person to confirm. The server never picks.
5. **Sets and sequences are generic executor behaviour.**
   - A plan holds at most one set.
   - On an input that takes one identity, the goal operations repeat per record, in the order the client names them. Each goal operation must be tied to the current record through `same_as` or a hand-over.
   - On an input that takes many, the set fills the list and is split into requests within `max_items`, counted together with `max_items_shared_with`. Elements the person names one by one are split by the same rule, under one confirmation that shows the separate requests.
   - A value from the record being processed is bound with `from_record`, only from the person's words; when unstated, one question covers the whole set.
   - An identity condition given as an ID is compared with each record as stated, without reading its resource list; an ID no record holds gives an empty set that names the IDs seen. Given by name (`match`), it is resolved through its resource list, and the plan's binding shows the stated ID or name.
   - A condition on a member inside an array of the record (`tags[].displayName`, `subscriptions[].users[].identifier`, or an element itself, `admins[]`) is met when an element has the value; an empty or absent array meets none. Conditions that name the same array must all be met by one element of it, level by level: `subscriptions[].title` and `subscriptions[].users[].identifier` by one subscription, and two conditions on `subscriptions[].users[]` by one user of that subscription. Conditions on different arrays, and conditions outside arrays, are met independently. The planner's matcher (`satisfies`, `runs/match.ts`) and a condition resolved per record use the shared `allMet` (`shared/addresses.ts`). The `operation_result` filter reads arrays through the shared walker `valuesAt` and keeps its own meaning: each test is met by any element, compared with `===`.
6. **Writes stay safe.**
   - Reads run on their own and read lists to their end per the data's paging, under a chain read budget kept separate from single-call limits.
   - Before a write, the run returns a confirmation: the goal, the stated answers, and every composed request with its targets by name; for a set, the count and names.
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
  - more than one set per plan;
  - lookups that need a value produced by a write in the same plan (blocked at planning);
  - the runtime handlers this server does not implement (blocked at planning).
- Offline tests only; see [testing](../development/testing.md) and [limitations](../limitations.md).
