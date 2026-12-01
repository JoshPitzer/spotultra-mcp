Optional. The SpotUltra CLI develops semantic models and reports locally and uses SpotUltra MCP for work in the tenant.

If the user already requested MCP and CLI, retain that choice and continue the approved CLI setup without asking them to choose it again. Otherwise explain: **“The SpotUltra CLI lets your working assistant create and manage local model and report files, using MCP for Microsoft connectivity. Would you like me to add it?”** Keep this setup session open for the answer. If they decline, go to `setup/finish`. If they opt in, keep this setup session open through installation and verification. Create and coordinate a fresh MCP-enabled verification sub-session for checks that need newly loaded tools or permissions, following `setup/rules`. This is a separate new chat/session, not a subagent; collect its result yourself.

1. **Confirm MCP is ready.** In the connected client, call `spotultra_status` and check `operational: true`. Run `{program} status` with the same profile and state options used for MCP setup. Confirm `data.state` and `corpus.state` are `ready`, and record the exact `data.data_root`.

2. **Choose the CLI package.** For a public install, use the exact published `spotultra` version named by the official SpotUltra release instructions. For a supplied local wheel, use the version and SHA-256 from its release metadata. Verify the wheel checksum before installing it. Download only when the supplied release instructions require a download. If an approved package is unavailable, report the blocker and ask whether to defer the CLI. Continue to `setup/finish` if the user chooses to defer it.

