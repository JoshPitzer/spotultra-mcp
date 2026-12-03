# Plan response size

How `operation_plan` (server `spotultra/api-operations`) can return far less text without losing accuracy. Measured on 2026-12-03 against the installed corpus (`_operations/index.json` generated 2026-11-13, 1,224 entries, 1,211 live operations), offline, through `buildPlan` and `planView` from the `dist` of the investigation commit `1436423`, before this change. Sizes are bytes of `JSON.stringify(planView(...))`, which is the text the server returns (`server/index.ts`). The live gateway's `structuredContent` adds a few percent. The discovery session measured 215,813 characters for the same `fabric/106` first plan, against 201,603 here.

The scripts that took these measurements are kept on the investigation branch, not on `main`: `docs/investigations/plan-response-size/` at commit `1436423` (`claude/investigate-plan-response-size-6a340c`). `measure.mjs` runs `sweep` (every operation, no answers) or `scenarios` (`scenarios.json`), and `options.mjs` rewrites a plan view under each option so the savings are measured, not estimated. They rewrite plans in the form they had before this change was implemented, so they run only on a build of that commit, whose code predates the change:

```bash
git worktree add ../plan-size-measure 1436423
```

Then, in that worktree, `npm install`, `npm run build` and `node docs/investigations/plan-response-size/measure.mjs ~/Documents/spotultra-data/_operations sweep`.

## Findings

### 1. The problem is every plan, not list operations

With no answers, the median first plan for any operation is **219 KB**. That holds for writes, gets and deletes, not only lists.

| Provider | Operations | Median first plan | Under 10 KB |
|---|---:|---:|---:|
| fabric | 836 | 220,045 | 61 |
| onelake | 82 | 221,392 | 13 |
| power-bi | 290 | 20,835 | 52 |
| microsoft-graph | 3 | 4,788 | 3 |

Across all 1,211 first plans, `lists` is 95.4% of the bytes (167.6 of 175.7 MB), `condition_forms` is 2.7%, and `questions` is 1.2%.

The cause is that **any question for a workspace carries the workspace list's whole condition catalog**. `lists["fabric/106"]` appears in **764 of 1,211** first plans. Every Fabric and OneLake operation with a `workspaceId` path parameter asks for it, and the question's `answer_forms.set.conditions_in` pulls the catalog in.

### 2. Child lists make up the catalog, not enumerations

`lists["fabric/106"]` is 196,486 bytes and has 74 conditions:

| Part | Bytes | Share |
|---|---:|---:|
| 67 `child_list` conditions (each with its whole nested condition tree) | 193,854 | 98.7% |
| 7 conditions on the workspace record itself | 1,822 | 0.9% |
| `list`, `forms`, `expressions` | 735 | 0.4% |

Each child-list entry is one per-workspace list in the corpus (notebooks, lakehouses, Livy sessions and so on): 409 B at the smallest, 2.8 KB median, 6.9 KB at the largest (`fabric/595`). The entries lead to conditions such as "workspaces that have a notebook named Daily".

The long enumerations are a symptom of the child lists, not the problem itself. `capacityRegion` with all 56 values is 1,003 bytes. The 224 enumerations in the response have only **34 distinct** value sets (4.0 KB). The other 78 KB repeat the item `type` set (56 values plus meanings) inside each child list. Across every first plan, no enumeration on a list's own record has more than 56 values or 1.3 KB.

### 3. The server, not the catalog, guards accuracy

Every accuracy rule is enforced when an answer is evaluated, from the corpus, not from what the plan view showed. Measured refusals and questions:

| Scenario | Result | Bytes |
|---|---|---:|
| S15 unknown member (`region`) | `answer_form_invalid` naming all valid members, with child lists shown as bare ids (`fabric/115, …`) | 994 |
| S18 wrong member inside a child list (`fabric/508` `title`) | `answer_form_invalid` naming the child's valid members | 296 |
| S19 `none_of` inside a child list | refused, with an explanation and the form to use | 338 |
| S20 wrong operator on `capacityRegion` | refused, naming the allowed forms | 202 |
| S16 enumerated value that fits none (`type: team`) | `clarify` question carrying the full value list and likely values | 1,567 |
| S17 fragment not in `said` | refused (not stated) | 195 |
| S21 `type: "dataset"`, values never shown | accepted, mapped to `SemanticModel` through `meanings` | 889 |
| S14 child condition stated without the child's catalog | accepted and runnable | 903 |

