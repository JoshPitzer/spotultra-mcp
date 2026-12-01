# SpotUltra client guide for Codex

Use this guide with the selected platform guide and release in the landing workflow. The platform guide resolves executable/data/state paths; this guide owns Codex integration, execution permissions and verification-session controls. For a review-only task, review without changing settings, renaming chats or creating sessions. Host instructions and managed policy take precedence.

## Correct execution context for setup

Before prerequisite discovery or installation/setup actions, obtain the real user environment described by the platform guide. Codex shell isolation can redirect Windows `LOCALAPPDATA`; follow the Windows guide's checks rather than installing into that redirected location. Where required, use the host-supported outside-sandbox mode for the authorized installation or configuration action. For `exec_command` this is `sandbox_permissions = "require_escalated"` with a justification describing that action. This is not Windows Administrator elevation.

An installation approval does not create persistent approval for Python, npm, pipx or a shell. Do not add such broad rules, create a custom permission profile, select Full access, or rewrite environment variables to evade the effective host policy. Report a refusal specifically and finish independent work already authorized.

## Diagnose bootstrap failures

Use the actual failure to select the next step:

| Observation | Next step |
| --- | --- |
| A web-reading tool cannot retrieve a guide | Try an authorized local download of the same exact URL and verify the selected release; do not infer that the file is missing. |
| DNS/network failure in the shell sandbox | Use the host-supported outside-sandbox mode for the authorized download when permitted; do not disable isolation globally. |
| Explicit host or approval-review refusal | Stop that action, report the stated refusal, and continue independent authorized work. Do not route around it. |
| Local access-denied or temporary-directory warning | Check normal-user state, effective paths and the command exit/result. Successful help does not validate installation or authentication. |
| Microsoft authorization error | Inspect the reported service/account/tenant error only after local startup and connectivity are established. Do not change identities to fix shell parsing or filesystem errors. |

## Rename and register

For an installation task, the landing workflow names the chat **SpotUltra Setup Assistant**. In Codex desktop use `set_thread_title` when available. If unsupported, report that and retain the required conversational role name.

Use installed MCP status in the intended normal user/state/profile context. Register the returned `server.name`, `server.command` and `server.args` using the host's supported MCP facility; preserve unrelated registrations. Resolve absolute executables when necessary, and ensure the entry launches the installed package with the intended state/profile context. Do not substitute `npx` or a source checkout. Verify the chosen account/tenant and server readiness through registered tools, not merely a config entry.

## Persistent approval for the installed CLI

After the accepted CLI installation succeeds and its exact pipx environment executable is resolved, explain the purpose of this choice before its technical scope. The temporary Setup Assistant configures and verifies access; assistants in the user's later working chats use the CLI for local development and project files, using the signed-in MCP when Microsoft connectivity is needed. The saved rule belongs to the user's Codex configuration and exact CLI executable, not to the temporary setup chat. Describe future use as the working assistant's capability, never as work the Setup Assistant will continue doing after its deletion. Codex may restrict the file/network access used by these commands; a saved executable rule lets Codex reuse approval across sessions and reduces repeated execution prompts, subject to the effective host policy. If an actual restriction has not been observed, say that Codex *can* restrict access, not that it has blocked the command. Do not present this saved rule as mandatory when the user's current execution permissions already allow the intended work.

Keep the already-installed CLI distinct from this execution choice. Use the following conversational wording, adapting only the requested work and observed machine state. Resolve the real executable path in the supporting program detail; do not lead with a path, version, import-check report, implementation jargon or a list of destructive commands:

> **Let your assistant use SpotUltra**
>
> Your AI assistant uses the SpotUltra CLI for local development work. It needs to run the CLI and save project files. When that work needs Microsoft connectivity, it uses your signed-in SpotUltra MCP.
>
> **Allow SpotUltra** saves permission for Codex to run the installed SpotUltra CLI and its commands with your normal file and network access. This reduces repeated execution prompts in your working chats and remains saved after this setup chat is deleted.
>
> You still decide what work your assistant is authorized to perform.
>
> **Skip for now** keeps your current permissions, so some SpotUltra steps may require further approval or remain blocked.
>
> Would you like to **Allow SpotUltra** or **Skip for now**?

