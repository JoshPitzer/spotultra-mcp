# A secret given as a value is refused with guidance to the Power BI service

Status: implemented with offline tests.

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