`exclusion_unmatched` is a run-time stop (`runs/execution.ts` `unmatchedValues`), checked against the records actually read. It does not read the plan view.

So what the plan shows decides how many calls an agent needs and which route it picks. It never decides whether a wrong statement passes, with one exception: a **guessed member that exists but means something else** passes every check. That's the "push to guess" risk. The only defence is that the agent can see each condition's name and kind before stating it.

### 4. Answers already work on the first call

When the person's words state the condition, a first call with `g1/list` answered returns 561 bytes (S2). The round-trips session covers this in `docs/investigations/round-trips.md`. It complements the changes below but doesn't replace them: an agent can't state a condition it doesn't know exists.

## Options, measured

Each option below is applied to the same plan views. Bytes are per response. The 12 scenarios cover different shapes: list, nested selection, write, files, principals, Power BI, Graph, multi-operation.

**Corpus-wide sweep (first plan, no answers, 1,211 operations):**

| Option | p50 | p90 | p99 | max | Lossless? |
|---|---:|---:|---:|---:|---|
| Current | 219,294 | 226,423 | 234,189 | 242,436 | n/a |
| O1 enumerations deduplicated into `value_sets` | 148,802 | 155,871 | 163,402 | 170,742 | yes |
| O2 operator arrays and child condition trees deduplicated | 103,961 | 109,156 | 114,597 | 121,347 | yes |
| O3 = O1 + O2 | 73,168 | 78,339 | 83,509 | 90,249 | yes |
| O4 enumerations over 12 values replaced by a count | 152,092 | 159,186 | 166,987 | 174,337 | no |
| O6 child lists as index rows, and enumerations over 12 values replaced by a count | 17,709 | 22,269 | 26,926 | 30,417 | no (drops values, like O4) |
| O5 index rows for every condition | 15,698 | 19,311 | 21,595 | 25,990 | via `expand` |
| O7 no catalog, only a key and counts | 2,460 | 4,720 | 8,010 | 12,502 | via a call |
| **R** recommended (changes 1–3 below) | **18,382** | **22,484** | **25,540** | **30,462** | via `expand` |
| R + change 4, first call in a session (texts sent, plus the key) | 18,542 | 22,653 | 25,709 | 30,631 | via `expand` |
| **R + change 4, later calls** (request carries a matching `condition_forms_seen`) | **14,561** | **18,387** | **21,069** | **25,841** | via `expand` and key |

O6 is listed only for comparison: it is smaller than R because it also drops long enumerations, such as the workspace's own `capacityRegion`. R keeps every enumeration on the list's own record.

**Scenarios:**

| Scenario | Current | O3 lossless | R | R + forms by key, later calls | O7 |
|---|---:|---:|---:|---:|---:|
| S1 list workspaces, first | 201,603 | 61,235 | 13,577 | 9,764 | 1,188 |
| S2 list workspaces, filter answered | 561 | 561 | 561 | 561 | 561 |
| S3 list notebooks, first (workspace asked, own list) | 226,573 | 77,721 | 18,492 | 14,679 | 2,079 |
| S4 list notebooks, workspace answered | 29,766 | 23,416 | 9,711 | 5,898 | 1,704 |
| S5 bulk move (write), items asked, fills a list | 22,783 | 19,146 | 9,509 | 5,696 | 2,766 |
| S6 bulk move (write), items stated as a set | 2,315 | 2,315 | 2,315 | 2,315 | 2,315 |
| S7 Airflow job file write, first (3 identities and a file path) | 224,928 | 78,419 | 23,019 | 18,398 | 5,510 |
| S8 connection role assignment, principal choice (write) | 13,401 | 12,901 | 11,562 | 6,941 | 3,591 |
| S9 Power BI datasets in a group, first | 41,022 | 30,179 | 13,044 | 8,423 | 2,048 |
| S10 Graph users, first | 4,973 | 4,816 | 4,364 | 1,842 | 1,151 |
| S11 tenant setting override delete (write) | 16,824 | 14,130 | 12,115 | 7,494 | 2,621 |
| S12 multi-operation: datasets in group + refresh | 57,124 | 36,414 | 19,379 | 14,758 | 4,748 |
| S13 notebooks in every workspace matching a set | 30,499 | 24,149 | 10,444 | 6,631 | 2,437 |
| S14 workspaces with a notebook named Daily (child) | 903 | 903 | 903 | 903 | 903 |

