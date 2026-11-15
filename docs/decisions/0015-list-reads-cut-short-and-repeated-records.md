# List reads cut short, and records a list returns twice

Status: implemented at the owner's direction. The first version was built into `dist/cli.mjs` sha256 `79bff24d…` and verified on the tenant for repeated records; its throttling handling was revised after that re-test (below). The revision was verified on the tenant on build `762d9386…` (below), except the in-place wait for a throttled page, which is verified offline only. The offline suite passed on that build on 2026-11-15 (343 tests, 338 pass, 5 skipped, 0 fail). Amends [0008](0008-planned-operation-chains.md).

Date: 2026-11-15.

## Problem

A re-test read the tenant-wide admin item list `fabric/85` twice within a minute. One run paused for throttling twice and read all 162 records. The other stopped with `list_incomplete` and "could not be read to its end (1)", with no HTTP status, code or wait, and its step showed no records read. Reading the step back gave 77 records, two of them twice.

The saved pages of both runs show:

- The stopped run fetched pages 1 to 3 (28, 7 and 42 records) and stopped before page 4. A list read follows its pages inside one executor call; when a later page is refused (here, most likely 429 under the throttling the other run met), the call ends `in_progress` with what it had. The run retried throttling only when the *first* page was refused. A later refused page ended the read, and the executor did not pass on why. "(1)" was the number of executor calls, not pages.
- The duplicates are Microsoft's: every full read of the list, including the complete ones, returns the same two warehouses on page 1 and again on page 2 (162 records, 160 unique). A set drawn from such a read could hold a record twice and so send a write to it twice. In the completed re-test run the duplicated records were not selected.

## Decision

1. **The cause travels with the read.** When a paginated read stops before its end, the invoker returns `read_stop`: the lifecycle's stop reason, the pages fetched, whether the refused page was throttled (429), its wait, and Microsoft's error for that page.
2. **A throttled later page is waited for.** The run waits as Microsoft asks (bounded by `throttle_max_wait_ms`), notes it, and reads the list again from the start, up to `throttle_max_retries` times, as it already did for a throttled first page. Past the run's time budget it pauses, as before. Reading a list again is a read; nothing is replayed that changes anything.
3. **A list still not read to its end stops, and says why.** The stop names the list, the reason in words (a refused page, a page that could not be fetched, or which read limit was reached), the pages and records read, Microsoft's HTTP status, code and wait for the refused page, and what the person can do. Nothing is concluded and nothing is sent, as before. The stopped step shows `records_read`, `list_complete`, `pages_read` and `list_stop`.
4. **Each record is used once.** Records a selection or a condition reads are kept once per identity, the first occurrence winning. The step shows `duplicates_dropped`, and the run notes it in a sentence. A write is therefore never sent twice to one record because the list repeated it. The records of a read goal are shown as Microsoft returned them.

## Texts and settings

Texts are in `config/runs/texts.json` (`list_incomplete`, `page_answer`, `retry_after`, `list_incomplete_remedy`, `stop_reasons`, `throttled_page_pause`, `duplicates_dropped`). Limits stay in `config/runs/limits.json`.

## Not changed

A list that is not read to its end still stops a set or a lookup. Reading a partial list is never presented as every record.

## Revision after the re-test on `79bff24d…`

The re-test read the admin item list while Microsoft was blocking it (`429 RequestBlocked`, "blocked … until" a stated time, `Retry-After: 6`). The run noted a refused page 4, two 10-second waits, and stopped with reason `throttled` and an escaped JSON string as its detail. Completed reads reported `pages_read: 1`.

Causes:

- **Waits capped at 10 s.** The wait Microsoft stated went through the long-running-operation poll delay, whose maximum is 10 s (`max_delay_ms`), so a longer stated wait was cut short.
- **Hidden repeats.** Each wait wrote the same note, and identical notes are shown once, so three waits looked like one.
- **Starting over.** After a refused later page the run read the whole list again from page 1, adding requests to a list Microsoft was already throttling.
- **Not resumable.** A read still throttled after the retries ended the run as `stopped`, which `continue` cannot resume, and its detail was the raw error document.
- **Page count.** The executor reported pages only for a read that stopped early; a completed read counted as one call.

Changes:

1. **A throttled page is waited for in place.** While following pages, the executor waits for a page refused with 429 for the time Microsoft states (`Retry-After`, at least `min_delay_ms`), up to `max_throttle_wait_ms` (30 s) and within the read's time limit, and reads that page again, keeping the pages already read, up to `page_throttle_retries` (3) times per page. The run owns both values in `config/runs/limits.json` `read_limits`. Each wait is noted with its number.
2. **A first page refused with 429** is retried by the run after the wait Microsoft states, no longer capped at 10 s, up to `throttle_max_retries`; each attempt is noted with its number.
3. **When Microsoft's wait cannot be honoured** (still throttled after the retries, a stated wait longer than `throttle_max_wait_ms`, or a wait past the call's time budget), the run is **paused**, not stopped. The detail is plain text: the operation, HTTP status, code and Microsoft's message (including any time it names), the pages and records read, that nothing was concluded or sent, and that the person continues the run (`operation_run` with `run_id` and `continue: true`) after the stated wait, when the list is read again from the start. The stop also carries `facts` (`operation`, `http_status`, `error_code`, `message`, `pages_read`, `records_read`, `retry_after_ms`, `resumable: true`). A throttled read is never kept as a partial list.
4. **Other read failures and `list_incomplete`** also give plain text and `facts`, with `resumable: false`; `list_incomplete` says the run cannot continue and that the request can be narrowed or planned again later.
5. **Pages read** come from the executor for every paginated read.

Not changed: a list read across the in-kind join that stays throttled still stops that run (as in [0011](0011-in-kind-lists.md)); the time named in Microsoft's message is reported as given and not parsed. Resuming from the refused page across calls (rather than reading the list again after a pause) is not done: the paginated read's state is not kept between calls.

## Verification of the revision

2026-11-15, development tenant, build with `dist/cli.mjs` sha256 `762d9386bbc0727733d9afcf7bfa9634069aceac8eee8b2c75069c4c5fae3ac7`: case 1 test 4 passed, with all five checks and every expected-result line met.

- Complete reads of `fabric/85` reported 160 records, 7 pages and `duplicates_dropped: 2`.
- Two runs were each paused once: `429 RequestBlocked` after 3 pages and 77 records, `retry_after_ms` 52000, `resumable: true`. Each completed after one `continue`, which read the list again from page 1. The Test Session judged the pause text followable.
- Not exercised on the tenant: the in-place wait and retry of a throttled page (change 1). Both refusals asked for 52 s, over `max_throttle_wait_ms` (30 s), so the run paused instead. That path is verified by the offline tests only.
