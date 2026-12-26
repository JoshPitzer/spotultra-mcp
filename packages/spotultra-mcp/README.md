# SpotUltra MCP

SpotUltra MCP handles Microsoft sign-in and the operations your assistant performs in Fabric and Power BI.

Your AI assistant sets up and operates SpotUltra on your computer. You describe the work, approve the requested actions, choose your account and storage location, and complete Microsoft sign-in in your browser. SpotUltra handles the connection to Microsoft services.

## Get started

Go to [Try SpotUltra](https://www.spotultra.com/try-now/), copy the setup request, and paste it into Codex or Claude Code.

Your assistant checks prerequisites, installs and configures SpotUltra MCP and CLI, guides you through the required choices and Microsoft sign-in, and verifies the connection. Keep the setup chat open while your assistant completes the process.

The setup page is the starting point for native macOS and Windows. Your assistant follows the current installation instructions for your platform and client.

## Requirements

- Codex or Claude Code with support for a local MCP server and running local commands.
- Node.js 26, npm 11, and Git. Your assistant checks these and installs missing prerequisites with your approval.
- A Microsoft work or school account with access to the Fabric or Power BI resources you want to use. Your organization may require an administrator's help with application consent.
- For the SpotUltra CLI, Python and pipx meeting the current release requirements; your assistant checks these during setup.

The setup instructions supply your assistant with the current versions, platform-specific commands, and verification checks.

## What you can do

- Discover the Microsoft Fabric and Power BI tools available for a task and inspect their required inputs.
- Read resource information and query data your signed-in account can access.
- Plan and carry out supported Microsoft API operations, including changes you authorize.
- Use the SpotUltra CLI for local authoring of semantic models and interactive reports, with MCP handling Microsoft connectivity.

Available operations depend on the connected services and your Microsoft permissions. SpotUltra does not grant additional access to your tenant.

## MCP and CLI

**SpotUltra MCP** provides Microsoft sign-in, tool discovery, and the connection to Microsoft services. Its npm package is `spotultra-mcp`.

**SpotUltra CLI** provides local authoring, catalogs, source profiling, semantic models, report templates, and interactive reports. Its PyPI package and command are both `spotultra`. Microsoft operations use a running SpotUltra MCP connection; the CLI has no separate Microsoft sign-in.

Your assistant configures the two components to use the same data folder and verifies their connection.

## Your files and sign-in

Setup creates the `spotultra-data` folder in your home folder: `~/SpotUltra/spotultra-data` on macOS or `%USERPROFILE%\SpotUltra\spotultra-data` on Windows. Tell your assistant if you want it somewhere else. It holds the operations reference corpus, downloaded results, files to send, and any CLI catalog and templates. Your data lives outside the installed package.

Microsoft sign-in takes place in your browser. Tokens use the operating system's protected credential storage. Do not paste passwords, access tokens, or application secrets into the chat.

Requests and referenced input files are sent to Microsoft services when needed. Tool replies can contain tenant data or paths to locally saved files; your assistant client's settings determine how it and its model handle those replies.

## Check an existing installation

Ask your assistant to call `spotultra_status`. It reports whether setup is complete and identifies any pending steps. If it reports that SpotUltra is operational, continue with your task.

For updates, return to [Try SpotUltra](https://www.spotultra.com/try-now/) and ask your assistant to update the existing installation using the current instructions. Your assistant checks the installed state, performs the approved update, and verifies the result.

## Learn more

- [SpotUltra](https://www.spotultra.com/)
- [Try SpotUltra](https://www.spotultra.com/try-now/)
- [Source and developer documentation](https://github.com/JoshPitzer/spotultra-mcp)

## License

Copyright 2026 Joshua Pitzer. Licensed under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). The package includes `LICENSE` and `NOTICE`; third-party dependencies retain their own licenses.
