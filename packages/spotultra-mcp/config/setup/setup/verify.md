Run verification last: after the data folder, sign-in, adding the MCP to the client and, when chosen, the CLI's registration. This is the only verification session. A running chat does not load a server added during it, so the setup chat cannot check the tools itself; a fresh session that loads the saved client configuration does.

1. **Do not ask.** The installation request covers the temporary verification chat and the read-only Microsoft access check it runs: checking the installation is part of installing it. As you start it, say one sentence: **“I’m opening a temporary chat to check that SpotUltra works there, and I’ll archive it when it’s done.”** Only if the host refuses to create it, ask in one short question, **“May I open a temporary chat to check that SpotUltra works?”**, then try again.
2. **Start one fresh verification session** following `setup/rules`, and give it this task with every `<...>` replaced by the values recorded during setup. Write each command in the form for the shell that session uses: in PowerShell, put `& ` before a quoted program path. Leave out checks 2 to 4 when the CLI was not installed.

   ```text
   This is a temporary SpotUltra verification chat. Do not install anything, change settings or permissions, or change anything in Microsoft. Run these read-only checks and report each as PASS or FAIL with a one-line reason:
   1. Call the spotultra_status tool. PASS if it reports operational, with data and corpus ready.
   2. Run: {program} cli status <recorded state/profile options>
      PASS if it reports the CLI registered at <CLI executable>, version <CLI version>, and the catalog ready.
   3. Run: "<CLI executable>" doctor --json
      PASS if it exits 0 and reports ready. It checks the CLI's recorded data folder, the catalog, the saved tenant and a local round trip to the running MCP, and sends nothing to Microsoft. On FAIL, report each failed check's problem.
   4. Run: "<CLI executable>" connections --tenant --json
      PASS if it exits 0 and returns a connection list (an empty list counts). Do not print the list. If the CLI reached SpotUltra but Microsoft refused the request, report MICROSOFT ACCESS NOT AVAILABLE with the Microsoft error instead of FAIL.
   End with one line: VERIFICATION PASS or VERIFICATION FAIL.
   ```

   Under the approved Codex executable rule, the verification session runs the CLI in its authorized outside-sandbox mode.
3. **Judge the result.**
   - `spotultra_status` not operational: the MCP part of setup is not complete; its `to_do` says what is missing.
   - `doctor` failed: the CLI setup is not complete. A failed `mcp` check with `reachable: false` means the CLI cannot reach the MCP in that session; a failed `data_folder`, `catalog` or `tenant` check names what to fix in its `problem`. Fix it in the setup chat and verify again.
   - `connections --tenant` is the required Microsoft access check for a completed CLI setup; `doctor` does not replace it. When the CLI reached SpotUltra but Microsoft refused the request, for example because the account has no Power BI or Fabric access or tenant policy blocks it, the installation works: report "CLI connected; Microsoft access not available for this account" with the Microsoft error, separately from installation readiness. When the host or the person refused the verification chat, report CLI Microsoft access as Not verified, not Ready.
   - A command that exits successfully with failed checks in its JSON is still a failed check.
4. **Keep the evidence.** Judge each check separately: tools loaded, MCP operational, CLI registration, local CLI readiness, and Microsoft access. Report them as `setup/finish` item 1 describes; name a check only if it failed or the user asks. Then archive the verification session, without asking, as `setup/rules` and `setup/finish` describe.

Next: `setup/finish`.
