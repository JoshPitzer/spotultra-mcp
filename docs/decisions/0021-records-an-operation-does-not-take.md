# Records of a list that an operation does not take

Status: implemented with offline tests; the one ruling in the corpus rests on a test in the development tenant. Decided by the architect session on the owner's behalf (analysis of the case 4 to 13 tests, finding A-04, owner question D-1).

Date: 2026-11-16.

## Problem

The pool list of a workspace returns the built-in Starter Pool beside the custom pools. "Delete every Spark pool whose node count is above 4" therefore selected it, and nothing said the delete does not apply to it. The tester noticed it only because the confirmation named it. The corpus could say that a list input takes only some records (`many.requires`, one use), but not for an input that takes one record, and not "every record except".

## What the service does

Tested on 2026-11-16 in the development tenant, through this server's own tools: a delete of the Starter Pool (ID `00000000-0000-0000-0000-000000000000`) is answered HTTP 200 with no body, and the pool is still listed, unchanged, straight afterwards. The service does not refuse the request. It reports success and deletes nothing, so a run would have reported the record as done.

## Decision

1. **The corpus says which records of its list an identity input takes.** An identity input may carry `records`: `requires` (conditions a record must meet) and `excludes` (conditions a record must not meet), each a list of `{member, values}` on the list's records, with the ruling and its reason. This replaces `many.requires`; the format changed in place.
2. **A ruling may rest on a recorded test of the service** where Microsoft's documentation is silent, for this class of fact. The reason says what was sent, what came back and what the list showed afterwards. The raw record of the test stays outside the published corpus.
3. **A set leaves such records out and says so.** The run removes them after the conditions are applied. The confirmation's `set.excluded` lists each rule with a sentence, the count, the names and the reason. A set left empty by the rule stops with `empty_set` and says which records were left out.
4. **A record the person names directly stops the run** with `element_requirement`, the rule and the reason, before any confirmation. The check is made for every goal step from the records its inputs resolved to, so it holds whichever way the record was reached: by name, by ID, by a candidate the person chose, or as one of several named elements.
5. **Nothing is sent for a record the operation does not take, whatever the service would answer.** Here the service would answer success; the run would then report a delete that did not happen.
6. **The planner changes nothing.** The list and its conditions are as before, and the record still appears in a read.

## Alternatives considered

- **Guessing from an all-zeros ID.** Not done. It is a fact about one list, and the corpus is where such facts are recorded with their evidence.
- **Leaving the record in the set and relying on the service to refuse it.** The service does not refuse it.
- **Filtering the list.** The list is a read in its own right and must show what Microsoft returns.

## Consequences

- `config/sources/shape.json` reads `records` on an identity input and no longer `requires` under `many`. A corpus older than this change no longer loads its one `many.requires` file; there is no earlier format to support.
- Texts: `excludes_excluded`, `excluded_reason`, `record_not_taken`, `element_requirement` in `config/runs/texts.json`.
- The update of a pool (`fabric/601`) was not tested and carries no rule.
