Many tools can change or delete the user's Microsoft resources. Before a call that is not clearly a read:

1. Decide from the live description. Annotations help when present (`readOnlyHint`, `destructiveHint`), but several servers publish none. No annotation does not mean safe: treat any tool that is not clearly a getter by name and description as a write.
2. Tell the user exactly what will happen: the server, the tool, the target by name, and the arguments that matter. For SQL, KQL or DAX, show the statement.
3. Get the user's clear yes for that exact request. A yes for one call does not cover the next one.
4. Call once. Do not retry a write that failed or timed out; first read the current state to see whether it took effect.
5. Afterwards, read the result back where a getter exists and tell the user what changed.

Deleting a workspace, an item or a rule cannot be undone here. Starting an Activator rule or an Operations Agent can send messages or take actions outside Fabric.

A planned REST run (`servers/rest-api/plans`) stops with its own confirmation of exactly what it will write. Show that confirmation as the request in step 2, and confirm it only after the user's yes.

Your MCP client sees one gateway tool, so its own per-tool approval settings cannot tell a read from a write. That judgement is yours.
