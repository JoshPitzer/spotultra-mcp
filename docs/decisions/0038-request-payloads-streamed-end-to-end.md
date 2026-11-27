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
   - When a string value's decoded text grows past `stdio.spool.threshold_bytes` (64 KiB), counted as in point 5, its JSON escapes are decoded and the text is written to a new file in `spotultra-data/spool/<pid>/` as it arrives, byte for byte (a byte-order mark is kept). Member names are never spooled.
     - The folder is created with mode 0700 and each file with mode 0600.
     - Text is written in pieces of at most `stdio.spool.chunk_bytes`, and stdin stays paused while a piece is written.
   - In the message, the string is replaced by the file's absolute path, but only inside the arguments of a `tools/call` of the gateway tool (`config/transports/stdio/reader.json` `carried`). A spooled string anywhere else is put back as its text before the message is dispatched, so no other tool and no caller ever receives a path.
   - Everything else is unchanged:
     - The rest of the line is parsed by `JSON.parse` and the SDK's message schema, as before.
     - A malformed line is skipped, and a line that is not a JSON-RPC message is reported, as before.
     - Lines are split on line feeds, and a trailing carriage return is removed, as before.
   - When `spotultra-data` is not ready, nothing is spooled.
3. **The reference.**
   - A string stands for a spooled text only inside the call whose ingress wrote it. The transport binds each request line's files to a call scope (`spotultra-mcp` `data/spool.ts`), and dispatches the message inside that scope through an `AsyncLocalStorage`. The SDK runs the handler and writes its answer in that same async chain. The spool answers `facts`, `read` and `spool_registry.sha256` only for the scope of the call being served, so a caller's string is never a reference, even one equal to another call's path. Its shape alone is never enough. Compose takes the SHA-256 recorded at ingress from `spool_registry.sha256` and refuses, as `spooled_missing`, a text whose bytes no longer match when it is read or claimed.
   - A scope keeps its paths after its files are removed. A path of an ended call is then refused as `spooled_missing` wherever it is read: at the gateway's check, when the text is put back, at the private hop, and at compose's claim. It is never sent as the string.
   - The private hop carries the scope: the upstream client adds the call's scope id in the `spotultra-call` header (`upstream-mcp` `private_headers`), and the private host runs the authored server's handler inside that scope. A request naming a scope that has ended is refused before dispatch.
   - Composition gives the folder, and `spool_registry` (a check against the registry and the check ceiling of point 5), to the authored servers whose `takes.roots` names `spool_root` (`authored_composition.spool_root`). Today that is `api-operations` only.
   - For every other upstream, including Microsoft's MCP servers, the application puts the content back in place of each path before the call. For an authored server that takes the spool, it does so everywhere except in the member that the tool names as `spooled_member` (point 5).
4. **Composition takes a spooled text as it takes a file** ([0023](0023-a-body-input-from-a-local-file.md)).
   - Opaque credential inputs are read within the larger of the field’s decoded-byte limit and the configured binding-name bound, verified against the ingress digest, and passed to the ordinary credential resolver. A spooled body value whose verified digest matches a configured SQL marker or an operation's selector or refusal literal is restored for the ordinary comparison. Other spooled body text is claimed: it is moved into `spool/<pid>/held/` and recorded in its call's scope. A spooled text elsewhere in compose's input is put back as text.
   - It is read once, as a stream, for the review. The review shows it as `{bytes, sha256}` of the text, as a long text given in the call was shown before.
   - The ticket holds it as a file part (`spooled`), and the executor's file transport streams it.
   - How it is written:
     - Text is escaped for JSON or XML as it is sent.
     - A binary body takes it as base64 and decodes it as it is sent (`from_base64`). This covers `inline_binary`, the multipart `data` field and a raw binary body.
     - For a binary body, canonical base64 is checked while the text is read. The review adds `decoded_bytes`.
   - `Content-Length` is the sum of the parts, as before. A documented size is checked against the decoded size.
   - A spooled text outside a body input is put back as text.