On a first call in a session, change 4 still sends the texts, so a first call is the R column plus about 160 bytes for the key.

Plans with every input answered (S2, S6, S14) carry no catalog today, so no option changes them. All of the savings fall on the first call and on the call where a list is first asked.

## Recommendation, ranked

### 1. Show child lists as index rows, and expand them on request (the main change)

In `lists[key].conditions`, each `compare: "child_list"` entry becomes one row:

```json
{ "member": "fabric/508", "compare": "child_list", "list": "Items_ListNotebooks", "conditions": 7 }
```

The row adds `"latest": true` only when the child list declares ordering, which is the only case where `latest_where` is allowed. It adds `"incomplete": {...}` when the child's `coverage` says the list may not hold every record (`complete: false`), carrying the coverage facts that say what can still be decided (`complete_below`, `retained_from`; not `basis`). That is the case for 676 child rows across the corpus, from 3 distinct child lists:

- job instances (`fabric/367`): `"incomplete": { "complete_below": 100 }`. The list is decided only when fewer than 100 records are read, and a date bound doesn't help.
- two Power BI refresh-history lists: `"incomplete": { "retained_from": "startTime" }`. A date bound inside the retained window makes the condition decidable.

On these children, `none`, counts and a `where` with no match may come back undetermined. A `where` that finds a match is decided, and so is `latest_where` where ordering says it includes the newest record. Accuracy doesn't depend on the row, because the run reports such a condition as undetermined rather than guessing (`runs/child-selection.ts:19`, `windowCovered` at 60–70). The row lets the agent state a condition that can be decided, or warn the person, before the run. The child operators `where`, `none` and `count_where` follow from `compare: "child_list"`, and `condition_forms.child_list` already says so. Conditions on the list's own record keep their full form, unchanged: `operators`, `groups`, `values`, `meanings`, `comparison`, `field_operand`, `gap`, `lookup`. **No enumeration is truncated.**

New optional input on `operation_plan`:

```json
"expand": [{ "list": "fabric/106", "child": "fabric/508" }]
```

For each entry, the plan view returns that child's full row exactly as today (`offeredConditions` output: `operators`, inner `conditions` with values and meanings, `count_comparisons`, `distinct_by`, `ordering`, `coverage`). `list` takes the same key the response uses under `lists`. For a supplier with more than one list, that key is `operation/records` (`build.ts:965`). Child lists never contain child lists (`inChildList` excludes them, `build.ts:80`), so one level of `expand` covers every operation.

`expand` is a top-level request field, outside `goal` and `answers`. It only changes the view, not the plan: `plan_sha256` hashes `goal`, `answers`, the operations and the rules (`build.ts:1713`), so it stays the same with or without `expand`. It can be sent together with `answers`, so an agent that needs a child's details asks for them in the plan call it was going to make anyway.

Validation is unchanged. A `list` that isn't in this plan's `lists`, or a `child` that isn't a child-list member of it, is refused with `answer_form_invalid` naming the valid child members with their list names. That check must use the same set of children as the index rows. `offeredConditions` skips a child whose list can't be loaded (`build.ts:1009`), while the unknown-member refusal lists members from the corpus. The two sets match in today's corpus (74 and 74), but they're built separately.

**Required with this change:**

