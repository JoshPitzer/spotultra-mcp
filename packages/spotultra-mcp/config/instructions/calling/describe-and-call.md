1. Describe the tool you chose:

   ```json
   { "mode": "describe", "server_id": "<server_id>", "tool": "<tool>" }
   ```

   The result holds the full input schema, any output schema and annotations, and `schema_sha256`. Use this live schema; do not guess a tool's argument names or reuse arguments from memory. (Refs in an `operation_plan` answer are not tool arguments: answer them from the user's words as `servers/rest-api/plans` says.) When the task needs several tools of one server, such as `operation_plan` and `operation_run`, describe them together with `"tools": ["<tool>", "<tool>"]` in place of `tool`: the reply lists each with its own `schema_sha256`.

2. Call it with the same `server_id`, `tool` and `context`, the digest, and arguments that match the schema:

   ```json
   { "mode": "call", "server_id": "<server_id>", "tool": "<tool>", "schema_sha256": "<digest>", "arguments": { } }
   ```

   You may reuse a digest for later calls of the same tool on the same server and context in this session. A read-only tool (`readOnlyHint`) needs no digest and can be called without describe; take its arguments from the tool's description or schema. For any other tool, a call with no digest, or with one that no longer matches, sends nothing: the reply is the tool's current description with `call_sent: false`, `reason` (`schema_required` or `schema_changed`) and the new `schema_sha256`. Check the arguments against it and call once with that digest; the gateway never replays a call.

3. Read the result. When the server reports an error, the result is marked as an error and keeps the server's own message. A result over the gateway's size limit is refused with an explicit error, never cut short: narrow the request instead.

Arguments that do not match the schema are refused before anything is sent. See `troubleshooting/calls` for the common refusals.