5. **A spooled text gets the verdict the same text gets in memory** (amended 2026-11-27 twice at the owner's direction; the second amendment replaces the refusal of every content check on a spooled text).
   - The rule: with a given schema, the same decoded value gets the same verdict whether the call spelled it with literal characters or with escapes, and whether Spotultra kept it in memory or spooled it.
   - The spool threshold counts the decoded text. `stdio.spool.threshold_bytes` is compared with the UTF-8 bytes of the value after its escapes are decoded:
     - `\u0041` counts 1, `\n` counts 1, a surrogate-pair escape counts 4 and a lone surrogate escape 3;
     - the raw bytes held while this is decided are at most six times the threshold.
     So a value is kept in memory, or spooled, whatever its spelling. In the evaluation, a 10,923-character value sent as Unicode escapes (65,538 bytes on the wire) was spooled and refused, while the same value sent plainly was taken. That was the cause of the six reproduced refusals (`fabric/420`, `fabric/424`, `fabric/426`, `power-bi/195`, `power-bi/249`, `fabric/378`).
   - The ingress records each spooled text's code points, bytes and SHA-256 as it writes it.
   - **A check that needs the content reads it back, within one ceiling.**
     - The ceiling is `stdio.spool.check_max_bytes`, 1 MiB. It is the most Spotultra reads back into memory to run a check, which keeps memory bounded.
     - Every body text in the corpus with a pattern or format is an identifier, a name, a path, a date-time, a URI or a block id, so no realistic value comes near it.
     - The check runs the same validator and the same flags as for a value given whole, so the verdict is the same by construction.
     - The read verifies the recorded length and SHA-256 and is refused otherwise, so the verdict is of the exact bytes the request uses.
   - **Past the ceiling, the check is unavailable.**
     - The call is refused with its own code, `spooled_check_unavailable`, and its own message. Neither says the value is invalid.
     - At the gateway, its details are the argument diagnostics every refused call gets (`argumentDiagnostics`). They give the path, the rule and the constraint the schema declares, and never a value, a spool path or a member name the caller chose. At compose, it is a violation with `bound` `pattern` or `format`.
     - It fails closed wherever the check is consulted, including under `not`, `oneOf`, `anyOf`, `if` and `contains`. Arguments are validated with every error collected (`allErrors`). Even so, `anyOf` stops at the first branch that passes, so a check in a later branch is consulted only when the earlier branches fail: `anyOf: [{type: "string"}, {pattern}]` is accepted past the ceiling, and `anyOf: [{pattern}, {type: "string"}]` is refused as unavailable.
     - A value that another rule already proves invalid is refused as invalid. Examples: a text longer than its field's `maxLength` or `max_length`, or, at the gateway, a pattern whose own subschema's length bound fails.
   - **At the gateway** (`gateway-core/src/routing/spooled.ts`), the call's arguments are validated with the same validator construction as every other call (`argumentValidator`), and a refusal is reported the same way (`argumentsRejected`).
     - `maxLength` and `minLength` are checked against the counted code points.
     - `pattern`, `format` and a format comparison such as `formatMaximum` read the text within the ceiling.
     - `enum`, `const` and `uniqueItems` compare by a key of each value's content:
       - a spooled text is keyed by its byte length and SHA-256;
       - a text in memory is keyed by its own SHA-256 only when its byte length equals a spooled text's in the call, and otherwise by itself;
       - objects are keyed with sorted member names.
     - So `uniqueItems` is one pass over a set of keys, and each check costs time linear in the input. `enum` keys each schema's values once.
     - The same key-set `uniqueItems` (`routing/comparisons.ts`) serves every call, with or without a spooled value, keyed by canonical JSON, and it reports a duplicate as Ajv does. Ajv's own keyword compares untyped and object items in pairs.
     - Several checks on one spooled value read it once (the last read is kept for the next check).
     - The application's spool provides `facts` (code points, bytes and SHA-256), `read` and `digest` (`SpooledStrings`).
   - **At compose** (`server-core/src/requests/validation.ts`), the contract's checks are applied in the same way through the composition stand-ins.
     - The stand-ins carry the UTF-16 length counted while the text was read for the review, the held file's SHA-256, and a reader bounded by the same ceiling, which the application passes in `spool_registry`.
     - `min_length` and `max_length` use the counted length.
     - `permitted_values` and `not_values` compare SHA-256.
     - `pattern` and a checked format read the text; a format the contract layer does not check is not read.
     - The checks of a credential input's URL also read the text: a conditional credential path must be a plain https URL, and a URL that carries a secret is refused. So does the refusal of secrets.
   - **Why reads are synchronous and made on demand.**
     - Ajv and the contract checks are synchronous, and which spooled values a check consults is known only as the schema is evaluated: through `$ref`, `oneOf` and `if`.
     - Reading every spooled value ahead of validation would make memory grow with their number.
     - Rerunning validation until a cache settles would add a mechanism for no gain.
     - Each check therefore reads its value when it is consulted, one at a time and within the ceiling, and keeps only the verdict.
   - **Where a spool path goes.** An authored package declares, per tool, the one argument member that takes spool paths: `spooled_member` in `tools.json`, exported as `spooled`. Today that is `operation_compose`'s `input`.
     - The application puts the text back everywhere else before the call, so the authored server's own input-schema check sees the text. Without this, a long valid `id` would be refused there after the gateway had taken it.
     - Inside `input`, a non-body slot is put back as text, and a body text is claimed as in point 4.
   - **Recurrence check.** `api-operations/test/sweep-spooled-checks.test.mjs` sorts every pattern or format on a request-body text of a live operation, and every one in the tool schemas of every authored server under `packages/servers/`, into three classes:
     - unreachable: its declared length bound keeps a valid value under the threshold;
     - bounded: its length bound is within the ceiling;
     - past the ceiling: it can carry a value larger than the ceiling.

     A kind of the third class must be listed, with a reason, in `test/fixtures/spooled-checks.json`. The test fails on an unlisted kind and on a listed kind that no longer occurs. The list says, for each kind, whether a valid value can pass the ceiling at all: for a UUID or `{1,100}` pattern it cannot. A kind that can is refused past the ceiling as unavailable.
   - Texts that are not spooled are checked exactly as before.
6. **Spool lifetime.**
   - When the handler prepares a successful reply, it releases its ingress files. The claimed files transfer to the ticket after the stdio write callback confirms delivery. An unsuccessful handler, cancellation after preparation, a failed write or transport close releases the corresponding files. Nothing is keyed by JSON-RPC id, so another request reusing an id cannot release a call's files.
   - A file nothing has claimed is removed:
     - when its call's scope is released;
     - when its line is malformed;
     - when a message that is not a request carried it.
   - A held file is also removed when its call's scope is released, unless the call delivered its reply. A compose whose reply is refused on its way out, by the REST operations server's `result_max_bytes`, the private host's `response_max_bytes` or the gateway's `output_max_bytes`, therefore leaves nothing, and its digest is revoked or names files that are gone (send then fails with nothing sent).
   - A held file is removed:
     - when its ticket is sent, whatever the outcome, before the reply is returned;
     - when the ticket is cleared or refused as uncertain;
     - when the ticket expires, by a timer set when it is issued;
     - when composition fails or is cancelled.
   - On close and during the stale-process sweep, cleanup checks private directory ownership and modes and a sibling identity record containing the process directory’s device and inode. The application also records the identity of the held directory and checks it before moving content or disposing of a claimed file. It generates the same kind of UUID filename for ingress and held content. Cleanup removes identified payload files and then empty directories. Unrecognized contents are left in place.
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
| Reply sizes: `gateway_limits.output_max_bytes` (256 KiB), `authored_host.response_max_bytes` (1 MiB) and the REST operations server's `result_max_bytes` (256 KiB). These bound replies, not uploads, but compose's reply is the review of the request, so they bound how many values a request can show: the review grows by about 200 bytes per shown value and not with a value's size. About 1,100 spooled definition parts are the most one compose can review. Such a compose is refused, `json_too_large` (`review_too_large`) or `result_too_large`, and keeps nothing. They remain because the review is what the client reads and binds before a write. | `runtime.json` and `server-core/config/execution/settings.json`. |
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
  - the text `spooled_missing` (code `spooled_missing`), and `withCallSignal` in `upstream-mcp`. A spooled binary body that is not canonical base64 is refused as `request_binary_invalid`, one past its documented size as `request_binary_limit`, and a spooled XML text with a forbidden character as `request_xml_invalid`, as in memory;
  - `gateway-core`'s `SpooledStrings` input to the gateway and its spool-aware argument check (`routing/spooled.ts`), and the composition stand-ins that carry a spooled text's length, SHA-256 and bounded reader to the contract checks;
  - `stdio.spool.check_max_bytes`, the code `spooled_check_unavailable` (gateway and compose), `spool_registry` in `AuthoredServerInput`, and `tools.json` `spooled_member`, exported by the package as `spooled`;
  - the recurrence check `sweep-spooled-checks.test.mjs` and its reviewed list;
  - the call scope (`Spool.scope`, `within`, `settle`, `claim`, `prepared`), the registry’s claim, ownership and release operations, the gateway server's `call` services, the `spotultra-call` header (`hosting/http.json`), `private_headers` in `upstream-mcp` and the private host's `call` input, and the texts `config/data/spool.json`;
  - the SQL token with spooled content: compose counts the placeholder text in each spooled text while it is read (`BodyFile.placeholders`), so a placeholder inside a spooled text is refused as `sql_token_refused`, as in memory. At send, the token is filled into the in-memory parts of a streamed body, and `sql_token_unavailable` names an unfilled place with its own message (`unplaced`);
  - the recurrence checks `spooled-parity.test.mjs` (every key a live contract sets on a text member is classified, and each content check gives the in-memory verdict) and the gateway's keyword sweep (every keyword of the validators is classified, and each content keyword gives the in-memory verdict).
- Removed: the configuration keys of the table, the hosting refusal `request_too_large` and its status, the request error `request_body_limit`, the executor code `request_too_large`, and the violation bounds `max_value_bytes` and `max_values_bytes`.
- A spooled text written with a lone UTF-16 surrogate escape is written as U+FFFD. JSON escaping would have kept it as an escape.
