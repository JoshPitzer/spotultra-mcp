# Set up SpotUltra MCP

**Release draft.** Publish this guide with the public SpotUltra npm package and corpus. Replace `PACKAGE@VERSION` with the exact published package and version before sharing this guide with users.

SpotUltra MCP connects an AI assistant to Microsoft Fabric and Power BI. The assistant can find Microsoft tools, query data it can access, and plan work using your Microsoft permissions. SpotUltra handles sign-in and keeps access tokens out of the assistant’s context.

Give this guide to a client LLM that can run commands on the computer where you will use SpotUltra. Ask it to set up SpotUltra. The LLM can do the installation and configuration while you choose a folder, confirm the client to configure, and complete Microsoft sign-in. There is no source repository to clone or build.

## How SpotUltra handles data

SpotUltra runs on your computer. It stores Microsoft sign-in tokens using the operating system’s protected credential storage. Setup preferences and the selected account are recorded locally.

SpotUltra sends requests and any referenced input files to Microsoft services when a tool needs them. Microsoft applies the signed-in account’s permissions. Some operation results and run records are saved in the `spotultra-data` folder you choose. Downloaded files are written to `spotultra-data/downloads`.

Tool replies go back to your MCP client and can include tenant data or paths to saved files. Your MCP client’s settings determine how it and its model handle those replies.

## Instructions for the client LLM

1. **Check prerequisites.** Confirm that the selected client supports local stdio MCP servers. Run `node --version`, `npm --version`, and `git --version` on the user’s machine. The current build targets Node.js 26 and npm 11. Install missing prerequisites using their official distributions, then rerun the checks. Use a Microsoft work or school account with access to the Fabric or Power BI resources the user wants to work with. See [Node.js downloads](https://nodejs.org/en/download) and [Git downloads](https://git-scm.com/downloads).
2. **Install SpotUltra.** Use the exact npm package and version listed in the released guide. On macOS run `npm install --global PACKAGE@VERSION`. In Windows PowerShell run `npm.cmd install --global PACKAGE@VERSION`. If the package is already installed at that version, use it. Verify it starts with `spotultra-mcp --help`. In Windows PowerShell, use `spotultra-mcp.cmd` for this and subsequent commands if the shell requires the installed command shim. Stop and report an installation error if the command cannot start.
3. **Set up local files.** Run `spotultra-mcp status` first. If the data directory is pending, ask where the user wants to keep their files and use that folder in `spotultra-mcp setup --data-home "FOLDER"`. Setup creates or uses `spotultra-data` there and fetches the operations corpus from its public Git repository. If setup reports a corpus error, resolve it and check `status` again.
4. **Guide Microsoft sign-in.** Run `spotultra-mcp onboarding` and follow the sign-in instructions for the missing steps. Help the user choose their Microsoft tenant and sign-in option. The user completes sign-in and any consent in their browser. Keep passwords and tokens out of the conversation. Follow the onboarding guidance if the user’s organization needs to supply an Entra app or grant consent.
5. **Connect the MCP client.** Run `spotultra-mcp status` and use the `name`, `command`, and `args` printed under `server` to add the entry to the selected client. The absolute installed path in `args` lets the client start SpotUltra from any directory. If the client cannot find `node`, use the full path to the Node.js executable as `command`. Keep this setup session open. If it cannot load the newly registered tools, open a second MCP-enabled session alongside it for verification.
6. **Verify the installation.** Confirm `data.state` and `corpus.state` are both `ready` in the command-line status. In the MCP client, call `spotultra_status` and confirm it reports `operational: true`. If something is pending, follow the reported step and check again. Tell the user where `spotultra-data` is and summarize any remaining blocker. `spotultra_instructions` is the operating guide once the client connects.
7. **Offer the optional CLI.** Ask in the original setup session. If the user wants it, follow `spotultra-mcp onboarding setup/cli` and complete its checks while keeping that session open. If a blocker remains, let the user decide whether to defer the CLI.
8. **Finish setup.** Once MCP is ready and the optional CLI is verified, declined, or deferred by the user, summarize the outcome. Then tell the user to close this setup session and continue in a fresh MCP-enabled session or the already verified second session.
