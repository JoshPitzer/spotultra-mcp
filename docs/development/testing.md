# Local regression testing

Run from the repository root:

```sh
npm test
npm run check:boundaries
npm run check:source
npm run check:literals
```

The test script compiles and bundles first, then uses Node 26's built-in runner. No test framework dependency is added. Authentication fixtures use Node's experimental module-mocking flag only in the test process; this flag is not part of product startup.

## Current state

On 2026-11-13, after the onboarding command, status entry and instructions notice were added, the application, authentication, gateway and upstream suites passed 147 tests with zero failures, cancellations or skips. After login was changed to report the failing resource and keep the resources that signed in, the same suites passed 149 tests. After `spotultra_status` and `spotultra_instructions` were added and the startup instructions made fixed, they passed 150 tests. This run used temporary directories and local listeners only.

Since [0005](../decisions/0005-corpus-driven-api-operations.md) the `api-operations` package had no tests. On 2026-11-13, with the planned chains of [0008](../decisions/0008-planned-operation-chains.md), it gained 62, under `packages/servers/api-operations/test/`:

| File | Coverage |
| --- | --- |
| `sources.test.mjs` | Value-source loading: available, unavailable (no rules file, unsupported version, unknown rules key, invalid JSON), degraded with the file and JSON path for each per-operation shape failure; slot-key mapping; word mapping; the check that a value appears in the person's words. |
| `planning.test.mjs` | Supplier lists take no optional input from answers; `same_as` only within one list; derived discriminators set; My workspace blocks; no value-directory guidance. Questions, chain order, bindings and filters; deterministic plan digests; refusal of client values, missing or non-matching `said`, and unknown refs; fixed values, choices, external and other gaps; per-record goals tied by `same_as` and `from_record`; a set inside a set in either answer order, and the refusal of sets that are not nested, of a nested set that fills a list and of a nested condition on another list; conditions on members three and more levels deep; hand-overs with state. |
| `runs.test.mjs` | Runner behaviour through a fake invoker, including the findings of the independent review (uncertain writes remembered across runs, identity conditions resolved by id, meanings on numeric identities, per-record conditions on incomplete lists, element requirements and limits for named elements and shared limits, allowed values for copied fields, multi-list read goals, stated answers in every response): a read-only chain, zero and several matches and a candidate chosen by the person, confirmation and digest binding, splitting at the element limit, per-record ordering with a failure partway, uncertain writes never resent, `many.requires` exclusions, empty and oversized sets, conditions on another resource, Retry-After on reads, dependent second confirmations, long-running pauses, state-tracked jobs, account binding and refused plans. |
| `collection.test.mjs` | The `operation_result` filter on the shared walker: any element, exact equality, empty or absent arrays, contains and search; the walker through two array levels; the shared matcher's grouping by first array. |
| `kin.test.mjs` | In-kind lists ([0011](../decisions/0011-in-kind-lists.md)), 27 tests added on 2026-11-15, through the same fake invoker with a two-plane connections fixture: a list goal that reads the other plane once per parent, merges by key and reports matched, added, differing and failed reads; origin kept through projection; a set whose records are all in-kind-only (nothing sent), a mixed set (own records written, the rest withheld) and a declared write; the empty-set text; a condition on an unsupplied member; lookup by stated id for a read and a write; the reverse direction; throttling stops and a refusal ends the fan-out; the plan step, its digest with and without a join; an absent, malformed and invalid join file; a corpus without the file; a token used in a later run; unlisted values; a request that cannot be composed; a confirmation with no set; a list-filling set; a copied value the other plane does not supply; a pause and continue in the fan-out; cancellation; the read cap; and a join whose other operation has no usable value source. Live, on 2026-11-15 against the development tenant with a development corpus: `fabric/15` returned 27 connections (3 only from `power-bi/123`) with a 401 reported for one gateway; `fabric/18` over the Analysis Services connections stopped with `in_kind_only` and sent nothing. |
| `corpus.test.mjs` | The real runtime, executor and invoker against a configured corpus release with a stubbed `fetch`: continuation paging read to the end, a filter sent, and exactly one write with the expected body after confirmation; an uncertain write refused afterwards by both routes, in both directions; the form without superseded instructions. It runs only when `SPOTULTRA_TEST_CORPUS_ROOT` names a release that publishes value sources, and is skipped otherwise. |

