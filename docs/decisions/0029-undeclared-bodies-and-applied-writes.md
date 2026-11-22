# Undeclared response bodies and writes Microsoft applied

Status: implemented with offline tests.

Date: 2026-11-22.

## Problem

A write that Microsoft accepted with a 2xx was reported to the client as a failure.

- A response variant that declares no body refused any body the service sent with `response_contract_violation`, and gave no diagnostic. Inside a declared body, members the contract does not declare were already left out. The corpus writes "no schema declared" as "no body", so many terminal 2xx variants declare none, although the services do return bodies.
- The refusal was thrown out of the step that builds the reply, so the HTTP status and the lifecycle outcome were lost. The reply carried only the code, `requests_attempted` and `successful_write_response`. The API operations server then filled in a generic message that pointed at "completion and request-attempt evidence", which a single send never writes.
- The executor counted any error after a 2xx write as an uncertain outcome. It recorded the write as uncertain and refused the identical request for 24 hours, without telling the client that the write had been applied.
- No guidance explained `successful_write_response`. The instruction that a rejected write "did not take effect: fix the cause and send the corrected request" could be applied to a write Microsoft had applied.

## Decision

1. **A body that comes where the variant declares none is set aside**, as an undeclared member is, and the call completes.
   - This holds wherever the reply is read from such a variant: a terminal answer, a long-running operation's result, and an accepted answer that cannot be followed.
   - The body is saved the way every answer is saved, by the same downloads writer, under `spotultra-data/downloads/<plane-directory>/<number>/`. It is named from `Content-Disposition`, else `response.json`, `response.xml` or `response.txt` by media type, else `response.bin`.
   - A terminal or `accepted_untrackable` answer is streamed to its file, so any media type is kept. An empty body saves nothing.
   - The reply's `response.projection_outcome` is `body_set_aside` and `response.data` is `null`.
   - `undeclared_body` holds `note`, `media_type`, `bytes` and the saved file as `download`. `note` says that the contract declares no body for that status and one came, with its media type and size (`undeclared_body` in `server-core`'s `config/execution/results.json`).
   - No `result` handle is issued for a body set aside.
   - A planned run gets the saved body as before when it is JSON.
2. **Every `response_contract_violation` carries a `diagnostic`.** A shape mismatch names the member, as before; a failed match scan now does too. A status the contract does not declare has `path` `response`, `constraint` `declared_response_status`, `expected` `operation_contract`, `actual` `undeclared` and the status as `observed` (`status_undeclared` in `config/responses/diagnostics.json`).
3. **A 2xx write is never reported as a plain error.** Anything can fail after Microsoft's success answer: a body that breaks the declared shape, a body that cannot be read or saved, a status the contract does not declare, a cancellation while saving. Whatever it is, the reply:
   - keeps the error `code`;
   - adds `http_status` and the lifecycle outcome when one was reached (`outcome`, `complete`, `stop_reason` and the rest);
   - includes the `diagnostic` and the saved body as `download`;
   - takes as its `message` the text `applied_message` (`config/execution/invoke.json`): the write was applied, a 202 means accepted and under way, what failed came after that answer, so read the current state and do not send the write again.

   The same holds when a later call follows a write's accepted long-running operation (`lro_operation_id` or a `resume_token`): when the result read after it cannot be projected, stored or saved, the reply is that of an applied write, with the result's status, the outcome, the `diagnostic` and the saved result.

   The API operations server's generic message (`refused` in its `config/server/errors.json`), used when an error carries no message, now explains `requests_attempted`, `successful_write_response` and `outcome_uncertain`.
4. **The uncertainty record is kept only where the outcome is unknown**: a request that may have reached Microsoft and got no answer (a dropped connection, a file changed while it was sent), or a 5xx. A write Microsoft answered with a 2xx is applied, not uncertain, so no record is kept. The same request can be composed again, and the reply tells the client not to send it.
5. **`successful_write_response` is `true` only for a write operation's own request**, or for a later call that follows a write's accepted long-running operation and cannot build its reply from what it read (`followedWrite` in `execution/uncertain.ts`). The transport is told whether the operation is a write, so a read sent with `POST`, and the long-running operation of a read, never set it.
6. **Planned runs follow the same rule.** The invoker counts a write that got a 2xx and then failed as `completed`, or as `accepted` for a 202 (the accepted status owned by `config/contracts/bounds.json`). The error and the applied text are kept on the step, and the write is never `uncertain`. A later step that needs a value from an unreadable body stops as before when the value is missing. A write the invoker resumes after its long-running operation was accepted is counted the same way when its result cannot be read.
7. **Guidance.** `calling/writes` says that a reply with `successful_write_response: true` means Microsoft applied the write, even when the reply also carries an error: read the state, and do not send it again. `servers` adds after its rejected-write sentence that such a reply was not rejected. The descriptions of `operation_send` and `operation_call` name `undeclared_body`, and that of `operation_send` also explains `successful_write_response`.

The changes are in `server-core`:

- `responses/project.ts` and `responses/primitives.ts`: `statusDiagnostic`, `shapeDiagnostic`.
- `execution/projection.ts`: `isFinalResponse`, `declaresNoBody`.
- `execution/executor/result.ts`: the body set aside, `evidence`.
- `execution/executor/dispatch.ts`: the reply after an applied write, and after a followed accepted write.
- `execution/uncertain.ts`: `uncertainOutcome`, `appliedWrite`, `followedWrite`.
- `execution/transport.ts`, `execution/invoke.ts`, `execution/executor/outcome.ts` and `lifecycle/fabric.ts`.

## Alternatives considered

- **Keep refusing a body the contract does not declare and fix only the corpus.** Not taken. The contract is inconsistent in itself: an undeclared member is left out, so an undeclared body is set aside the same way. Corpus contracts will still lag behind services.
- **Return the undeclared body inline.** Not taken. The contract says nothing of its shape, so nothing of it is read against the contract. It is saved and described, as a file answer is.
- **Report an applied write whose answer breaks the contract as a success.** Not taken. The reply could not be built from the answer, so the error and its code stay. Its message, status, outcome and diagnostic say that the write was applied.
- **Keep an "applied" record that refuses the identical request.** Not taken. The uncertainty record blocks only where the outcome is unknown, and the reply states the applied write plainly.

## Consequences

- A 202 whose reconciliation read cannot be followed was read in memory. A body there that is not JSON or XML is still refused while it is read, as `api_response_invalid`, and is reported as an applied write rather than set aside.
- `index.md`, the first instruction page, was not changed. `packages/spotultra-mcp/test/stdio.test.mjs` requires it to stay under 3631 characters, and it is 3630, so the clause is in `servers` and `calling/writes`, which a client loads before any call and any write.
- A CLI write whose body is now set aside completes. A CLI change whose answer, or whose long-running operation's result, cannot be read is settled by the tool's check in the tenant ([0030](0030-cli-change-with-an-unread-reply.md)); at first it ended its step as failed, with the applied text as its message.
- A read whose answer breaks its contract is reported as before, now with its diagnostic. Only an applied write gains the status, outcome and saved body in its error.
- `undeclared-bodies.test.mjs` covers this offline, with synthetic contracts and a stubbed `fetch`, including a long-running write followed by its operation id and one the invoker resumes, each with a result that breaks its contract. It has not been run against a tenant.
