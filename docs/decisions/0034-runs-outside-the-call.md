# A run of many operations is carried outside the client's call

Status: implemented with offline tests.

Date: 2026-11-22.

## Problem

An `api-operations` run did all its work on the client's call ([0008](0008-planned-operation-chains.md)). Its work took the call's abort signal, so a client that cancelled or lost the call stopped the run, usually leaving it `paused` for a `continue`. A run that repeats its goal for each record of a list, such as reading the reports of each of 3,000 workspaces, sends one request per record, and the client had to hold its call open for all of them. The `cli` server already carries its work outside the call ([0026](0026-cli-server.md)).

The owner decided on 2026-11-21 that a run of many operations is carried by the MCP outside the call, as the `cli` server's work is, and that a run of a few operations stays inside the call. Once asked, the MCP finishes what it can finish on its own and hands back only for a decision or an approval from the person, or an input it was not given. The client waits at least 10 seconds before it asks how the run stands, and before each time it asks again. No limit stops the work after a set time or count.

## Decision

1. **Which runs.** A run is carried outside the call when its plan repeats the goal once per record: `Plan.set` is present with `fills` false (`repeats_goal` in the plan), or `Plan.set.outer` is present (`read_for_each_record_of`). This is decided from the plan before any request is sent; no count decides it. Every other run works inside the call as before and never has the status `running`.
2. **Start.** `operation_run` checks a start as before (plan again, compare the digest, refuse a plan that cannot run), stores the run, starts its work in the server and replies at once with the run's view, the status `running` and `wait_seconds` (10, `config/runs/limits.json`).
3. **The work is not tied to the call.** It runs on an abort controller of its own, held in `server-core`'s work registry (`src/work/registry.ts`), which the `cli` server's steps use too. The end of the call, its cancellation or a timeout does not stop it.
4. **Where the work stops.** At a question (`needs_answer`), before a write (`needs_confirmation`), or at its end (`completed`, `failed`, `stopped`). Where a run inside the call would stop as `paused` without the person being needed (a goal read answered `in_progress`, a file stage in its send phase that has records left), the work carries on by itself, as `continue` would.
5. **`status`.** `{ run_id, status: true }` replies with the run's view and changes nothing. It is answered while the run works, as `read` is. While the run works the reply has the status `running`, `wait_seconds` and the progress the view already shows.
6. **Carrying on.** `answers`, `confirm` and `continue` on a run carried outside the call are checked as before, then its work is started again and the reply comes at once with `running`. `discard` and `read` are unchanged. A mode other than `read`, `status` and `cancel` on a run that is working is refused with `run_busy`.
7. **`cancel`.** `{ run_id, cancel: true }` ends a working run's work: it stops at its next request or wait, a write being sent at that moment is recorded as uncertain as when a send is cut off, and the run ends `stopped` with the reason `cancelled` (`cancelled_reason`). Nothing else stops such a run, apart from the end of the process.
8. **`start_token`.** A start may carry `start_token`. A start whose token equals that of a run the same account holds starts nothing and replies with that run's view. The tool's description tells the client to pass a new random token with every start and to repeat a start that ended with no reply with the same token.
9. **Keeping a run that works.** `run_ttl_ms` is counted from the moment a run's work last stopped, not from its last use, and a run that is working never expires. When room is needed for a new run, a working run is never the one dropped; if every held run is working, the start is refused with `runs_full`. Record tokens keep their own expiry.

## A run's progress on disk

The owner decided on 2026-11-21 that a run's progress is written to disk, so that a long run survives the end of the process and is carried on afterwards. It applies to every run, carried outside the call or not.

10. **Where.** Each run has a folder, `spotultra-data/runs/api-operations/<run id>/`. `runs` is `data.runs_directory` in the application's `runtime.json`; setup creates `runs/`, and composition passes `api-operations` `runs/api-operations` as its `runs_root`. Only `api-operations` writes there, through `server-core`'s replacing writer, one run's writes in order.
11. **What.** `run.json`: the run's id, account, `start_token`, goal, answers, `select`/`max_items`/`max_bytes`, plan digest, status, the time its work last stopped and the time the record was written, and its stop, questions or result; replaced in one move whenever its status can change. `reads/<nnn>.json`: one finished list read, written once, numbered in the order the reads finish. `tokens.json`: the record tokens the run gave out and what each refers to, replaced when one is added. `progress.jsonl`: `sending` with the item, the step and the composed request's digest, on disk before the write is sent; `settled` with the step's result.
12. **What is never written.** No access token, no credential, no content of a write (a write is its digest; a step's continuation is left out), and no confirmation waiting for the person.
13. **How long.** A run's folder is removed when the run expires or is dropped from the store. At start, the folders of runs whose time has passed are removed: the hour counts from `stopped_at`, or from when the record was last written for a run recorded `running`. Closing the server leaves a working run recorded `running`.
14. **Not built yet.** Reading a run back from its folder after a restart, and counting the runs on disk in `max_runs`. They wait on the owner's answer to what a run is rebuilt from (question 4); the owner has answered that writes confirmed but not yet sent when the process ended are confirmed by the person again (question 3).

## Decided by the owner on 2026-11-22

- **An error the work does not expect** (from the executor, the corpus or sign-in) pauses the run: the status is `paused`, `stop.reason` is the error's code (`run_work_failed` when it has none) and `stop.detail` says to put right what the error says and `continue` the run. `continue` takes the work up again; nothing already sent is sent again. The server does not retry on its own. A write whose send is cut off is still `uncertain` and stops the run, as before.
- **`cancel` on a run that is not working** ends a run that waits for the person (`needs_answer`, `needs_confirmation`, `paused`): its confirmation's writes are released and never sent, and the run ends `stopped` with the reason `cancelled`. On a run that has ended (`completed`, `failed`, `stopped`; `ended_statuses`), `cancel` changes nothing and replies with the run's view, so a `cancel` repeated after a lost reply does no harm.

## Consequences

- A client of a long run calls `operation_run` once to start it and then only `status`, at least `wait_seconds` apart, until the status is no longer `running`.
- A run that is working lives as long as the process. The record of its progress on disk, which lets a run survive the end of the process, is a separate step of this work and is recorded when it is built.
- The caller's cancellation no longer reaches a run carried outside the call, so the file stage's checkpoints between interrupted calls are no longer reached by a cancelled call.
