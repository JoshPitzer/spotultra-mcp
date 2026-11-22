# A secret given as a value is refused with guidance to the Power BI service

Status: implemented with offline tests. The alternative "List the withheld inputs on the form" is taken on 2026-11-22 by "The inputs are named up front" below: the form, describe and the plan name these inputs before the client composes, and tell the client never to ask the user for a connection's secret in plaintext.

Date: 2026-11-22.

## Problem

A request member that the contract marks `sensitivity: {kind: "credential", when: "always"}` and gives no `credential_input` takes a secret that no credential binding carries: a connection's password, key, token, private key, passphrase or service principal secret (`fabric/16`, `fabric/20`), or an invitation token (`fabric/393`). Composition withholds such a member, so it has no slot (`safeInput` in `server-core`'s `src/requests/slots.ts`). A client that gave it a value was refused with `compose_refused` and the violation `unknown_member`. That reads as a gap in the schema and invites another spelling. The refusal written for it, `sensitive_input_unsupported` in `validateCredentialInputs`, was never reached, because the unknown member was refused first.

A member marked `when: "uri_has_userinfo_or_query"` (`fileUrl` of `power-bi/195` and `power-bi/249`) takes an address. An address with a user, a password or a query was refused with a bare `sensitive_input_unsupported`, with no violation and no reason.

In a plan, an answer for a withheld member was refused as taking "its value from the record or the runtime". An answer with an address that holds a query was taken, and the run refused it only when it composed the request.

Nothing told the client what to do instead.

Owner decision: "When the client LLM tries to pass a secret, the MCP's refusal does not say only that a member is unknown. It tells the client LLM to have the human create the connection in the Power BI service, and it returns the address of the service's default gateway connections page with that instruction. The client LLM does not simply say 'create the connection': it guides the human through it where needed. The address is data, not code."

## Decision

1. **Which values are secrets.** Two kinds of value are secrets that Spotultra never accepts:
   - Any value, an empty one and `null` included, at a path the contract marks `always` without `credential_input`. The value may be given by the member's own key or inside the object or array element of a key that holds it (`"body:credentialDetails.credentials": {"key": "..."}`).
   - A value of a `uri_has_userinfo_or_query` member that is an address with a user, a password or a query.

   The contract's own lists say which paths these are (`unsupportedCredentialInputs` and `conditionalCredentialInputPaths`, compiled by the loader). No operation, member or credential type is named in code or configuration.
2. **Branches and scopes do not matter.** A secret member stays a secret outside its discriminator branch or scope. A key given under `Basic`, or under an on-premises gateway whose branch is outside the credential type's scope, gets the same refusal and guidance as a key under `Key`.
3. **First, and alone.** Composition checks for secrets before anything else in the values (`refuseSecrets`, called by `requestValues` right after the slot-count check). It reports the first secret path found as the only violation: the `always` paths come first, then the address paths, each in the order the loader sorts them. Whatever else is wrong waits, because the secret changes the whole route.
4. **The reply.** The top-level code is `sensitive_input_unsupported`, which already meant a sensitive input Spotultra does not take and was already the address case's code. The reply carries:
   - one violation with the new code `secret_refused`;
   - a message naming the input;
   - `guidance` with `instruction` and `address`.

   For `fabric/16` with a literal key, `operation_compose` returns:

   ```json
   {
     "violations": [{ "key": "body:credentialDetails.credentials.key", "path": "credentialDetails.credentials.key", "code": "secret_refused" }],
     "guidance": {
       "instruction": "This input takes a secret, and Spotultra MCP never accepts a secret as a value. Do not ask the user for it. Have the user make this change in the Power BI service themselves, and guide them through it where they need it. A connection and its credentials are created and managed on the Manage connections and gateways page:\nhttps://app.powerbi.com/groups/me/gateways\nWhen the user has done it, find what they made through the operations that list it, and go on from there.",
       "address": "https://app.powerbi.com/groups/me/gateways"
     },
     "requests_attempted": 0,
     "successful_write_response": false,
     "execution_metrics": { "...": "..." },
     "error": { "code": "sensitive_input_unsupported", "message": "The value given for body:credentialDetails.credentials.key cannot be sent: this input takes a secret, and Spotultra MCP never accepts a secret as a value; follow the guidance in this reply instead." }
   }
   ```

   The value is never in the reply, the message or a log. `RequestCompositionError` gained `details`, which the executor and the invoker put beside `violations`, so a planned run that stops with `compose_refused` keeps the guidance in its facts.
