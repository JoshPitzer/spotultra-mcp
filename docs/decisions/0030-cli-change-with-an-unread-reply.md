# A CLI change the tenant applied whose reply cannot be read

Status: implemented with offline tests.

Date: 2026-11-22.

## Problem

Since [0029](0029-undeclared-bodies-and-applied-writes.md), the shared executor reports a write that Microsoft answered with a 2xx and whose reply it then could not build (a body that breaks the declared shape, a status the contract does not declare, a body that cannot be read or saved) as applied, and also a write whose accepted long-running operation a later call follows and whose result cannot be read: the reply keeps the error `code`, `http_status`, the `diagnostic` and `successful_write_response: true`, and keeps no uncertainty record. The CLI server's change tools still ended such a step as `failed`, with the applied text as its message, and the CLI stops on `failed`. The change had been made, or had at least been accepted.

## Decision

A change the tenant answers with a success status and whose reply cannot be read is settled by the same check in the tenant that settles a step whose work was interrupted (0026, point 7), at once and inside the work. Nothing is sent again.

1. **Where it is seen.** Every reply the server reads from the executor (`operations/call.ts`, `reply`) is checked for the applied mark: the executor refused it and `successful_write_response` is `true`. That covers a change's own send and the wait on its long-running operation (`waitOperation`). It ends the tool's work there with `ReplyUnread`, which carries the reply's `code`, `http_status` and `diagnostic` (when the reply has one). A read never carries the mark, so a read is unchanged.
2. **Where it is settled.** The step's work in the server (`work/steps.ts`, `launch`) catches it, records the reply under `unread_reply` in the step's entry while the step is still `running`, and runs the tool's own check, the code the status tools use after an interruption. No check was added. The check's outcome is the step's final entry: `completed` with the files and values the check gives; `failed` with `change_not_made` where the check shows the change was not made; `uncertain` with `work_interrupted` where the tenant cannot answer; and a change the check finds still under way (a deploy's long-running operation, a refresh) is waited for again in the same work; if that wait meets an unread reply, the check is made again. A deploy whose long-running operation succeeded but whose result could not be read is completed from the operation's state and its result read with `fabric/92`. A deploy whose reply held no operation id cannot be checked, so it is `uncertain`, as an interrupted one is. A status tool that takes an interrupted wait up again settles an unread reply the same way.
3. **What is kept.** `unread_reply` stays in the final entry, and every status tool reply that gives the entry shows it. A step whose work is then interrupted keeps it when the status tool settles the step.
4. **Texts.** `change_not_made` and `work_interrupted` keep their codes. Their messages now begin with the reason the tenant was checked, `checked.interrupted` ("The work on this step was interrupted", the same messages as before) or `checked.reply_unread` ("The tenant answered the change with a success status, but its reply could not be read (see unread_reply)"), in `config/shared/errors.json`.
5. A file a check writes more than once (a refresh's run file, while the refresh is waited for) is listed once in the entry's `files`.

## Alternatives considered

- **Report the step as `completed` without a check.** Not taken. The work could not take from the reply what the step needs (a new item's GUID, a refresh's request id), and an accepted change is not a finished one.
- **Report it as `uncertain` without a check.** Not taken. The tenant can answer for every tool but a deploy without an operation id, and the owner's rule is that a change is settled by checking the tenant.
- **Add the two unread messages as error entries of their own.** Not taken: each code would then be defined twice.

## Consequences

- This supersedes the CLI consequence of 0029, under which such a step ended as `failed`.
- The check is the one made after an interruption, made at once. A refresh start whose reply cannot be read is settled from the history as it stands then, so a refresh the history does not list yet is `change_not_made`.
- `packages/servers/cli/test/unread-replies.test.mjs` covers it offline with a fake tenant: a binding, a delete, a deploy, a schedule change and a refresh start answered with a 2xx status their contract does not declare, a deploy whose long-running operation's result breaks its contract, and a success and a refusal of a delete and a binding that settle as before. It has not been run against a tenant.
