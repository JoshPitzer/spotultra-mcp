# SpotUltra client guide for Claude Code

Use this guide with the selected platform guide, release manifest and landing workflow. The platform guide resolves paths and installation commands; this guide owns Claude Code MCP registration, permissions and its verification workflow. Reading/reviewing it does not authorize changes. Follow the host's current tool schemas and managed policy rather than assuming Codex mechanisms apply.

## Rename and register

For an installation task, use Claude Code's supported session rename facility when available to name the setup session **SpotUltra Setup Assistant**. Report unsupported renaming honestly and retain that conversational role name.

From installed MCP status in the intended user/state/profile context, use the exact server name, command and args. Check an existing entry before replacement and obtain the applicable approval. The installed Claude Code CLI supports `claude mcp get <name>` and `claude mcp add --scope user <name> -- <command> <args...>`; check the installed version's help, preserve unrelated entries, and choose the agreed user/project scope. Use actual resolved arguments, not literal placeholders or a source checkout. The user-scope choice applies across that user's projects; explain it before changing configuration.

Verify that a Claude Code session loaded and can call the registered `spotultra_status`. A successful command-line registration alone is not that verification. Keep the MCP connection live for CLI operations.

## Execution permissions

Inspect the installed client's actual shell execution and sandbox settings. On native Windows, Claude Code's shell sandbox is not available; report that execution mode instead of adding ineffective sandbox controls. WSL is a different environment and must not be treated as native Windows. See the supported [Claude Code sandbox documentation](https://code.claude.com/docs/en/sandboxing).

When filesystem isolation applies and SpotUltra needs access, begin with the user's work: **“Your working assistant needs to save SpotUltra project files and templates in the folder you chose. Claude Code is restricting writes to that folder. May I allow writes there so SpotUltra can use it?”** Say it is restricted only when observed. Show the resolved folder as supporting detail and explain that the actual setting also permits other sandboxed commands to write there. Offer Allow or Skip, with the practical consequence of skipping and without claiming this is an executable-only rule. Use the host's normal settings-edit approval mechanism to merge that data root into the effective `sandbox.filesystem.allowWrite`, preserving other entries and avoiding duplicates. Do not patch one subdirectory at a time: initialization also writes under `_templates`. Scope user settings appropriately and verify the actual loaded result; do not label a temporary grant as persistent.

For a blocked local MCP connection on macOS, explain that the CLI needs to communicate with the signed-in MCP running on this computer so the working assistant can use Microsoft services. Inspect the supported network settings and explain the actual access change and effect of skipping before requesting approval. Keep localhost addresses and setting names in supporting details. An `sandbox.network.allowLocalBinding` grant allows other localhost connections and port binding as well; explain that scope and obtain the applicable approval before changing it. If only a narrower grant is acceptable and unavailable, report the limitation. Do not add broad command exclusions or disable sandboxing silently.

A shell inside WSL cannot assume its localhost is the Windows host's localhost. Direct host-loopback access and proxy rules differ by platform. Detect and explain the actual arrangement; do not treat a macOS setting as a Linux/WSL solution or bypass a refusal. Native Windows and Linux/WSL require their corresponding supported route.

## Verify using the selected mode

Use the actual installed CLI executable from platform discovery. Verify help/version, catalog initialization and catalog status. Run the landing workflow's authorized read-only CLI-to-MCP check with the registered MCP running. A synthetic installed-Python helper can be used only when that execution is already permitted; do not broaden approval to a generic interpreter for convenience. No tenant-changing operation is needed for installation verification.

Record the execution mode, real outcomes and any managed-policy restriction. A successful unsandboxed command is not evidence that sandbox access works. For a scoped grant verify in the session that received it; test genuinely persistent settings in a separate supported session that loads them.

## Verification sessions and cleanup

Use a separate new session only when needed, supported and authorized under the installed host's actual contract. A subagent or fork inside the old session does not establish a fresh configuration load. Use a supported separate-session facility and collect its results in the SpotUltra Setup Assistant. Do not invent a session API, silently enable a feature, or strip a nesting guard to make an unsupported launch work. If manual action is unavoidable, identify the missing capability and request only that action.

Pass actual paths, chosen execution mode and permitted checks without credentials or prior solutions. The verification session must not reinstall, edit permissions, create grants or change tenant resources. Track only sessions created for this setup. After their results and connection dependencies are complete, follow the landing workflow to permanently delete them through supported controls with any required user authorization/confirmation. If deletion is unsupported or declined, preserve and report them; do not delete transcript files or a user's working history as a substitute.

Use the same plain-language purpose, choice and result explanations on macOS and Windows. Follow the shared final handoff before completing the temporary Setup Assistant's authorized deletion; never delete a user working session. If the host cannot remove the active setup chat, explain the manual cleanup step after the handoff instead of claiming success.