5. **Configuration.** `server-core`'s `config/requests/secrets.json` owns:
   - `refused`: the reason;
   - `refused_message`: the message's parts around the input;
   - `guidance.address`: the address;
   - `guidance.instruction`: two parts, joined by the address so that it stands on its own line;
   - `reply`: the reply's member names `guidance`, `instruction` and `address`.

   The code is `secret_refused` in `config/requests/violations.json`. The address is the connections and gateways page of the Power BI service. Microsoft documents it as the place where connections and gateways are managed (learn.microsoft.com/power-bi/guidance/powerbi-implementation-planning-data-gateways#install-gateways). In the service, the Settings gear and then "Manage connections and gateways" reach the same page.
6. **Plans.** The planner checks every answer for a member of a step against the same rule before anything else about that answer. This covers answers for members outside the chosen branch and values that a list the person writes gives to an element member. The form's `secret` reads the contract and calls `secretGiven`. An answer that holds a secret is refused with `answer_form_invalid`, as a refused credential value is. Its message names the ref and gives `refused`, and its `details` hold `{"violations": [{"ref": "<ref>", "code": "secret_refused"}], "guidance": {...}}`. `operation_run` plans again when a run starts, so it refuses the same way.
7. **Unchanged.**
   - A withheld member still has no slot and is not on the form.
   - A literal on a `credential_input` member that takes a binding keeps `credential_refused` or `credential_binding_unavailable` and its own remedy, a secret-free value or a binding's name.
   - A required withheld member is still refused with a bare `sensitive_input_unsupported`, and a plan still blocks it with its own text.
   - Any other fault of an address member is still refused with a bare `sensitive_input_unsupported`: a scheme other than HTTPS, a fragment, outer white space, a control character, or a value that is not an address.
   - A member the contract does not declare is still `unknown_member`, and an answer for a ref a plan did not return is still `answer_ref_unknown`.

## Alternatives considered

- **Reuse `credential_refused`.** Not taken. Its remedy, in its text, in the planner and in the documentation, is a secret-free value or the name of a credential binding, and a withheld input takes neither. A client would try a binding.
- **A new top-level code.** Not taken: `sensitive_input_unsupported` already means this, and the address case already returned it.
- **Guidance on each violation.** Not taken: it is the same for every secret, so the reply carries one copy.
- **Report every violation, with the secret among them.** Not taken: the client would fix the other faults and still could not send the request.
- **List the withheld inputs on the form.** Not part of the owner's decision; the plan already blocks a required one.

## Consequences

- `server-core`: `src/requests/credentials.ts` (`secretGiven`, `secretGuidance`, `refuseSecrets`), `values.ts`, `types.ts`, `src/execution/invoke.ts` and `src/execution/executor/outcome.ts`; `secretGiven` and `secretGuidance` are public exports.
- `api-operations`: `src/composition/planning.ts` (the form's `secret`), `src/planning/types.ts` and `src/planning/build.ts` (`secretAnswer`).
- No instruction topic or tool description changed. `servers/rest-api` already says that a secret input is refused and that the user creates such a connection in the Power BI service, and the refusal now says so itself.
- `packages/server-core/test/secrets.test.mjs` covers synthetic shapes: a query parameter, a member inside an object, a member inside array elements, and an address with a query or a user. It also covers an empty and a `null` value, a secret beside other faults, undeclared members still unknown, and an address refused for another reason. `packages/servers/api-operations/test/secrets.test.mjs` covers the corpus shapes `fabric/16`, `fabric/20`, `fabric/393`, `power-bi/195` and `power-bi/249`, the tool reply, unknown members, a binding input's literal, and the plan and run refusals. None has been run against a tenant.

## The inputs are named up front

Amended 2026-11-22. Offline tests only; nothing was run against a tenant.

Owner decision: "yes say upfront, guidance to the client LLM never to elicit connection secrets". The guidance says "plaintext" (owner's correction).

The refusal came only after a client had given a secret, so a client could already have asked the user for one. The form left such inputs out without saying so. Its `value_sources` listed them as `kind: person`, which reads as something to ask the person. The plan's `credentialType` question opened them without a word.

1. **Which inputs.** The same rule as decision 1: `unsupportedCredentialInputs` and `conditionalCredentialInputPaths` of the contract, in or out of branch and scope. `secretInputs` in `server-core`'s `src/requests/credentials.ts` lists them in that order, each with its `when`: `inputs.when.always`, or `inputs.when.address` for an address member. A member that takes a credential binding (`credential_input`) is not one.
2. **The notice.** `secretInputsNotice` builds `secret_inputs` with three members:
   - `members`: the inputs, each with its slot key (or its plan ref) and `when`;
   - `instruction`: `inputs.instruction` joined by the address;
   - `address`: `guidance.address`, the one value the refusal's guidance also uses.

   An operation with no such input gets no member at all. For `fabric/16`, `operation_form` returns, before `slots`:

   ```json
   "secret_inputs": {
     "members": [
       { "key": "body:credentialDetails.credentials.key", "when": "Always: no value is accepted, an empty one included." },
       { "key": "body:credentialDetails.credentials.passphrase", "when": "Always: no value is accepted, an empty one included." },
       { "key": "body:credentialDetails.credentials.password", "when": "Always: no value is accepted, an empty one included." },
       { "key": "body:credentialDetails.credentials.privateKey", "when": "Always: no value is accepted, an empty one included." },
       { "key": "body:credentialDetails.credentials.servicePrincipalSecret", "when": "Always: no value is accepted, an empty one included." },
       { "key": "body:credentialDetails.credentials.token", "when": "Always: no value is accepted, an empty one included." }
     ],
     "instruction": "These inputs can take a secret, and Spotultra MCP never accepts a secret as a value: give none of them a secret, and see each one for when its value is a secret. Never ask the user for a connection's secret in plaintext, in the conversation or in any other way, whichever of these it is:\n- a password\n- a key\n- a token\n- any other secret\nThe user creates the connection, or makes this change, in the Power BI service themselves and enters the secret there; guide them through it where they need it. A connection and its credentials are created and managed on the Manage connections and gateways page:\nhttps://app.powerbi.com/groups/me/gateways\nWhen the user has done it, find what they made through the operations that list it, and go on from there.",
     "address": "https://app.powerbi.com/groups/me/gateways"
   }
   ```

   `power-bi/195`'s `body:fileUrl` has the `when` "When its value is an address that holds any of these:", followed by a user name, a password and a query, one per line, and "An address that holds none of them is accepted."
3. **Where it stands.**
   - `operation_form`: before `slots` (`src/execution/form.ts`).
   - `operation_describe`: first, and its embedded form does not repeat it.
   - `operation_plan`: after `goal`, by plan ref, for every step's such inputs.
   - Plan entries carry the same notice, limited to the inputs concerned. A question carries it before `answer_forms` when its ref is such an input or encloses one, or when it is a choice, or the selector of a choice, one of whose branches holds one; for `fabric/16` that is the `credentialType` question. A `blocked` entry (a required such input, whose `blocked_sensitive` detail is unchanged), an `optional` entry and a `written_lists` entry carry it under the same rule. A run that stops for answers shows the plan's questions as they are.
4. **The value-source view.** Each member of `value_sources.members` at or under such an input carries `secret_input: {when, says}`; `says` is `inputs.marked` joined by the notice's name and tells the client never to ask for it, whatever the entry says of where the value comes from. The corpus file and its shape are unchanged: the mark is added to the view only (`valueSourceView` takes a marking function, which `api-operations` fills from the planning form's `secretInput`).
5. **The instructions.** `servers/rest-api`'s "Connections" section opens with the rule: never ask the user for a connection's secret in plaintext, in the conversation or in any other way, since the user enters it in the Power BI service, with the kinds of secret one per line. Its closing paragraph no longer repeats it. No tool description changed: the notice stands first in each reply that lists inputs.
6. **Unchanged.** The refusals of decision 7 and their texts, the `guidance` of a refusal, `credential_refused`, `credential_binding_unavailable`, `sensitive_input_unsupported` and `unknown_member`.

### Alternatives considered

- **Slots for the withheld inputs.** Not taken: a slot invites a value.
- **The full notice on each marked view member.** Not taken: the view member carries its `when` and a pointer to the notice in the same reply, which holds the instruction and the address once.
- **Marking the plan's `inputs` entries.** Not taken: they report state, and the plan's notice names the same refs just before them.
- **A clause in the tool descriptions.** Not taken: the notice is the first thing in each reply that lists inputs.

### Consequences

- `server-core`: `src/requests/credentials.ts` (`secretInputs`, `secretInputsNotice`, `secretInputMark`, public), `src/execution/form.ts`, `src/sources/view.ts`; `config/requests/secrets.json` gains `inputs` and the reply names `secret_inputs`, `members`, `key`, `ref`, `when`, `secret_input` and `says`.
- `api-operations`: the planning form's `secretInput` (`src/composition/planning.ts`), the planner's notices (`src/planning/build.ts`, `types.ts`, `view.ts`) and the form and describe replies (`src/server/operations.ts`).
- `spotultra-mcp`: `config/instructions/servers/rest-api.md`.
- A value-source member that only encloses such an input, without being at or under it, is not marked; no corpus operation has one.
