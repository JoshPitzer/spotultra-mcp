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

After the accepted CLI installation succeeds and its exact pipx environment executable is resolved, state: **“The CLI is already installed. This choice controls future execution outside the sandbox.”** Show the installed version and exact executable, retain the requested components and completed decisions, then offer **Allow** or **Skip** for all subcommands of that executable outside the shell sandbox. Explain that this includes local writes and deployment/replacement/removal commands and gives the process the user's filesystem/network access rather than only data-root and localhost access. Task authorization for tenant changes still applies.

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

Once authorized, use `create_thread`, then `wait_threads` and `read_thread` as needed. Send the actual executable and selected state/data paths, expected checks, execution mode and relevant facts without secrets or answer history. Have the sub-session call registered `spotultra_status` and run the permitted CLI checks. It must not reinstall, alter settings, create new grants or change tenant resources. Keep a live MCP connection while checks depend on it. Retrieve results yourself; do not ask the user to relay prompts/results when the host supports coordination.

The landing workflow owns cleanup. Track exact created IDs, collect results and finish dependencies, then request deletion through the supported tool after any required explicit user authorization/confirmation. In Codex desktop reconcile IDs with `list_threads` and call `delete_thread`; do not substitute archiving. If deletion is declined, unavailable or refused, preserve and identify the chat and limitation. Never delete pre-existing chats, user working sessions or the Setup Assistant. Do not claim a deletion without a successful receipt.
