# A CLI change the tenant applied whose reply cannot be read

Status: implemented with offline tests.

Date: 2026-11-22.

## Problem

Since [0029](0029-undeclared-bodies-and-applied-writes.md), the shared executor reports a write that Microsoft answered with a 2xx and whose reply it then could not build (a body that breaks the declared shape, a status the contract does not declare, a body that cannot be read or saved) as applied, and also a write whose accepted long-running operation a later call follows and whose result cannot be read: the reply keeps the error `code`, `http_status`, the `diagnostic` and `successful_write_response: true`, and keeps no uncertainty record. The CLI server's change tools still ended such a step as `failed`, with the applied text as its message, and the CLI stops on `failed`. The change had been made, or had at least been accepted.

## Decision

A change the tenant answers with a success status and whose reply cannot be read is settled by the same check in the tenant that settles a step whose work was interrupted (0026, point 7), at once and inside the work. Nothing is sent again.

1. **Where it is seen.** Every reply the server reads from the executor (`operations/call.ts`, `reply`) is checked for the applied mark: the executor refused it and `successful_write_response` is `true`. That covers a change's own send and the wait on its long-running operation (`waitOperation`). It ends the tool's work there with `ReplyUnread`, which carries the reply's `code`, `http_status` and `diagnostic` (when the reply has one). A read never carries the mark, so a read is unchanged.
2. **Where it is settled.** The step's work in the server (`work/steps.ts`, `launch`) catches it, records the reply under `unread_reply` in the step's entry while the step is still `running`, and runs the tool's own check, the code the status tools use after an interruption. No check was added. The check's outcome is the step's final entry: `completed` with the files and values the check gives; `failed` with `change_not_made` where the check shows the opposite of the change; `uncertain` with `work_interrupted` where the tenant cannot answer; and a change the check finds still under way (a deploy's long-running operation, a refresh) is waited for again in the same work; if that wait meets an unread reply, the check is made again. A deploy whose long-running operation succeeded but whose result could not be read is completed from the operation's state and its result read with `fabric/92`. A deploy whose reply held no operation id cannot be checked, so it is `uncertain`, as an interrupted one is. A status tool that takes an interrupted wait up again settles an unread reply the same way.
3. **Accepted, not yet visible.** A change the tenant answered with a success status was accepted, so here, unlike after an interruption, a check never settles the step as `change_not_made` only because the tenant does not show the change yet. Each check tells the two apart and hands a change it cannot see yet to the path's `unseen` end (`Ends` in `work/steps.ts`), with what it would wait on when it can wait. After an interruption, where the change may never have been sent, `unseen` is `change_not_made` as the table of 0026 states. Here it is the wait when there is one, and otherwise `uncertain` with `work_interrupted`.
   - `refresh_model`: a refresh the history does not show yet is looked for as a refresh under way is: the step stays `running` with `status_tool` and `wait_seconds` until it appears.
   - `bind_connections`: the work records in `handle.sent`, before each binding is sent, how many bindings it has sent. A binding the item's connections do not list yet is not visible when it was sent; only one that was never sent makes the step `change_not_made`. When every binding missing from the list was sent, the step is `uncertain`, with the bindings listed in `values.bound`.
   - `delete_model` and `configure_refresh_schedule` have no such case: a model still there after the delete, or a schedule that differs from the one sent, shows the opposite and is `change_not_made` on either path. `deploy_item` has no `change_not_made`: its check waits, completes, fails with the tenant's message, or is `uncertain`.
4. **What is kept.** `unread_reply` stays in the final entry, and every status tool reply that gives the entry shows it. A step whose work is then interrupted keeps it when the status tool settles the step.
5. **Texts.** `change_not_made` and `work_interrupted` keep their codes. Their messages now begin with the reason the tenant was checked, `checked.interrupted` ("The work on this step was interrupted", the same messages as before) or `checked.reply_unread` ("The tenant answered the change with a success status, but its reply could not be read (see unread_reply)"), in `config/shared/errors.json`.
6. A file a check writes more than once (a refresh's run file, while the refresh is waited for) is listed once in the entry's `files`.

## Alternatives considered

- **Report the step as `completed` without a check.** Not taken. The work could not take from the reply what the step needs (a new item's GUID, a refresh's request id), and an accepted change is not a finished one.
- **Report it as `uncertain` without a check.** Not taken. The tenant can answer for every tool but a deploy without an operation id, and the owner's rule is that a change is settled by checking the tenant.
- **Add the two unread messages as error entries of their own.** Not taken: each code would then be defined twice.

## Consequences

- This supersedes the CLI consequence of 0029, under which such a step ended as `failed`.
- The check is the one made after an interruption, made at once; it differs only in its `unseen` end. A refresh the tenant accepted and never lists is waited for without end, as a refresh in progress is.
- `handle` of `bind_connections` now also holds `sent`. After an interruption the outcome is as before.
- `packages/servers/cli/test/unread-replies.test.mjs` covers it offline with a fake tenant: a binding, a delete, a deploy, a schedule change and a refresh start answered with a 2xx status their contract does not declare, a deploy whose long-running operation's result breaks its contract, a refresh the history does not show yet and a binding the connections do not list yet (each waited for or `uncertain`, never `change_not_made`), the same refresh and binding after an interruption (`change_not_made`, as before), and a success and a refusal of a delete and a binding that settle as before. It has not been run against a tenant.