The application gained `packages/spotultra-mcp/test/corpus-install.test.mjs` ([0009](../decisions/0009-corpus-installed-from-git.md)): nineteen in-process tests against temporary fixture git repositories covering:

- a first install of only the corpus content;
- leaving an install alone, fast-forward updates and new planes;
- refusal of local changes, local commits, a foreign origin and an unmanaged folder, with nothing discarded;
- an update without an explicit repository following the installed origin;
- validation failures on install and on update, the update returning to the previous commit, and a repository whose index cannot be read;
- pinned tags;
- missing git (also macOS's git stub without the Command Line Tools), an unreachable or missing repository, a repository with no commits, and option-like input;
- a repository that answers 401 over HTTP: a control run shows git would otherwise call the configured askpass helper, and the shipped git environment stops it, reporting `reason` `access`;
- a refused connection reported as `network` and a silent server reported as `timeout`;
- the status fields and the next step for a missing corpus;
- keeping the corpus current: an update's summary of operations added, removed and changed; a check that previews an update without changing the corpus, after which status reports it locally, and a check reported as due after the interval; local changes that block an update without being discarded; and a corpus that is not installed, not managed by setup, unreachable, or a machine without git;
- an update that retires an operation, counted as retired rather than changed.

`packages/spotultra-mcp/test/permissions.test.mjs` checks every permission in `config/setup/permissions.json` against the permissions its API publishes (`data/published-permissions.json`): it must exist, be enabled, and be in the consent class it is listed under ([0012](../decisions/0012-named-sign-in-scopes.md)).

`packages/spotultra-mcp/test/setup-corpus.test.mjs` runs the built CLI end to end: the shipped default is the official repository; a plain `setup --data-home` creates `spotultra-data` and `_operations` and installs from the shipped default; an existing `spotultra-data` without `_operations` keeps its files and gains the corpus; an installed corpus is left alone and moves only with `--update-corpus`; the flag, the environment variable and the profile each replace the default; an unreachable default, an empty default, a default that needs credentials and a machine without git each leave `spotultra-data` set up, explain the cause and exit 1, with no prompt; `corpus check` finds an update that `spotultra_status` then reports, and `corpus update` applies it and says what changed and that the client must be restarted; and `corpus check` without an installed corpus names the setup command.

Every CLI test runs git through `test/corpus-fixture.mjs`: network transports are disabled (`GIT_ALLOW_PROTOCOL`), the system and global git configuration are ignored, and the shipped default is rewritten to a local fixture repository with `url.<base>.insteadOf`, so no test reaches the real repository. The corpus tests skip with the reason stated when git is not installed. The lifecycle tests cover `corpus_root_missing` for an explicit root and `corpus_root_unconfigured` for a missing install.

Retired operations ([0010](../decisions/0010-retired-operations.md)) are covered by `packages/servers/api-operations/test/retired.test.mjs`, five tests on fixture corpora:

- search returns retired operations after live ones, with their replacements and message; describe returns only the retirement; a lookup by method and path still finds one; hierarchy counts them apart;
- form, compose, send, call, plan and the executor refuse them with `operation_retired`, naming the replacement;
- the value-source layer skips them;
- thirteen malformed records (an unknown, retired or self replacement, both or neither of `replaced_by` and `no_replacement`, an empty or duplicate list, a bad or missing date, blank evidence, an extra key, a blank `when` or `reason`) each refuse the corpus;
- a revision reports retired operations, and a change counts newly retired operations apart from changed ones.

For conditions inside arrays ([0008](../decisions/0008-planned-operation-chains.md)), `runs.test.mjs` adds any-element selection ignoring case; empty, absent, null and non-array values; an empty set naming values seen inside the array; fixed values in an array; two array levels; one element meeting every condition on its array (an Owner test where another user is Owner does not match), the same outer and inner element through nested arrays, and an array of single values; an identity in an array resolved through its list, with a misspelt name asked about; a per-record identity in an array; and a per-record condition not kept when the resolved record has no identity. `planning.test.mjs` adds binding by the short member with `[]`, the `said` requirement, and several conditions on one array.

For several and excluded values ([0008](../decisions/0008-planned-operation-chains.md)), `planning.test.mjs` adds `any_of` and `none_of` plans with each value under its own ref; the `said` requirement per value; the refused forms (a bare list, an empty or nested list, both words, a modifier); allowed values mapped per word and no filter bound; an unmapped word asked about and answered at its own ref; one lookup step per identity value; the operators and their meaning in the set question; and the refusals for a per-record condition, `none_of` in a child list, `none_of` beside another condition on the same array, and a looked-up value in an inner set. `runs.test.mjs` adds one read, one confirmation and one run for "File or Folder"; an exclusion that keeps records without the field, with `records_read` and the sentence in the confirmation; several exclusions beside another condition; the `exclusion_unmatched` stop; an unmatched included value noted; allowed values without the filter; identity values by name, by ID and by a chosen candidate; "some element" and "no element" inside an array; `any_of` in a child list; and `none_of` in the inner set of a set inside a set.

For part of a text ([0008](../decisions/0008-planned-operation-chains.md), "Part of a text"), `planning.test.mjs` adds a runnable plan for `contains`, `starts_with` and `ends_with` on the workspace delete fixture with the test held in the binding; the fragment refused when it is not in `said`, is part of a longer word, or differs by a separator, while a plain value is still checked as before; the refused forms (another key, two keys, an empty, blank or non-text fragment, a modifier) and the refusals on an allowed-value, date, identity and ruling-made exact-value condition; the fragment answered on the condition's own ref; the operators and their explanation in the set question; and a fragment as an entry of `any_of` and `none_of`, inside an array and inside a child list. `runs.test.mjs` adds one read, one confirmation naming every matching workspace and one run that deletes them; `starts_with` and `ends_with` ignoring case, outer spaces and the Unicode form, and never selecting an absent, `null` or non-text value; an empty set that sends nothing; a plain value that is only part of a name selecting nothing; fragments beside other conditions and among `any_of`/`none_of` values; an excluded fragment no record has stopping the run and an included one noted; and a fragment inside an array and inside a child-list condition.

`planning.test.mjs` adds a plan refused when its goal, or a lookup it needs, is a retired operation, against a control where the same lookup is planned.

For members at any depth and a set inside a set ([0008](../decisions/0008-planned-operation-chains.md)), `runs.test.mjs` adds selection by a member three levels deep in one named workspace, where records without the member (a group, a service principal, a `null` object on the path) are not selected; a five-level allowed value, a deep external identity stated as its value and a deep text value, each beside the earlier cases' fields; a nested run that reads the outer list once and the inner list once per outer record, confirms the targets grouped by outer record with the caller-scope sentence, and writes only those; writes that stop at the first failure across groups; an outer record with no match contributing nothing and an empty total stopping with nothing sent; the write ceiling counted across all outer records; an inner read failure that names its outer record; a pause on the time budget between inner reads that resumes without reading again; a value of the outer record filling each inner record's request; and a per-record identity condition resolved in each record's own scope, with no list read for a record without the member.

For carrying on past refused records ([0019](../decisions/0019-carrying-on-past-refused-records.md)), `runs.test.mjs` adds twelve tests on a set of report deletes: the confirmation offering the second digest while its own digest still stops at the first failure, with counts and the reason in the result; a refused record passed over, every other record sent once and the record named with Microsoft's code and message; a request that was not sent passed over, and refusals not in a row never reaching the limit; the stop at the limit of refusals in a row, with the rest `not_sent` and released; an uncertain and a throttled outcome still stopping the run, the uncertain one never resent in a new run; two operations per record, where a refused first step skips and releases that record's second; a pause on the time budget after a refusal, where `continue` composes, confirms and sends nothing again; a long-running operation that ended failed, named with the reason it reported; a set sent as separate requests; a single record offering no choice; and the tool description and `read` schema.

The full suite, run with `SPOTULTRA_TEST_CORPUS_ROOT` set to a corpus root (the folder that contains `index.json`) whose value sources are at schema 2.7, passed 251 tests with zero failures, cancellations or skips. Without that variable the five `corpus.test.mjs` tests skip and the other 246 pass. No test clones a real corpus repository or writes to a user's `spotultra-data`. No Microsoft call was made; the tests use synthetic data, a fake invoker or a stubbed `fetch`. Acceptance testing against the tenant is done separately and is not part of `npm test`.

## API/data result before 0005

On 2026-11-12 the owner explicitly authorized completing the tests. The full local suite, including the since-deleted `api-operations` tests, passed 216 tests, with zero failures, cancellations, skips or pending tests. The Node-reported duration was approximately 4.1 seconds, excluding the preceding build.

Coverage includes the existing authentication, gateway and HTTP/SSE regressions plus selected-account context, private credentials/hosting, explicit data setup and preservation, an actual CLI/stdio/private-HTTP discovery path, REST admission/projection/limits/202 handling, DAG snapshots and dependencies, user-file isolation, account-bound storage, cross-instance retention and late-publication guards.

The first sandboxed execution refused loopback listeners with `EPERM`. The suite was rerun with local-listener access; no tests were skipped. That run identified an oversized-string error classification mismatch and two raw HTTP fixture issues. The storage boundary now reports `storage_object_too_large` for an oversized valid string. The fixtures use Node HTTP for exact Host substitution and a declared-length rejection without a broken-pipe upload race. The complete subsequent suite passed.

Build, package-boundary, no-comments, maintained runtime-schema and deterministic operation-import checks also passed. These checks and tests use synthetic identities, temporary files, injected Microsoft responses and local listeners. No native cache access, browser sign-in, Microsoft calls, cloud changes or commits were performed. Live delegated permissions and response-format compatibility remain separate verification.

## Previous serialized-cache baseline

Before the API/data increment, the serialized-cache implementation passed 107 local tests. That historical run had zero failures, cancellations, skips or pending tests and took approximately 1.5 seconds, excluding build.

| Area | Passed | Coverage |
| --- | --- | --- |
| Authentication | 36 | Cache lane ordering/exclusion, pending and active cancellation, deadlines, account resolution, bounded retries, selected identity, and late results. |
| Gateway core | 44 | Progressive discovery, pagination, schema digests and dialects, argument validation, context binding, provenance, JSON bounds, completion and uncertainty facts, and no replay. |
| Application and stdio | 10 | CLI help/status without state creation, actual stdio discovery, broker errors, provenance admission, and configuration policy. |
| Upstream HTTP | 17 | Local SDK round trips, auth/error preservation, cancellation/deadline recovery, output validation/session retention, SSE lifetime, and bounded catalogs. |

The authentication stress test creates 20 fresh instances and performs four staggered Fabric/Power BI acquisitions in each. Its mock SDK throws if operations overlap. All 80 acquisitions succeeded, with one maximum active SDK operation and one account lookup per instance.

## Isolation and limits of evidence

Tests use synthetic identities, temporary state directories, fake credentials, and local loopback servers bound to OS-assigned ports. Native authentication runtime calls are mocked. No browser, Keychain, DPAPI, Azure CLI session, Microsoft endpoint, or tenant data is used.

The loopback server tests require the execution environment to permit local listeners. A listener permission failure is an environment failure, not a reason to skip or label the product as passing.

In-memory MCP links are used only in tests, consistent with the accepted production transport boundary. The HTTP tests include an actual SDK handler plus retained-session protocol fixtures.

These results do not establish the live MSAL/native-cache behavior or Windows support. Keep those qualifications in [limitations](../limitations.md). A live Microsoft run requires its own authorized scope and must not be inferred from `npm test`.

For naming one record by more of its fields ([0008](../decisions/0008-planned-operation-chains.md)), the connections fixture source lists `displayName`, `connectionDetails.path` and `connectionDetails.type`. `planning.test.mjs` adds the question offering all three; a plan from `{"connectionDetails.type": "MySql"}` alone and with a second pair; the refusals for a value not in `said` and for a member the source does not list, naming the listed ones; a `narrow_by` member in a `match` answer; and `from_record` offering and binding a nested member. `runs.test.mjs` adds one match selected, ignoring case, with the write waiting for confirmation; several matches stopping with candidates whose `show` holds the path, type and ID, the chosen token resuming the run, and nothing written before; two pairs that must both match; part of a value matching nothing; an unnamed record named by its path; a name still naming a record; and more matches than `max_candidates` cut at the limit, with the sentence and `candidates_cut_short`.
