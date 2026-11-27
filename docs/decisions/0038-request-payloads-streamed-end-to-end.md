# Request payloads streamed end to end, with no size of Spotultra's own

Status: implemented at the owner's direction (build 04, requirement 03), offline tests only, against an instrumented local receiver; not yet run against the development tenant.

Date: 2026-11-27.

## Problem

In the Fabric _06 evaluation, `operation_compose` for `fabric/573` (Update Report Definition) was refused with `request_too_large` before anything was sent. The unminified PBIR definition made the gateway call about 276 KB. Fabric accepted the same definition once its whitespace was removed. The call had hit the gateway's 256 KiB input limit. Every hop after it had a ceiling of its own:

| Ceiling | Value | Owner |
| --- | --- | --- |
| `stdio.max_buffer_bytes`, the SDK's line reader | 1 MiB | `runtime.json` |
| `gateway_limits.input_max_bytes` | 256 KiB | `runtime.json`, gateway core |
| `authored_host.request_max_bytes`, the private hop | 1 MiB | `runtime.json`, hosting |
| `limits.requests.max_value_bytes`, `max_values_bytes`, `max_body_bytes` | 1 MiB each | `server-core` execution settings |
| `limits.request_max_bytes`, the executor | 1 MiB | `server-core` execution settings |
| A binary body given in the call: the smaller of the documented size and `max_body_bytes` | 1 MiB | `server-core` requests |

The owner requires outbound payloads to be streamed in bounded pieces, and every Spotultra limit that refuses a valid upload only for its total size to be removed. This holds for content given in the call and for files. Raising the constants does not meet it, and neither does asking the caller to compact, split or move the content.

## Decision

1. **No size of Spotultra's own on a request.**
   - The ceilings in the table are removed.
   - Microsoft's documented sizes still apply before anything is sent: the contract's `max_decoded_bytes` and the wire policy's `binary_max_bytes` ([0023](0023-a-body-input-from-a-local-file.md)).
   - Where Microsoft documents no size, the service decides. Its refusal is returned like any service error, with the HTTP status and Microsoft's code and message.
2. **Content given in the call is spooled at ingress.**
   - The stdio reader (`spotultra-mcp/src/transports/stdio/`) replaces the SDK's whole-line reader and reads each line as it arrives.
   - When a string value grows past `stdio.spool.threshold_bytes` (64 KiB), its JSON escapes are decoded and the text is written to a new file in `spotultra-data/spool/<pid>/` as it arrives, byte for byte (a byte-order mark is kept). Member names are never spooled.
     - The folder is created with mode 0700 and each file with mode 0600.
     - Text is written in pieces of at most `stdio.spool.chunk_bytes`, and stdin stays paused while a piece is written.
   - In the message, the string is replaced by the file's absolute path, but only inside the arguments of a `tools/call` of the gateway tool (`config/transports/stdio/reader.json` `carried`). A spooled string anywhere else is put back as its text before the message is dispatched, so no other tool and no caller ever receives a path.
   - Everything else is unchanged:
     - The rest of the line is parsed by `JSON.parse` and the SDK's message schema, as before.
     - A malformed line is skipped, and a line that is not a JSON-RPC message is reported, as before.
     - Lines are split on line feeds, and a trailing carriage return is removed, as before.
   - When `spotultra-data` is not ready, nothing is spooled.
3. **The reference.**
   - A string stands for a spooled text only if the spool registered it: the application's spool records each file it wrote and its length, and drops the record when the file is removed. Its shape alone is not enough.
   - Composition gives the folder, and a check against the registry (`spooled`), to the authored servers whose `takes.roots` names `spool_root` (`authored_composition.spool_root`). Today that is `api-operations` only.
   - For every other upstream, including Microsoft's MCP servers, the application puts the content back in place of each path before the call.
   - Inside `api-operations`, a tool whose `tools.json` entry does not say `spooled` receives the contents put back. Only `operation_compose` says it.
4. **Composition takes a spooled text as it takes a file** ([0023](0023-a-body-input-from-a-local-file.md)).
   - A spooled text in a body input is claimed: it is moved into `spool/<pid>/held/`.
   - It is read once, as a stream, for the review. The review shows it as `{bytes, sha256}` of the text, as a long text given in the call was shown before.
   - The ticket holds it as a file part (`spooled`), and the executor's file transport streams it.
   - How it is written:
     - Text is escaped for JSON or XML as it is sent.
     - A binary body takes it as base64 and decodes it as it is sent (`from_base64`). This covers `inline_binary`, the multipart `data` field and a raw binary body.
     - Canonical base64 is checked while the text is read. The review adds `decoded_bytes`.
   - `Content-Length` is the sum of the parts, as before. A documented size is checked against the decoded size.
   - A spooled text outside a body input is put back as text.