The underlying rule covers every subcommand and argument of the exact installed executable. Do not describe it as restricted to the selected data directory, localhost, read-only operations, or particular MCP use cases. Do not imply that Allow separately authorizes deployments, replacement or removal tasks, or guarantees no future host prompts. Retain earlier task authorization for its actual scope. Use one visible question, wait for the answer, and preserve the existing host-policy limitations below.

On Allow, resolve the active Codex user configuration directory (`CODEX_HOME` or the current user's `.codex`). Preserve unrelated policy and save a dedicated executable-only rule at `rules/spotultra.rules`:

```python
prefix_rule(
    pattern = ["<absolute installed SpotUltra executable>"],
    decision = "allow",
    justification = "User-approved SpotUltra CLI execution outside the shell sandbox; tenant changes still require task authorization.",
)
```

Substitute the real path with correct string encoding, including Windows backslashes/spaces. Write UTF-8 without a BOM. Do not authorize Python, shells, package managers or arbitrary executable paths. Validate against the actual rule file and executable:

```text
codex execpolicy check --rules "<absolute rule file>" -- "<absolute CLI executable>" catalog status --json
```

Check unrelated executables do not match this rule. An applicable Allow permits outside-sandbox execution only when the effective host policy permits it; a more restrictive matching Prompt or Forbidden wins. Codex loads rules at startup: a fresh chat alone is not proof the running client reloaded them. If a restart is genuinely required, preserve setup state, explain the requirement and verify after the user returns. Do not promise automatic approval or bypass a refusal. See [Codex rules](https://learn.chatgpt.com/docs/agent-configuration/rules).

Run the exact approved executable using the host-supported outside-sandbox command mode. For `exec_command`, use `sandbox_permissions = "require_escalated"` and cite the existing saved approval. Do not supply a new `prefix_rule` or request temporary folder/network grants per invocation. Avoid generic Python/shell wrappers. A normal sandboxed invocation may remain blocked; do not confuse it with the mode this rule authorizes.

Verify installed CLI catalog initialization/status, registration and a user-authorized read-only CLI-to-MCP operation. Do not approve Python merely to run a helper. Record policy matching and execution outcomes separately if the host does not expose the authorizing rule/reviewer. Successful exit with blocked checks in a JSON report is not a pass.

## Separate verification sub-sessions

When needed, supported and authorized, create a separate new chat/session, not a subagent, worker, fork or resumed session. In Codex desktop, the exposed `create_thread` facility requires the user's explicit request; the guide alone does not authorize creating a chat. Ask one visible chat question explaining purpose and cleanup, retain any authorization already given, and respect the actual host/tool contract. If declined or unavailable, record deferred/blocked verification and continue independent authorized work.

Explain the purpose of a required temporary chat before asking: **“I need to check that a fresh working chat can load your SpotUltra connection and saved settings. I’ll use a temporary verification chat, collect its result and remove it after its checks are finished.”** Retain the host's explicit creation/deletion authorization requirements. Keep configuration reload, policy matching and actual working access as separate observations.

Once authorized, use `create_thread`, then `wait_threads` and `read_thread` as needed. Send the actual executable and selected state/data paths, expected checks, execution mode and relevant facts without secrets or answer history. Have the sub-session call registered `spotultra_status` and run the permitted CLI checks. It must not reinstall, alter settings, create new grants or change tenant resources. Keep a live MCP connection while checks depend on it. Retrieve results yourself; do not ask the user to relay prompts/results when the host supports coordination.

The landing workflow owns cleanup. Track exact created IDs, collect results and finish dependencies, then request deletion through the supported tool after any required explicit user authorization/confirmation. In Codex desktop reconcile IDs with `list_threads` and call `delete_thread`; do not substitute archiving. If deletion is declined, unavailable or refused, preserve and identify the chat and limitation. Never delete pre-existing chats or user working sessions. Preserve the Setup Assistant until the final summary and handoff, then follow the landing workflow for its authorized deletion or the supported manual cleanup instruction. Do not claim a deletion without a successful receipt.
