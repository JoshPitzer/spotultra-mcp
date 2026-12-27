# Set up SpotUltra MCP

SpotUltra MCP connects an AI assistant to Microsoft Fabric and Power BI. The assistant can find Microsoft tools, query data it can access, and plan work using your Microsoft permissions. SpotUltra handles sign-in and keeps access tokens out of the assistant’s context.

## Install or update

Installation and updates are performed by the user's AI assistant from the guides served at https://www.spotultra.com/install.md, starting from [Try SpotUltra](https://www.spotultra.com/try-now/). Those guides are maintained in the `spotultra-website` repository. They resolve the current npm and PyPI versions for each run, verify package integrity, and cover platform-specific commands, existing installations and client registration. Do not install from this repository or copy an install command sequence here.

See the [privacy policy](../PRIVACY.md) for what SpotUltra stores locally and sends to Microsoft services and MCP clients.

## What setup configures

The installed `spotultra-mcp` command reports and completes each setup stage:

| Stage | Command | Ready when |
| --- | --- | --- |
| Authentication dependencies | `node "<npm global root>/spotultra-mcp/verify-auth.mjs"` | Exits with status 0 |
| Data folder and operations corpus | `spotultra-mcp setup` | `status` reports `data.state` and `corpus.state` as `ready` |
| Microsoft sign-in and consent | `spotultra-mcp onboarding`, then `spotultra-mcp onboarding --section <name>` for each section it lists | No sign-in steps remain pending |
| MCP client registration | `spotultra-mcp status` | The client is registered with the `server` `name`, `command` and `args` reported by `status` |
| Optional CLI | `spotultra-mcp onboarding --section setup/cli` | The CLI checks pass, or the user defers the CLI |

Setup creates the data folder in the home folder, `~/SpotUltra/spotultra-data` on macOS or `%USERPROFILE%\SpotUltra\spotultra-data` on Windows, unless `--data-home <path>` or `SPOTULTRA_DATA_HOME` names another place. Running it again keeps the folder already in use. [Credentials and runtime state](architecture/data-and-configuration.md#credentials-and-runtime-state) describes how the location is chosen.

In the MCP client, `spotultra_status` reports `operational: true` once setup is complete, and `spotultra_search` finds the servers, their instructions and the REST operations.

## Corpus setup diagnostics and recovery

Setup reports `setup_complete` and `setup_state` separately from data-directory readiness. A corpus filesystem failure includes `filesystem_code`, `stage`, `operation`, `staging_path` and `target_path` when available, plus any secondary `cleanup_error`. These diagnostics omit exception messages and credentials. Windows promotion retries only EPERM, EACCES and EBUSY with bounded delays; it checks for an existing destination before each attempt and never deletes a destination to recover. The download, content validation and install record always precede promotion. An update sets the installed corpus aside and puts it back if the new one cannot be promoted.

Resolve the reported local access/locking problem, then run the same setup command again. Do not assume OneDrive is the cause, modify the installed bundle for diagnostics, copy other corpus files over an existing corpus, or change Microsoft credentials for a local filesystem failure. If cleanup fails, report the exact generated staging path for deliberate inspection rather than deleting arbitrary directories.
