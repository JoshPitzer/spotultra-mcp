# The CLI calls the CLI server on its own endpoint

Status: implemented at the owner's direction, offline tests only; not yet run with the CLI or against the development tenant.

Date: 2026-11-23.

## Problem

Under [0026](0026-cli-server.md) the client agent relays every tenant step of the Spotultra CLI. It calls each `spotultra/cli` tool through `spotultra_gateway`, polls the step's status tool, then runs the CLI again with the run id. In the CRM v2 run, `connection discover` took 12 rounds and 21 steps, and relaying took about 10 of the builder's 22 minutes. Each relayed turn makes the agent read its whole context again, so the relay costs both time and tokens.

The owner removed two rules: "the CLI never reaches the network" from the CLI's rules, and "the CLI and the MCP never call each other" from 0026. The CLI still never signs in and holds no tenant credential. The contract for the CLI calling the MCP was agreed between the CLI and MCP sides on 2026-11-23.

## Decision

1. **A direct endpoint.**
   - An authored server whose key is in `runtime.json`'s `direct_host.servers` (the CLI server) is also served on a loopback Streamable HTTP endpoint of its own, for a local program to call directly instead of through the gateway.
   - It opens when the application starts, if that server is enabled and `spotultra-data` is ready.
   - It is built by the same hosting code as the gateway's private hop, with its own random key and its own limits.
   - Before it serves a request it runs a readiness check: the data folder must be ready, then the server's shared initializer runs. The gateway and the direct endpoint therefore share one started runtime, with one outcome lock and one record of running work.
   - The runtime still starts on first use. The gateway's private endpoint and its in-memory credential are unchanged and stay internal to the gateway.
2. **The endpoint file.**
   - Each MCP process writes `spotultra-data/endpoints/<server key>/<pid>.json` holding `endpoint`, `key`, `pid` and `started_utc`.
   - The folder is created with mode 0700 and the file with mode 0600. The file is written whole: to a temporary file, then renamed.
   - A process removes its file when it closes. A file whose process has ended is removed when another process opens its own.
   - A program starts a new run on the newest live file. It stays with the same process for that run while the process lives, because running work and the outcome lock are held per process.
3. **Refusals.**
   - Before a tool runs, a refusal is a non-2xx reply with `{error: {code, message}}`: `denied` (403: key, Host, path or Origin), `method_not_allowed` (405), `request_too_large` (413, nothing recorded or sent), `result_too_large` (500), `request_cancelled` (408) or `request_refused` (400).
   - When the server cannot start, the reply is 503 with the failure's own code and message, for example `data_folder_required`, `corpus_root_missing`, `corpus_root_unconfigured` or `authored_server_unavailable`.
   - The codes and messages belong to the hosting configuration, and the gateway's private hop uses the same refusal shape.
4. **Limits.**
   - `direct_host.request_max_bytes` and `response_max_bytes` are 64 MiB each, the executor's limit on one tenant response. Parts, queries and rows have no count limit.
   - The MCP SDK handler's own bound on a request body, which is 4 MiB unless set, is set to the host's `request_max_bytes`.
   - A deploy's parts are decoded and written to a temporary folder of their own under `downloads/cli/_raw/`, then sent through the executor's file-backed body. The executor's 1 MiB limits on one value, on all values and on a body held in memory therefore do not apply to them, and no limit changes for another server. The folder is removed when the work ends.
5. **Requests travel in the call.**
   - The members of the CLI's former request file are now tool arguments with the same names and shapes:
     - `deploy_item`: `parts` (`path`, base64 `payload`, `payloadType` `InlineBase64`) and `display_name`;
     - `bind_connections`: `bindings`;
     - `refresh_model`: `full_tables`;
     - `run_queries`: `queries` and `clear`.
   - The CLI server no longer reads the catalog, and composition no longer gives it `catalog_root`.
   - A step records its arguments without `parts` (`unrecorded_arguments` in the server's operations configuration), and no reply repeats them. A deploy is never sent again, so its payload is never needed after the call.
   - `deploy_item`'s own check runs before the run starts: `display_name` when `item` is absent, every part's path a relative path of plain segments, and every payload valid base64. A refusal clears nothing and records nothing.
6. **Answers travel in the reply.**
   - Every reply carries `answers`: each answer's record (`run_id`, then `answer`, or `error` with `error_code` when known, and `seconds` when timed), keyed by the answer's path in the step's folder. A `running` reply carries `{}`.
   - `files` is gone. The answer files under `downloads/cli` are still written, and a step's entry in `outcome.json` lists their paths in `answers`, so the status tool returns them after a restart too.
7. **Holding a status call.**
   - Every status tool takes `hold_seconds`, from 1 to 60. Both bounds are owned by the server's outcome configuration (`hold_seconds`), and the server adds them to each status tool's input schema. A held call replies as soon as the step leaves `running`, or when the hold ends; a `running` reply to a held call means call again at once.
   - The hold only delays the reply. It never stops or limits the work ([0027](0027-time-limits-removed.md)).
   - A step whose work this process does not hold is handled as before.
8. **`start_token` stays.** It covers a lost first reply, which a direct call still has: the CLI is killed during the call, or the connection drops after the step was recorded. The CLI makes the token and keeps it in its run record before sending.
9. **The gateway still offers the CLI server.** Its tool descriptions and instructions describe the direct use and the hold.

## Alternatives considered

- **Reusing the gateway's private host with a second key.** It starts only when the gateway first selects the server, its credential is in memory and internal to the gateway hop, and its limits (1 MiB) are sized for that hop.
- **Calling through the gateway.** The gateway's input and output limits (256 KiB) are sized for a language model's context, and how a hosted gateway serves a remote CLI is part of the open hosted-authentication decision.
- **A shorter `wait_seconds` on the direct route instead of a hold.** It still adds a wait to every long step, and it would need the server to know which route a call came on.
- **Dropping `start_token`.** A re-sent first call would start a new run, which clears the run folder and could send a change twice.

## Consequences

- Any process that runs as the user can read the key and call the CLI tools with the user's sign-in; the endpoint listens only on loopback and refuses a browser's Origin ([limitations](../limitations.md)).
- A reply over the limit cannot be read by the caller, though its files stay under `downloads/cli`. Only reads give large answers, so a caller puts a read that may be large in a step of its own.
- Through `spotultra_gateway` the same tools stay bounded by the gateway's limits (`gateway_limits`, 256 KiB in and out) and by its private hop (1 MiB). A deploy whose arguments are larger, or a reply whose answers are larger, such as a large `read_model` or query answer, fails on that route. The direct endpoint is the route for such content.
- On a hosted instance, authored-server endpoints stay internal. How a remote CLI reaches these tools is decided with hosted authentication ([open decisions](open-decisions.md)).
- Amends 0026's points 3, 5, 6 and 8 and its data layout: the CLI server takes no catalog, its requests are tool arguments, its replies carry the answers, and its status tools take a hold.
