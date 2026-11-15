# One value for every list element, and parents carried by the selected record

Status: implemented at the owner's direction and verified live on 2026-11-15: case 2 test 4 passed, and in case 1 test 4 on build `79bff24d…` the selection across workspaces returned the setup record's 9 records. The offline suite passed on build `dist/cli.mjs` sha256 `b5615bae…` on 2026-11-15 (342 tests, 337 pass, 5 skipped, 0 fail). Amends [0008](0008-planned-operation-chains.md).

Date: 2026-11-15.

## 1. A value stated once for every element of a list

### Problem

A test asked to change every model parameter set to `dev-sql01` to `prod-sql01` through `power-bi/172`. The set filled `body:updateDetails[].name`, and the person's `prod-sql01` was bound to `body:updateDetails[].newValue`. The confirmation showed `{"updateDetails":[{"name":"ServerName"},{"name":"ReportServer"}]}`: the new value had been dropped. Building a request placed a member under an array only when its value was itself an array, and skipped a single value without saying so. 32 corpus operations have a filled list with other members under the same array.

### Decision

- A single value for `A[].x` is placed in every element of `A`. The elements come from the members of `A` that resolve to arrays: a set that fills the list, `each`, a list of values, or a value copied from each such element. Arrays are placed first and single values afterwards, so the order of the inputs does not matter.
- A value is never dropped. The planner blocks a stated single value under `A[]` when no input of `A` gives the list its elements (`blocked_unplaceable`). A run refuses to compose a goal request with a value it could not place (`value_unplaceable`), and sends nothing. Values the planner fixed on its own for an unused optional list are left out as before.
- A request built only from array values is built exactly as before.

## 2. A parent the selected record carries

### Problem

"Who has access to every item this person created" uses `fabric/384`, which needs `workspaceId` and `itemId`. `itemId` comes from the tenant-wide admin item list `fabric/85`, whose records each carry their `workspaceId`. The planner asked for `workspaceId` as its own question and used it to filter `fabric/85`, so a set across workspaces could not be planned.

### Decision

The corpus already declares what is needed, so this is a planner rule and not a corpus change. When an identity input P of an operation has no answer, P is taken from the record selected for another identity input J of the same operation (as `same_record`), and J's list is read without the filter, when all of these hold:

- J is answered with a set that does not fill a list, or with a single record;
- J's source binds an optional input X of J's list from P;
- J's list declares a condition whose filter is X, compared by identity, whose resource is P's own source list. The condition's member is the record member P is taken from.

When the person names P, the list is filtered by it as before. Lists the run reads to the end and confirm as before; a list that is not read to its end still stops a set with `list_incomplete`, so a set is never presented as every record when the list was cut short. Five corpus operations have this shape (`fabric/349`, `363`, `384`, `810`, `811`).

### Consequences

- A request across parents reads the child list once, unfiltered, across the tenant. Such lists can be long and throttled; the read budget, paging and throttling rules apply unchanged.
- A single record named without its parent is found across the tenant; a duplicate name is a `several_matches` question.
- Plans in which P is answered keep their digest. Plans that could not run before can now run.

## Alternatives

- Give `workspaceId` the kind `same_record` in the corpus. Rejected: it would remove the filter when the person names a workspace, and the corpus already says enough.
- Drop the unplaceable value silently, as before. Rejected: it produced a request the person did not ask for.