5. **Declared constraints still hold for a spooled text** (amended 2026-11-27 at the owner's direction).
   - The ingress counts a spooled text's characters as it writes it, and the application owns the spool, so the gateway can ask a spooled text's length.
   - When a call's arguments hold a spooled text, the gateway validates them with the same validator construction as every other call (`argumentValidator`), with `maxLength` and `minLength` checked against the counted length. A text that does not fit is refused with `arguments_invalid` as before.
   - A check that would read a spooled text's content refuses the call with `arguments_invalid` and its own message (`gateway-core/config/routing/spooled.json`), with the `path` and `keyword`, whether or not the schema as a whole would pass. That covers a `pattern`, a `format` (and a format comparison such as `formatMaximum`) wherever it is consulted, including under `not`, `oneOf`, `anyOf`, `if` and `contains`. A pattern is never evaluated against a text on disk.
   - `enum`, `const` and `uniqueItems` are decided by length: a spooled text can equal another string only if both have the same number of code points. Where no candidate has that length the comparison is decided as unequal. Where one does, the call is refused.
   - Composition counts a spooled body text's UTF-16 length while it reads the text for the review. The contract's `min_length` and `max_length` are checked against that length, with the same violation as before.
   - Composition also checks canonical base64 while it reads the text, the check of the `from_base64` writer, so a member with `format: byte` takes a spooled text exactly when the same text given whole would pass.
   - A spooled body text for a member whose contract gives a `pattern` or any other `format` is refused with `compose_refused`, the violation code `spooled_text_not_checked` and its own message (`server-core/config/requests/spooled.json`). So is one compared with a permitted or forbidden value of the same length.
   - In the corpus, every body text with a `pattern` or a format other than `byte` is an identifier, a name, a date-time or a URI. None takes a text near the 64 KiB threshold.
   - The gateway does not check `format: byte` while reading. A spooled text in a tool-schema field with that format is refused there.
   - Texts that are not spooled are checked exactly as before.
6. **Spool lifetime.**
   - A file nothing has claimed is removed:
     - before the response to its request is written;
     - when the client cancels the request (`notifications/cancelled`);
     - when its line is malformed;
     - when a notification that carried it has been dispatched.
   - A held file is removed:
     - when its ticket is sent, whatever the outcome, before the reply is returned;
     - when the ticket is cleared or refused as uncertain;
     - when the ticket expires, by a timer set when it is issued;
     - when composition fails or is cancelled.
   - The whole folder is removed when stdin ends or the transport closes. At start, the folder of a process that has ended is removed.
7. **Cancellation crosses the private hop.**
   - The gateway's upstream client speaks the 2025 protocol to the stateless private host, so the SDK client sends a cancellation as a separate `notifications/cancelled` POST, which a stateless host cannot match to the request it cancels.
   - The upstream client therefore gives each call's own abort signal to the HTTP request that carries that call (`upstream-mcp`, `withCallSignal`). A cancelled call ends its own POST. The host already aborts a request whose connection closes, which reaches the authored server's tool, and the executor ends the outbound request.
   - Nothing is matched by JSON-RPC id, so no caller can end another caller's request.
8. **Unchanged.**
   - One logical request is sent, with no replay.
   - A changed file is still refused with `file_changed`.
   - The digest and the review still bind what is sent.
   - Multipart framing and the order of definition parts are kept.

## Supersedes

- [0023](0023-a-body-input-from-a-local-file.md), "The largest file":
  - `limits.requests.max_body_bytes` and `limits.request_max_bytes` no longer exist.
  - Content given in the call for a binary body is bounded only by the documented size. `request_binary_limit` names that size alone.
- [0036](0036-cli-direct-endpoint.md):
  - Point 4's "The gateway's private hop keeps its own 1 MiB limits" now holds for replies only.
  - The Consequences' "bounded by the gateway's limits (`gateway_limits`, 256 KiB in and out) and by its private hop (1 MiB)" now holds for output only. Requests through the gateway have no size limit.
  - `request_too_large` is no longer a refusal of the private hop.

## What remains

| Limit | Owner |
| --- | --- |
| Microsoft's documented request sizes (`max_decoded_bytes`, `binary_max_bytes`) and the service's own refusals. | Microsoft, through the corpus and `server-core/config/wire-policies.json`. |
| Reply sizes: `gateway_limits.output_max_bytes` (256 KiB) and `authored_host.response_max_bytes` (1 MiB). These bound replies, not uploads. | `runtime.json`. |
| Counts of members rather than bytes: `gateway_limits.json_max_depth`, `limits.requests.max_value_nodes` (32768), `max_value_depth`, `max_slots`, and the contract limits. | Gateway core and `server-core` settings. |
| Memory, though no size is refused: strings at or below the spool threshold, the structure of a message, values copied from a saved response (`from_result`), plan and run answers, content put back for Microsoft's MCP servers or for other tools, the private hop's parse of each (now small) message, and the direct endpoint ([0036](0036-cli-direct-endpoint.md)). | Each owning component. |
| Free disk space in `spotultra-data`. | The user's machine. |
| Hosted Streamable HTTP ingress, still deferred, has no spooling. | Hosted hosting, [open decisions](open-decisions.md). |

## Alternatives considered

- **Spooling at compose.** Removing the ceilings but holding the inline message in memory up to composition would make the ingress's memory grow with the payload. The requirement asks for bounded buffering for content given in the call as well as for files.
- **Raising the constants.** Refused by the owner.
- **An object reference such as `{"spool": id}`.** It changes a value's JSON type, so the SDK's and the gateway's schema checks would refuse it where a string is declared. A path keeps the type, and it is recognised only inside the one spool folder that composition names.

## Consequences

- New:
  - the folder `spool/` (`data.spool_directory`), with `spool` in `ServerDataPaths`, and `spool_root` in `AuthoredServerRoots` and in `api-operations`' `takes`;
  - `stdio.spool` and `authored_composition.spool_root` in `runtime.json`;
  - the `server-core` port `OperationSpool` with `createSpool`, `BodyFile.spooled`, and the written form `from_base64`;
  - the texts `spooled_missing` and `not_base64`, and `withCallSignal` in `upstream-mcp`;
  - `gateway-core`'s `SpooledStrings` input to the gateway and its spool-aware argument check (`routing/spooled.ts`), and the composition stand-ins that carry a spooled text's length to the contract checks;
  - `tools.json` `spooled`.
- Removed: the configuration keys of the table, the hosting refusal `request_too_large` and its status, the request error `request_body_limit`, the executor code `request_too_large`, and the violation bounds `max_value_bytes` and `max_values_bytes`.
- A spooled text written with a lone UTF-16 surrogate escape is written as U+FFFD. JSON escaping would have kept it as an escape.
