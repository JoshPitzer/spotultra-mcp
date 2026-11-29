# Time limits that stop work are removed

Status: implemented with offline tests.

Date: 2026-11-21.

## Decision

The owner decided that a limit that stops work after a set time is arbitrary and is removed, with no limit in its place, and that a value that sizes the work (the pages or items of one read, the bytes of one response) is not that kind of limit and stays. Four limits are removed:

1. **The 180-second limit on the length of a call** (`request_timeout_ms` in `upstream_limits` and in `authored_host` of `runtime.json`). It ended every upstream call of the gateway, Microsoft's servers and the authored servers alike, and every request an authored server's private host received. The key, its schema entries, its declarations and its uses in `gateway-core`, `upstream-mcp` and the private host are gone. The private host's HTTP server is given no request or header time limit (`authored_host.no_time_limit`, the value Node.js takes for none). The MCP client library always arms a timer for a request and takes no value for none, so it is given the longest timer Node.js accepts (see "Libraries").
2. **The 30-second limit on one request to the tenant** (`request_timeout_ms` under `limits` of the shared executor's settings, used in `execution/transport.ts`). A request to the tenant now ends when the tenant answers, when the caller cancels or when the application shuts down; a request that streams a file has no limit on silence either. This applies to both authored servers.
3. **The 50-second budget of one call of an `api-operations` run** (`call_budget_ms`). A call of a run goes on until the run ends or stops for one of its other reasons, including a confirmation that is needed and the caller's cancellation, which still pauses the run where the budget did.
4. **The 120-second limit on a run's paged read** (`read_limits.max_duration_ms`).

A call still ends when the client cancels it or when the application shuts down.

## Waiting on the tenant, and the throttling of a later page

The owner then removed two more caps: "there may be legitimate api operations that exceed 60 seconds". The executor's `lifecycle.max_duration_ms` (60000) and `lifecycle.max_polls` (30), which ended one wait on a long-running operation, a linked read or a paged read and handed back `in_progress`, are removed for both authored servers with their declarations and every use, with the stop reasons `time_limit` and `max_polls`. A wait now ends when the tenant says the operation has ended, and a paged read at its last page or at its count of pages or items. A run's `state_poll_max` (30), which paused a run after that many reads of an operation's state, is removed too; `state_poll_delay_ms` stays.

Under the owner's standing rule that the client LLM should not hand-hold what the MCP can complete, the executor no longer gives up on a later page that Microsoft throttles: `page_throttle_retries` and `max_throttle_wait_ms` are removed from its `lifecycle` settings, and such a page is waited for as long as Microsoft asks and read again, however many times.

## Stops that handed unfinished work back

Under the owner's standing rule, "The client LLM should not need to hand hold what the MCP server can complete", every stop that handed unfinished work back only because a time, a number of polls, a number of retries or a budget for one call ran out was removed in both authored servers:

- **A request the tenant throttles with a stated wait** (HTTP 429 with `Retry-After` in seconds) is sent again after that wait, as often as the tenant asks, by the shared transport (`server-core`'s `execution/transport.ts`), for every request of a single call or a run. A 429 that states no wait is returned as before, which keeps a refresh start's 429 reported as the daily refresh limit. The paging code therefore no longer retries a throttled later page itself, and its `throttle_waits` notes are gone.
- **In an `api-operations` run**: the run's own throttling retries and waits (`throttle_max_retries`, `throttle_max_wait_ms`, and `page_throttle_retries` and `max_throttle_wait_ms` under `read_limits`) and the pause of a throttled list read; the count of lists one call reads (`max_list_reads`, stop `read_budget`); the record-batch pause (`record_batch.work_items`, `record_batch_pause`); the file inventory pause (`file_batch.inventory_entries`, `file_inventory_pause`); and the pause between file batches (`file_batch_pause`). A run carries on in the same call until it needs a confirmation, ends, stops for another reason or is cancelled. The size of a file batch stays.
- **Paging counts in the CLI server**: the CLI server's executor carries no count of pages or items, and the paging code applies none when the caller gives none; the size in bytes of one response still applies. `api-operations` keeps its counts.

These stay, by the owner's decision: `unreadable_read_retries`, `in_kind_max_reads`, and the two pauses of a file-set send stage that stalls.

On November 28, 2026, the owner superseded the decision on `in_kind_max_reads` in MCP limits review item 70. A planned inventory now checks every distinct gateway it discovers.

## What stays

- Every value that sizes the work: page, item, byte, depth and count limits; the delays between polls (`min_delay_ms`, `max_delay_ms`, `default_delay_ms`); connection set-up (`connect_timeout_ms`), idle and shutdown times.
- A call still ends when the client cancels it or when the application shuts down.

## Libraries

- Node's built-in `fetch` (undici) ends a request after 300 seconds without headers or without a piece of the body. `@spotultra/upstream-mcp` and `@spotultra/server-core` declare `undici` and pass an `Agent` with both limits off as the request's `dispatcher` (`upstream_transport.no_time_limit` in `runtime.json`, and `no_time_limit` in `server-core`'s `config/execution/transport.json`: the value undici takes for none). The application bundle keeps `undici` external, as it keeps the other runtime libraries, and the application declares it. The version declared is 8.13.1, in the major version Node 26 carries, because 8.0.0 to 8.12.1 carry published high-severity advisories, one of them about the TLS options of an `Agent`.
- The MCP client library arms a timer for every request and cannot be given none; given none it uses 60 seconds. It is given 2147483647 ms, the longest a timer can be set for (`upstream_limits.client_library_longest_timer_ms`). That is the library's ceiling, not a limit Spotultra chose.

## Documents corrected

[0008](0008-planned-operation-chains.md) and [0023](0023-a-body-input-from-a-local-file.md) described the removed limits and were corrected; `docs/development/api-operations.md` and the `api-operations` README were brought into line.