1. **Name child lists in the unknown-member refusal.** `reasons.where_members` must name a child list as `fabric/508 (Items_ListNotebooks)`, not as a bare operation id (S15). Otherwise the refusal tells an agent less than the index row does.
2. **Apply it to run responses too.** When a run stops on a question that names a list, the run view emits the same `lists` catalog (`runs/view.ts:956`, through `conditionForms`). The instructions say so too (`plans/sets.md`: a run that stops on such a question carries the same `lists`). So build the index rows where `Plan.lists` is built (`build.ts:973`), not only in `planView`, so plan and run responses both shrink. Then give the run a way to expand. The simplest is for the run's question to name the plan call that expands it: `operation_plan` with the run's goal and the run's **merged** answers (a run re-plans with its first answers plus the answers given since, `runner.ts:304–319`, `340`), plus `expand`. The question carries the run's `plan_sha256`, so the agent can check that the expanded plan is the same plan. It will be, because `expand` doesn't change the sha, but an agent that sends only its first answers gets a different plan and can tell. `operation_describe` of the child operation is an existing alternative for field names, and `child_list_says` already points to it.
3. **Echo a list's own conditions in the plan response.** Today the plan response echoes a set stated on an input in `inputs[].binding.where`, with `mapped_from` when the server mapped the person's word to a value. A list goal's own conditions (`g1/list`) are kept in `steps[].own.where`, which `planView` doesn't render (`stepView`, `view.ts`). For S21, the mapping of "dataset" to `SemanticModel` appears nowhere in the plan response, only after the run in `conditions_read_as`. That gap exists today. Index rows make it matter more, because an agent that doesn't expand sees fewer inner member names and is more likely to state a real member that means something else. Render `own.where` on the goal step, in the same shape as `inputs[].binding.where`, so the agent can check every condition before it runs.
4. **Reword the texts that describe the full child catalog.** `child_list_says` (`config/planning/texts.json`) says the child schema is published under `conditions`. `plans/sets/child-lists.md` says the list entry gives the names of the child's conditions. Both become false with index rows. They should say that the row gives the child's name and condition count, and that `expand` (or `operation_describe`) gives the conditions.

Saves 91.6% of the median first plan (219 KB to 18.4 KB), with a maximum of 30 KB across the corpus. A child expansion costs 0.4–6.9 KB (2.8 KB median), and an agent pays it only when the person's words describe a child list and the agent can't state the condition from the row.

### 2. Drop the duplicated `expressions` text from every list

Each `lists[key].expressions` repeats `condition_forms.expressions` word for word (594 bytes per list). Removing it loses nothing, and the `forms` array already points to the shared text. This is part of R above.

### 3. Send a repeated enumeration once as `value_sets`

When the same enumeration (`values` plus `meanings`) appears two or more times in one response, it is emitted once under a top-level `value_sets: { "v0": { "values": [...], "meanings": {...} } }`, and each condition carries `"values_in": "v0"` in place of `values` and `meanings`. Enumerations used once stay inline, so the change never adds bytes. This is lossless. It saves little after change 1 on a first plan, but it matters for `expand` responses and plans with several lists (the item `type` set appears in most item child lists). It is part of R above.

### 4. Send `condition_forms` texts by version key

`condition_forms` is 2.7–4.8 KB in every plan that has a catalog. After changes 1–3 it is a quarter to two-thirds of what's left (S8: 4.8 KB of 11.6 KB).

- The response always carries `condition_forms: { "sha256": "…", "names": [...] }`.
- The full texts go under `condition_forms.texts` unless the request carries `condition_forms_seen: "<that sha256>"`.
- The sha covers every text, so any wording change resends them.

This saves nothing on the first call in a session, which still sends the texts (about 160 bytes more than R, for the key: median 18.5 KB). On later calls it saves another 21% of the median (18.4 to 14.6 KB). It overlaps with the progressive-instructions session. If that session moves these texts into an instructions topic, the key mechanism is the same, with the topic version as the key.

### Considered and not recommended

- **Omitting or truncating enumerated values (O4).** After change 1, no inline enumeration is larger than 1.3 KB, so the saving is small. Correctness would hold (S16, S21). But an agent that can't see the canonical values gets more `fits_none` and `fits_several` `clarify` questions, and those tell it to ask the person. That costs the person a question the agent could have avoided. Keep values inline. If a corpus enumeration ever grows past a byte budget, move it to `values_in` fetched by `expand`, never to a bare count.
- **No catalog until asked (O7).** This is the smallest option (2.5 KB median), but an agent can't see what a list can be filtered by, so it guesses member names. Refusals catch names that don't exist, but not a real member with a different meaning. Agents would also route around the planner. It also adds a round trip whenever the person describes records by a condition.
- **A size cap that truncates the plan.** Never cut a plan response silently. A cut catalog is the guessing case above, with no signal. Enforce a budget in tests instead (see Tests). If a future corpus breaks the budget, collapse more conditions into index rows with `expand`, which loses nothing.
- **Leaving catalogs out of single-identity questions (optional, later).** A question for one `workspaceId` could show `conditions_in` and a row count without the catalog, because an agent answers it with `match` unless the person describes several records. Measured on top of R + change 4 on a later call, before the `incomplete` facts were added (they add under 0.1 KB to these plans): S3 14.6 → 6.2 KB, S7 18.4 → 5.4 KB, S12 14.6 → 8.5 KB, S9 8.4 → 5.9 KB. The risk is that an agent doesn't learn that this input takes a set chosen by conditions. `answer_forms.set` still says it does, and `expand` would return the catalog. Decide after watching agents use changes 1–4, because this changes a decision an agent makes, not only bytes.
- **Accepting the filter in the first call.** This already works (finding 4, round-trips session). It is complementary: with R, an agent that plans first pays about 18.4 KB instead of 219 KB, so plan-first stays safe for any operation.

