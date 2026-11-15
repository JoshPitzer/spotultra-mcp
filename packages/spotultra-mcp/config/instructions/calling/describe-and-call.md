1. Describe the tool you chose:

   ```json
   { "mode": "describe", "server_id": "<server_id>", "tool": "<tool>" }
   ```

   The result holds the full input schema, any output schema and annotations, and `schema_sha256`. Use this live schema; do not guess argument names or reuse arguments from memory.

2. Call it with the same `server_id`, `tool` and `context`, the digest, and arguments that match the schema:

   ```json
   { "mode": "call", "server_id": "<server_id>", "tool": "<tool>", "schema_sha256": "<digest>", "arguments": { } }
   ```

   You may reuse a digest for later calls of the same tool on the same server and context in this session. If the gateway says the schema changed, describe again and rebuild the arguments; it does not replay the call.

3. Read the result. When the server reports an error, the result is marked as an error and keeps the server's own message. A result over the gateway's size limit is refused with an explicit error, never cut short: narrow the request instead.

Arguments that do not match the schema are refused before anything is sent. See `troubleshooting/calls` for the common refusals.