3. **Check Python and pipx.** Check their versions before installing anything. The CLI package supports Python 3.10 or later. Use Python 3.11 or later with current pipx. On Windows, resolve an installed Python 3.11-or-later interpreter and check its version and pipx availability. If using the Python launcher, `py -3 --version` and `py -3 -m pipx --version` check its selected interpreter; verify that it meets the requirement. Install missing Python from the [official Windows installers](https://www.python.org/downloads/windows/), with pip and the Python launcher selected. With that interpreter, install missing pipx using `py -3 -m pip install --user pipx`. Run `py -3 -m pipx ensurepath` if the app command directory is missing from PATH, open a fresh PowerShell session, and recheck. On macOS, use the [pipx installation guide](https://pipx.pypa.io/stable/how-to/install-pipx.html) to install pipx if needed.

4. **Install with pipx.** Check `pipx list` first. Reuse the expected version if it is already installed. Ask the user before replacing another installation. For a public release, run `pipx install "spotultra==VERSION"` with the confirmed version. For a supplied local wheel, run `pipx install "<local-wheel-path>"` with the verified file. On Windows, use `py -3 -m pipx` in place of `pipx` when that selected interpreter provides pipx. Use `py -3 -c 'import sys; print(sys.executable)'` to get the selected interpreter's path, and pass it to pipx with `--python`. Verify that `spotultra --help` works. If the shell cannot find it, get the app command directory with `pipx environment --value PIPX_BIN_DIR` and use the full path to `spotultra.exe` on Windows or `spotultra` on macOS.

5. **Use the existing MCP data folder.** If its `catalog` directory is missing, run `{program} setup --data-home "<data.data_root>"` with the recorded path and the same MCP profile and state options. In the CLI settings, set `mcp.data_root` to the exact `data.data_root` recorded above. The default settings file is `~/.spotultra/settings.yaml`. An explicitly configured `SPOTULTRA_CONFIG` file can override it, and `SPOTULTRA_AUTH_HOME` changes the default settings directory. Resolve any conflicting `SPOTULTRA_MCP_DATA_ROOT` override with the user. `SPOTULTRA_DATA_ROOT` is for the CLI's own resource files. Preserve the other settings, and use a YAML writer so Windows paths are encoded correctly.

   ```yaml
   mcp:
     data_root: <data.data_root>
   ```

6. **Configure CLI access for future working chats and verify it during setup.** Resolve the installed CLI's own absolute executable path and the exact `data.data_root`. The CLI writes under several subdirectories of this root, including `catalog` and `_templates`. Use the matching assistant instructions below.

   **When running in Codex: explain why the saved execution permission helps.** Keep the existing approval mode; do not create a custom permission profile. Explain that the temporary Setup Assistant configures and verifies access for the assistants in later working chats. The saved permission belongs to Codex's user configuration and the installed executable; it does not depend on retaining the setup chat. Do not imply the Setup Assistant will remain to perform future tasks. Codex can restrict the file/network access these commands use. Saving approval for the exact installed executable lets Codex reuse it in future chats and reduces repeated execution prompts, subject to host policy. Describe a restriction as observed only when a command established it. Do not make this saved rule mandatory when existing permissions already allow the work.

   Use this wording with the actual executable path and requested work; keep the program path as supporting detail rather than the opening explanation:

   > **Let your assistant use SpotUltra**
   >
   > Your AI assistant uses SpotUltra to build models and reports for you. To do that, it needs to run the SpotUltra CLI, save project files, and connect to your signed-in MCP.
   >
   > **Allow SpotUltra** saves permission for Codex to run the installed SpotUltra CLI and its commands with your normal file and network access. This reduces repeated execution prompts in your working chats and remains saved after this setup chat is deleted.
   >
   > You still decide what work your assistant is authorized to perform.
   >
   > **Skip for now** keeps your current permissions, so some SpotUltra steps may require further approval or remain blocked.
   >
   > Would you like to **Allow SpotUltra** or **Skip for now**?

   Keep the scope accurate: all subcommands and arguments of the exact installed executable run outside the shell sandbox with the normal user's file/network access. The rule is not a data-directory, localhost-only or read-only restriction. The assistant still needs authorization for the requested tenant changes. Do not guarantee that a saved rule overrides managed policy or eliminates every future prompt.

   On Allow, use the host's normal configuration-edit approval mechanism to save a dedicated `.rules` file under the active Codex user config layer's `rules/` directory, normally `~/.codex/rules/spotultra.rules`. Use the exact resolved executable as the only command prefix:

   ```python
   prefix_rule(
       pattern = ["<absolute installed SpotUltra executable>"],
       decision = "allow",
       justification = "User-approved SpotUltra CLI execution outside the shell sandbox; tenant changes still require task authorization.",
   )
   ```

   Substitute the actual path with proper string encoding. Preserve unrelated rules; do not approve Python, a shell, a package manager, an editable checkout, or a wildcard executable path. A single executable prefix covers its subcommands and arguments. Use `codex execpolicy check` to validate that the installed executable matches `allow` and unrelated executables do not. Codex loads rule files at startup; verify in a fresh separate sub-session, restarting the client if it has not loaded the new rule. Follow `setup/rules` to coordinate and retrieve results yourself. [Codex command rules](https://developers.openai.com/codex/rules/)

   Run subsequent CLI commands by their exact approved absolute executable path using the host's supported outside-sandbox command mode. In a host exposing `exec_command`, this is `sandbox_permissions = "require_escalated"` with a justification referencing the already approved rule. This selects the execution mode covered by the saved rule; do not add `prefix_rule` or request temporary directory/network grants for each command. A normal sandboxed invocation can still fail even while the rule is valid. Do not wrap the executable in Python or an unapproved shell command. Do not bypass an explicit policy refusal. A host may not expose which rule or automatic reviewer authorized execution; report the policy-match and actual execution results separately.

   **When running in Claude Code.** Check whether the installed client uses sandbox filesystem isolation. If a grant is needed, ask to allow sandboxed commands to write to the resolved SpotUltra data root, explaining its actual settings scope. Use the client's normal settings-edit approval mechanism to add the data root to `sandbox.filesystem.allowWrite` in the effective settings, preserve other entries, and skip duplicates. When sandboxing is unavailable or disabled, continue with ordinary permissions and report that execution mode.

   On Skip, retain the existing permissions and report the checks that remain blocked.

7. **Initialize and verify the catalog.** Under the approved Codex executable rule, run the exact installed CLI's `catalog init` and `catalog status --json` in the authorized outside-sandbox mode. Check both exit statuses and confirm the catalog is inside the chosen MCP data root. Do not test this executable rule with a generic Python file-write probe; Python was not approved. No separate filesystem or network grant is required for commands actually running outside the sandbox.

   For clients retaining sandbox isolation, request the one resolved `data.data_root` directory, including its contents, rather than patching individual subdirectories. Check grant scope and effective access; turn/session grants do not establish persistence. Verify scoped grants in the session that received them, and genuinely persistent settings in a separately created verification sub-session.

**Codex command-rule connectivity check.** Keep an MCP-enabled connection running. In the verification sub-session, run a user-authorized read-only CLI operation through the exact approved executable in outside-sandbox mode. When authorized, `connections --tenant` exercises the installed CLI-to-MCP route without changing tenant state. Record the exit status and whether a result was received, without exposing tenant metadata unnecessarily. If blocked, report the exact execution mode and restriction. Do not broaden approval to Python, shell wrappers, or all filesystem/network access for the assistant. A failed normal-sandbox attempt is not evidence that the saved outside-sandbox rule failed.

8. **Verify the local CLI connection.** For Codex using the executable rule, use the direct CLI connectivity check above and continue to registration; do not approve a general Python executable to run the helper below. For other execution modes, keep the registered MCP client running and use this synthetic helper when its execution is already permitted. Use the installed CLI's pipx Python interpreter to run the following read-only check. Get the environment root with `pipx environment --value PIPX_HOME`. The interpreter is under `venvs/spotultra/Scripts/python.exe` on Windows or `venvs/spotultra/bin/python` on macOS. The synthetic run ID should return `run_unknown`. This checks the local endpoint without sending a tenant operation.

   ```python
   from spotultra.exchange import client

   reply = client.connect().call("read_status", {
       "subject": {"kind": "template-preview"},
       "run_id": "spotultra-setup-connectivity-check-no-such-run",
       "step": 1,
       "hold_seconds": 1,
   })
   if (reply.get("error") or {}).get("code") != "run_unknown":
       raise SystemExit("The local CLI connection check did not return the expected response.")
   ```

9. **Register the verified CLI.** Run `{program} cli register --cli-executable "<absolute path>"` with the same MCP profile and state options. When pipx exposes a copy outside the CLI environment, register the executable from the selected environment itself. `{program} cli status` shows registration and catalog readiness separately. The fresh MCP connection at the setup handoff picks up the capability notice.

Tell the user which CLI version was installed, which catalog folder it uses, and the result of the checks. If a CLI step fails, report the failure and continue troubleshooting. If the user chooses to defer the CLI, record that outcome and finish the base MCP setup.

**Adding it later, to an installation that already works.** Follow this section with the existing MCP account, data folder, and client registration.

Next: `setup/finish`.

Lead the execution-permission conversation with the purpose and benefit described in step 6. Keep installed versions, path discovery and check results as supporting facts. Ask the single Allow SpotUltra / Skip for now question after explaining its real scope; retain separate task authorization for tenant changes.

For user-facing verification, explain: **“I’m checking that your working assistant can use SpotUltra’s files and connection. Any Microsoft access check here will only read information and won’t create or change your resources.”** Obtain the applicable authorization for the actual read operation. Keep endpoint IDs, synthetic response codes and import paths in diagnostic details; show the meaningful passed/pending results.