## Accuracy: each safeguard against each change

Each change has to keep two properties. An agent can still state every condition correctly, and it is still refused when it states one wrongly.

| Safeguard | 1 child index + `expand` | 2 no `expressions` copy | 3 `value_sets` | 4 forms by key |
|---|---|---|---|---|
| Values and fragments must appear in `said` | Enforced when the answer is evaluated, from the corpus (S17). Unchanged. | Unchanged | Unchanged | Unchanged |
| `clarify` for enumerated values | Built from the corpus with the full `values` list (S16), whether or not the child was expanded. Unchanged. | Unchanged | `clarify.values` stays inline. Only `lists` uses `values_in`. | Unchanged |
| `answer_form_invalid` | Unknown inner members are refused with the valid names (S18). **Needs the fix** that names child lists in the outer refusal (S15). `expand` with an unknown key is refused the same way. | Unchanged | Unchanged | Refusal texts already restate the rule broken (S19, S20). |
| `exclusion_unmatched` | Run-time check against the records read. It doesn't read the view. | Unchanged | Unchanged | Unchanged |
| `none_of` | Refused inside child lists with the reason (S19). On own-record conditions, `operators` stays in full, so `none_of` is advertised exactly where it is allowed. | Unchanged | Unchanged | The `several_values` text explains `none_of`. A stale sha resends it. |
| Nested and child lists | Index rows name every child list and count its conditions, so no route is hidden. Stating one without expanding works (S14, S21). `latest` is flagged only where it is allowed. `incomplete` carries the coverage facts where `none`, counts or an unmatched `where` may come back undetermined. | Unchanged | Shared value sets keep each child's `meanings` with its values. | Unchanged |
| Writes and confirmations | Write plans and set confirmations (`on_failure`, `once`, confirmations at run) don't read `lists`. S6 has no catalog. | Unchanged | Unchanged | Unchanged |
| Multi-operation goals | `lists` is keyed by list and shared across goals (S12: three lists, each once). `expand` is keyed by list, so it is the same for every goal. | Unchanged | Value sets are per response, across goals. | Unchanged |

Where an agent might still guess, and how each case is guarded:

1. **Inner members of an unexpanded child list.** An agent may write `displayName` for a child list without expanding it. If the member exists, the plan is right (S14). If it doesn't, the refusal names the valid ones (S18). The guess that can't be caught is a real inner member with a different meaning. Today an agent sees inner names but not their meaning either, so this is no worse in kind, but it is more likely, because the agent sees fewer names. Two things guard it: the reworded `child_list` text tells the agent to expand when the person's words don't name a member obviously, and the plan echo (item 3) shows the agent what it stated before anything runs.
2. **`condition_forms_seen` after context compaction.** An agent could claim a sha whose texts it no longer has. Refusals restate the rule that was broken. The texts are optional advice for composing answers, not a check, so this costs a refusal and a retry, never a wrong plan.
3. **The plan's echo is the final check, and today it is incomplete.** A set stated on an input comes back in `inputs[].binding.where`, with `mapped_from` when the server mapped the person's word to a value. A list goal's own conditions (`g1/list`) don't come back in the plan response at all. They are echoed only after the run, in `conditions_read_as`. Required change 3 closes that gap, so every stated condition, own or child, is visible in the plan before the run. Without it, the guard for item 1 arrives only after the list was read.

## Tests that should prove it

Add these in `packages/servers/api-operations/test/`. The sweep tests run over the installed-corpus fixture the existing `sweep-*.test.mjs` use.

