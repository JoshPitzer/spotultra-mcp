Many tools can change or delete the user's Microsoft resources. Before a call that is not clearly a read:

1. Decide from the live description. Annotations help when present (`readOnlyHint`, `destructiveHint`), but several servers publish none. No annotation does not mean safe: treat any tool that is not clearly a getter by name and description as a write.
2. Tell the user exactly what will happen: the server, the tool, the target by name, and the arguments that matter. For SQL, KQL or DAX, show the statement.
3. Get the user's clear yes for that exact request. A yes for one call does not cover the next one. When the user's request or work order already authorizes the writes a task needs, that is the yes for those writes, including corrected requests after a failure. Ask again only for a write outside what was authorized.
4. Send each request once. If it timed out or its outcome is unclear, read the current state before sending it again. If Microsoft rejected it or the job failed, fix the cause and send the corrected request; that is a new request, not a retry. A reply with `successful_write_response: true` means Microsoft applied the write, even when the reply also carries an error: read the state, and do not send it again.
   When an API write has an unknown outcome, check any Microsoft tracking information for the original attempt. A missing history entry or a failed job that already started does not establish that the request was rejected before starting. If a later compose returns `earlier_write_verified`, use that original outcome and its tracking details. If SpotUltra returns `retry_question`, present the duplicate-action risk to the user. Only their explicit agreement to one more attempt permits supplying `retry_confirmation` to `operation_compose` for that exact request and sending the resulting digest once. A previous approval of the original write does not authorize that repeat. For a stopped batch, resolve the affected operation individually.
5. Afterwards, read the result back where a getter exists and tell the user what changed.

Deleting a workspace, an item or a rule cannot be undone here. Starting an Activator rule or an Operations Agent can send messages or take actions outside Fabric.

A planned REST run (`servers/rest-api/plans`) stops with its own confirmation of exactly what it will write. Show that confirmation as the request in step 2, and confirm it only after the user has seen it and agreed; a request or work order does not stand in for that yes.

Your MCP client sees one gateway tool, so its own per-tool approval settings cannot tell a read from a write. That judgement is yours.
