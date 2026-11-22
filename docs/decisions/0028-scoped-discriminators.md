# Discriminators scoped to a branch of another

Status: implemented with offline tests. The sentence of decision 6 that the value-source documents are unchanged is amended on 2026-11-22 by "The value source states the scope" below: a value-source choice states the same scope, and a choice whose scope disagrees with its contract's makes that operation's value source unavailable.

Date: 2026-11-21.

## Problem

An operation contract declares discriminators for a request body (`body.discriminators`) and for a response variant (`discriminators`): a member whose value selects a branch, and the branch lists the members it takes (`members`) and requires (`required`). Each discriminator was checked on its own wherever it occurs, so one could not be confined to some branches of an enclosing one.

Microsoft's APIs nest them. A connection body is discriminated by `connectivityType`; under its cloud branches a nested `credentialDetails.credentials` object is discriminated again by `credentialType`, each type with its own members (Basic: `username`, required, and `password`; Key: `key`; ServicePrincipal: `tenantId` and `servicePrincipalClientId`, required; Anonymous: none), while under the on-premises gateway branch `credentials` always carries `credentialType` and `values[]`, whatever the type. A schedule's `configuration.type` has a branch whose `occurrence` object is discriminated by `occurrenceType` (DayOfMonth: `dayOfMonth`; OrdinalWeekday: `weekIndex`, `weekday`). Unscoped, the nested discriminator demands a username for an on-premises Basic connection, and refuses members that branch takes.

## Decision