1. **Completeness: every condition can still be reached** (`sweep-conditions`). For every list in every first plan, the index rows plus `expand` of each child-list row reproduce today's `offeredConditions` output exactly (`deepEqual`). Run the same check on the run view of a run stopped on a list question. This is the test that proves nothing was lost.
2. **Own conditions are unchanged.** For every list, the non-child entries are identical (`deepEqual`) to today's output, including every `values` and `meanings`.
3. **`expand` changes only the view.** `plan_sha256`, `inputs`, `questions`, `runnable` and `blocked` are identical with and without `expand`, and with and without `condition_forms_seen`.
4. **Child conditions without `expand`.** S14 (`fabric/508` `displayName`) and S21 (`fabric/343` `type: "dataset"` mapped to `SemanticModel`) produce the same plan as today.
5. **Refusals.**
   - An unknown outer member names child lists with their list names (S15).
   - An unknown inner member names the inner members (S18).
   - An unknown `expand` key is refused with the valid child members.
   - `none_of` inside a child list is refused (S19).
   - A wrong operator lists the forms (S20).
   - An unstated fragment is refused (S17).
   - A misfit enumerated value gives a `clarify` with the full `values` (S16).
6. **`latest` and `incomplete` flags.** A child row carries `latest: true` exactly when the child declares ordering, and `latest_where` on a child without the flag is still refused. It carries `incomplete` exactly when the child's `coverage.complete` is `false` (676 rows today), with that child's `complete_below` and `retained_from` and nothing else.
7. **`expand` keys.** `expand` accepts the `operation/records` key form for suppliers with several lists. Its valid children are exactly the index rows' children. A run question names a working way to expand: an `operation_plan` call with the run's merged answers and `expand`, whose `plan_sha256` equals the one the question carries.
8. **Plan echo of a list's own conditions.** For S1-, S2-, S14- and S21-shaped plans, the plan response shows the goal's `own.where`. S21 shows `SemanticModel` with `mapped_from: "dataset"`.
9. **Reworded texts.** `child_list_says` and `plans/sets/child-lists.md` no longer say the child's conditions are listed in the row.
10. **`value_sets`.** Every `values_in` resolves. Resolving reproduces the original `values` and `meanings`. No set is used only once. `questions[].answer_forms` never uses `values_in`.
11. **Forms by key.**
   - A matching `condition_forms_seen` leaves out the texts.
   - A missing or different value includes them.
   - The sha changes when any `*_says` text in config changes, as a fixture comparison on config.
12. **Budget** (`sweep-plans`). Every first plan with no answers is at most 40 KB (R max 30.5 KB; R + change 4 max 30.6 KB on a first call, 25.8 KB on later calls). The test prints the largest five, so growth in the corpus shows up as a test failure, not as a silent 200 KB response.
13. **Existing tests.** `planning.test.mjs`' `setOf` helper and the `sweep-*` tests that read `result.lists[...].conditions` for child lists need an `expand` in their request or a resolver helper. Count them as reviewed, not rewritten: they check behaviour that stays the same.

## Overlaps with sibling sessions (noted, not solved here)

- **Round trips.** Answering on the first call already works. A clearer `answer_ref_unknown` would help agents that answer before they plan. Change 1 makes plan-first cheap enough that neither has to be the only route.
- **Planner discovery.** Their routing doc treats collapsing child lists as a dependency. Change 1 is that collapse, with `expand` as the way to get the detail. I don't recommend expanding when the person's words mention a list, because that is a heuristic on wording. `expand` stays explicit.
- **Progressive instructions.** Change 4 is the same idea as loading instruction topics on demand, applied to the planner's `condition_forms`. Use one key and version scheme for both.

## Review

An independent session checked this investigation against the existing build, without rebuilding. Its report is `plan-response-size-verification.md` in the shared side-session notes. Every measurement reproduced to the byte, and every accuracy claim held. It found three gaps, fixed in this revision:

- run responses carry the same catalog (required change 2);
- a list goal's own conditions aren't echoed in the plan response (required change 3, and the corrected item 3 under accuracy);
- index rows dropped `coverage` (the `incomplete` facts).

A re-review of that revision reproduced every new number and resolved all findings. It corrected two points, fixed here: the `incomplete` row now carries the coverage facts, because a date bound helps only where `retained_from` is declared; and a run's `expand` route uses the run's merged answers and carries `plan_sha256`. The per-provider table was not independently recomputed.

It also corrected the first-call figure for change 4, the O6 label, and three small figures. Those are fixed above, and the script now measures the first call separately.