1. **A discriminator may carry `scope`**, naming the enclosing discriminator by its path and the values of that discriminator's branches under which it applies:

   ```json
   {
     "path": "credentialDetails.credentials.credentialType",
     "ownership": "person_owned",
     "scope": { "path": "connectivityType", "values": ["ShareableCloud", "VirtualNetworkGateway"] },
     "branches": [
       { "value": "Basic", "members": ["credentialDetails.credentials.username", "credentialDetails.credentials.password"], "required": ["credentialDetails.credentials.username"] }
     ]
   }
   ```

   `scope` is a closed object of `path` and `values` (`config/contracts/grammar.json`, `discriminator` and `discriminator_scope`; key names in `config/contracts/keys.json`). `path` is written as every other control path of the contract (the discriminator's own `path`, a branch member, a required wrapper): a body or response path with `[]` for array elements. `values` is a list even for one value, as branch values are scalars listed per branch. It is accepted on request and response discriminators alike, and on `person_owned` and `derived` ones.
2. **The loader checks it.** `path` must name a discriminator declared earlier in the same list, at the same array level as the scoped one or at one that encloses it (`rules[].steps[].action` may be scoped by `rules[].kind` or by a top-level `mode`; `mode` may not be scoped by `rules[].kind`); every value must be distinct and one the enclosing discriminator has a branch for. Otherwise the contract is refused with the reason `discriminator_scope_unresolved` (`config/contracts/codes.json`) and the scoped discriminator's path. A malformed scope (another key, no values, a repeated value, a value that is not a scalar) is refused as an invalid contract. Declaring the enclosing one first also rules out scopes that enclose each other in a circle. A path is still declared once (`discriminator_path_repeated`).
3. **When it applies.** A scoped discriminator applies where its enclosing discriminator applies and that discriminator's value is one of `values`. The value is read in the same array element as the scoped discriminator, or in the element that encloses it, or in the body or response at its top. Scopes chain: a scoped discriminator may itself enclose another.
4. **Where it applies it is checked exactly as an unscoped one**: its value is required where its container is present or required, a value with no branch is refused unless its allowed values are open, the selected branch's required members are required, the other branches' members are refused, member types apply, and a derived value is set.
5. **Where it does not apply** its value is neither required nor checked against its branches, a derived value is not set (a stated one is still refused), and its branches' members are neither required nor offered by it: the branch in force of the nearest enclosing discriminator that applies governs. A member that only the scoped discriminator's branches name is refused (`unknown_member` at composition, `response_contract_violation` in a response) unless that governing branch names it or a member that contains it. So an on-premises Basic connection with `values` is composed without a username, and a username there is refused; a Daily schedule's `occurrence.dayOfMonth` is refused, without asking for it.
6. **Plans honour it too.** A value-source `choice` whose `selected_by` names a scoped discriminator is decided after the choice of its enclosing one, with the same check, from what the plan holds for the enclosing member (a stated value, a branch chosen for its own choice, or a fixed value), matched to that discriminator's branch values. Under a branch in its scope the choice is asked and decided as any choice. Under another branch it asks for none of its members: those its governing branch does not name are `not_chosen`, and an answer for one of them, or for the choice itself, is refused. While the enclosing discriminator is not chosen its members are `awaiting_choice` and only the enclosing choice is asked. The value-source documents are unchanged: the scope is read from the contract, its one owner, and the plan's output keeps its shape (the same input states, questions and refusals).
7. **Unscoped discriminators behave as before.**

The shared evaluation is in `server-core`'s `contracts/controls/scopes.ts` (`discriminatorApplies`, `membersOutsideScope`, `enclosingPaths`, `contextRead`), used by the request checks (`requests/discriminators.ts`: the checks on the inputs that are body slots before the body is built, and the checks on the built body for discriminators inside object inputs and arrays), by the response check (`responses/discriminators.ts`), and, through the planning form `api-operations` composes (`composition/planning.ts`, `scope` and `scopeDepth`), by the planner's choices (`planning/build.ts`).

## Alternatives considered

- **Several discriminators at one path, one per enclosing branch.** Not taken: a path stays declared once, and the scope says where its one set of branches applies. A path whose branches differ under two enclosing branches cannot be declared.
- **A scope that only turns the checks off.** Not taken: a member that only the scoped discriminator's branches name (a Basic username) would then be sent under the on-premises branch, where Microsoft does not take it.
- **Every applying ancestor's branch offering members.** Not taken: a top-level branch that offers a whole array would then allow every member inside its elements, whatever the nearer discriminator's branch in force says.
- **Sorting the definitions so enclosing ones come first.** Not taken: requiring the order is simpler to check and to read.

## Consequences

- A client sees the scope in the contract that `operation_describe` returns. The form's slots are unchanged: no slot's `required` or server ownership depends on a scope.
- The checks on body-slot inputs run before the body is built; a refusal there ends composition before the checks on the built body, as before, so a refusal of an enclosing member can hide the refusals inside it.
- An MCP without this grammar refuses a contract that carries `scope`, so it is installed before the corpus uses it.
- The planning form loads the operation's contract beside the executor's form to read its discriminators; nothing of it is added to the form the client sees.
- A plan answers one choice for the whole request: a scoped discriminator whose enclosing one is in array elements is decided only when the enclosing member holds one value, not a value per element; otherwise its members stay `awaiting_choice`.

## The value source states the scope

Amended 2026-11-22, agreed with the corpus, which publishes the same shape. Offline tests only; nothing was run against a tenant.

A value-source `choice` was published without its scope while the contract scoped its discriminator, and `operation_form` publishes `value_sources.choices` from the file, so a client reading the form could apply the `credentialType` branches of `fabric/16` under `OnPremisesGateway`. Decision 6 kept the scope out of the value sources; this amends that sentence.

1. **A value-source choice may carry `scope`**: `{ "member": "body:connectivityType", "values": ["ShareableCloud", "StreamingVirtualNetworkGateway", "VirtualNetworkGateway"] }`. `member` is the selector of the enclosing choice, in the address form of `selected_by.member`; `values` are that selector's values under which the choice applies. It is optional and closed (`choice_scope` in `server-core`'s `config/sources/shape.json`): `member` is a request address, and `values` is a non-empty list of distinct strings that are not blank. The shape language gains a `distinct` list (at least one entry, none repeated; `empty_list` and `repeated_entry` in `config/sources/errors.json`) and the `non_blank` pattern. A malformed scope makes the file's shape invalid: as for any shape failure, the layer is degraded and only that operation's value source is unavailable, with the violation and its JSON path.
2. **The contract stays the owner, and the value source must agree with it.** The planner still decides from the contract's scope, as in decision 6. For every choice of the file, the contract's request discriminator at the choice's `selected_by.member` has a scope exactly when the choice has one, the choice's `member` is that scope's `path` addressed in the body (`body:` and the path, `[]` kept), and the two lists hold the same values. A choice whose selector is not a scoped discriminator of the contract, a presence choice included, agrees only without a scope.
3. **A disagreement is handled as an unusable value-source file.** The operation's value source is unavailable, with a reason that names the choice and both scopes (`scope_disagrees` in `api-operations`' `config/planning/errors.json`). `operation_plan` and `operation_run` refuse a goal operation with `value_source_unavailable` ("The goal operation … cannot be planned: …") and block an input the operation would supply (`blocked_source`), as for a missing or malformed file. `operation_form` and `operation_describe` return `value_sources: { status: "unavailable", code: "value_source_unavailable", reason }` and keep the value-directory `instructions`.
4. **The form shows it.** Where the file and the contract agree, `value_sources.choices` carries each choice's `scope` as the file states it, beside its `applies`.

### Alternatives considered

- **The planner reads the scope from the value source.** Not taken: the contract is checked by the loader against its own discriminators and governs requests and responses; the value source restates it for clients, and the check keeps the two equal.
- **Following the contract silently where they disagree.** Not taken: the form would show a client a scope the plan does not follow.
- **Checking when the layer loads.** Not taken: the layer is loaded without reading any contract. The check runs where the contract's discriminators are already read, when the operation's planning form is built for a plan, a run or the form.

### Consequences

- The layer's `status`, its `failures`, `spotultra_status` and the corpus check and update validation count shape failures only; a disagreement shows when the operation is planned or its form is read.
- A corpus whose contracts scope a discriminator and whose value sources do not state it leaves those operations unplannable, and an MCP without this shape refuses a file that carries `scope` as an unknown key; the corpus publishes its scopes together with this build.
- With the corpus's `applies: "when-present"` on the scoped choices, a scoped choice under a branch in its scope stays unopened until its selector or one of its members is given: the selector is asked as the plain value the enclosing branch requires, and the choice's members are `not_chosen` until then.
