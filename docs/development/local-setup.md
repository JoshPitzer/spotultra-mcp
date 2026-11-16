# Local setup and authentication

## Terms

- **State home**: the folder where the application keeps its own small files: the profile, sign-in metadata and `data-location.json`. On macOS it is `~/Library/Application Support/Spotultra`; `--home` or `SPOTULTRA_HOME` selects another folder.
- **spotultra-data**: the folder you choose during setup. It holds files that API operations download (`spotultra-data/downloads`), files you put there to be sent in a request (`spotultra-data/files`, the only folder a file reference is read from; nothing removes its files) and your own small files (`spotultra-data/user`).
- **Plane**: one of the three Microsoft API families the corpus describes: Fabric, Power BI or OneLake. Downloads are sorted by plane, for example `downloads/power-bi/289/`.
- **Corpus**: the reference data describing the Fabric, Power BI and OneLake operations, which the API operations server needs. It is not shipped with this repository. Setup installs it into `spotultra-data/_operations` from its git repository: by default `https://github.com/JoshPitzer/spotultra-mcp-corpus.git` (`corpus.repository` in runtime.json), or the repository given by `--corpus-repository`, `SPOTULTRA_CORPUS_REPOSITORY` or `corpus_repository` in the profile; `--corpus-root`, `SPOTULTRA_CORPUS_ROOT` or `corpus_root` in the profile point at another folder that contains `index.json` instead.
- **Profile**: an optional JSON settings file, `profile.json` in the state home by default (`--config` or `SPOTULTRA_CONFIG` selects another). You do not need one to start.

## First run

A client agent setting the product up for a user starts with `npx spotultra-mcp onboarding` and follows the setup guidance it prints; once the server is registered, it uses `spotultra_status` and `spotultra_instructions` instead. See [client agent guidance](client-agent-onboarding.md). `npx spotultra-mcp status` reports what is still pending under `onboarding`. The steps below are the reference for the individual commands.

These steps need a copy of this repository. A new user without one cannot install the product yet. The intended user path is one published npm package that needs only Node.js, recorded in [installation from one published package](../decisions/0007-published-package-installation.md); until it is published, building from a checkout as described here is the only working path, and it will remain the contributor path afterwards.

These steps are carried out by the client agent on the user's behalf; the product is used by a client LLM over MCP and is not a command-line tool for a person. "You" below is whoever runs the step. The user's part is to say where `spotultra-data` should live and to sign in; while the corpus repository is private, git on the machine must also be signed in to an account that can read it. The text the server sends over MCP tells the agent the same thing: setup is the agent's task, and the command is handed to the user only when the agent cannot run commands.

Run every command from the root folder of this repository. `npx spotultra-mcp` runs the copy that the build puts in `node_modules/.bin`; it does not download or install any package. npm itself may still contact its registry on first use to check for a newer npm and print an `npm notice` line about it; that installs nothing. Set `npm_config_update_notifier=false` to silence it. If npx asks to install a package, answer no: the build has not run yet.

1. **Prerequisites.** Install Node.js 26 and npm 11 (`node --version`, `npm --version`).
2. **Build.**

   ```sh
   npm ci
   npm run build
   ```

3. **Set up the data directory.** Choose the folder in which `spotultra-data` is created, for example your Documents folder:

   ```sh
   npx spotultra-mcp setup --data-home ~/Documents
   ```

   This creates `~/Documents/spotultra-data` with `downloads/`, `files/` and `user/servers/api-operations/` inside it, and installs the operations corpus into `~/Documents/spotultra-data/_operations` from the corpus git repository; git must be installed. When `spotultra-data` already exists, setup adds only what is missing, including `_operations`; an installed corpus is left as it is unless `--update-corpus` is given. Instead of the flag you can set `SPOTULTRA_DATA_HOME=<path>` and run `npx spotultra-mcp setup`; the flag wins when both are given. The output shows `data_root`, `downloads`, `source` (where the location came from: `--data-home` or `SPOTULTRA_DATA_HOME`) and `recorded_in` (the record file in the state home), and `corpus`: its `state` (`installed`, `left_alone`, `updated` or `current`, with `repository` and `commit`) or `failed` with `error.code` and an `error.message` that says why and what to do. A corpus failure does not undo the folder: `spotultra-data` stays set up, setup exits with code 1, and everything except the REST operations server works. The usual causes are `corpus_retrieve_failed` with `reason` `access` (the repository is private or missing for this machine and git has no credentials that can read it; setup never asks for them), `network` or `timeout`; `corpus_empty` (the repository has no commits yet); and `corpus_git_unavailable` (no git). Fix the cause and run the same command again.
4. **Confirm it worked.**

   ```sh
   npx spotultra-mcp status
   ```

   `data.state` is `ready` and `data.data_root` is `spotultra-data` inside the folder from step 3 (for example `~/Documents/spotultra-data`). `data.source` says where the location came from: `--data-home`, `SPOTULTRA_DATA_HOME`, or `recorded` (the choice saved by setup, in the file named by `data.recorded_in`). `status` needs no sign-in. Other states are `not_set_up`, `missing` (the recorded folder no longer exists), `not_created` (the folder named by `--data-home` or `SPOTULTRA_DATA_HOME` does not exist; setup with the same value creates it) and `record_invalid` (the record file cannot be read); each comes with a `next_step`. `corpus.state` is `ready` once the corpus is installed, with its `repository`, `ref` and `commit`; `missing` comes with a `next_step` naming the setup command to run. Later, `corpus.next_step` also says when to check for a corpus update with `npx spotultra-mcp corpus check` and, once the user agrees, apply it with `npx spotultra-mcp corpus update`; see [keeping the corpus current](api-operations.md#keeping-the-corpus-current).
5. **Register the server with your MCP client.** The client starts the program itself and talks to it over stdin and stdout. Most clients accept an entry like this; use absolute paths:

   ```json
   {
     "mcpServers": {
       "spotultra": {
         "command": "node",
         "args": ["/absolute/path/to/spotultra-mcp/packages/spotultra-mcp/dist/cli.mjs"]
       }
     }
   }
   ```

   This is the same program that `npx spotultra-mcp` runs. It uses the corpus that setup installed in `spotultra-data/_operations`; add `"--corpus-root", "/absolute/path/to/corpus-root"` to `args` only to use another folder that contains `index.json`. If the client cannot find `node`, put the full path printed by `command -v node` in `command`. Nothing changes your client configuration for you. Restart the client after setup so the server reads the new location and the installed corpus.
6. **What works before sign-in.** Help, `setup`, `status`, starting the server, and offline search of the server catalog (`spotultra_gateway` with `mode: search` and no `server_id`). With the corpus installed (or a corpus root configured), the API operations server's offline tools also work: `operation_search`, `operation_hierarchy`, `operation_describe` and `operation_form`.
7. **What needs more.** Selecting `spotultra/api-operations` at all needs a corpus: the one setup installed, or an explicit `--corpus-root`, `SPOTULTRA_CORPUS_ROOT` or `corpus_root` in the profile. Without one you get `corpus_root_unconfigured`; an explicit root that does not exist gives `corpus_root_missing`. Microsoft servers and executing an API operation need sign-in (below). Operations that return a file need step 3.

Running `npx spotultra-mcp` with no command in a terminal prints one line on stderr saying it is waiting for an MCP client on stdin, then waits. Press Ctrl+C to stop it. Stdout carries only MCP messages. `npx spotultra-mcp help` (or `--help`, `-h`) lists every command and option.

## Data directory

Setup creates `spotultra-data` inside `<path>`, or uses `<path>` itself when it is already named `spotultra-data`. It creates only the folders that are missing and leaves existing folders and files as they are, including their permissions. Folders it creates are private to your user account (mode 0700). A leading `~` in the path means your home folder, even when you quoted it. A relative path is taken from the current folder. A path through a symbolic link works: setup resolves it and records the real folder (on macOS `/tmp/x` is recorded as `/private/tmp/x/spotultra-data`).

Setup records the folder in `data-location.json` in the state home. Each later launch uses, in order, `--data-home`, then `SPOTULTRA_DATA_HOME`, then the recorded folder. Run setup again with another path to move the data directory; the record then points at the new folder and the old folder is left in place, with its files.

If setup fails it names the folder and the reason, for example `Setup cannot use /Users/me/afile: it exists and is not a folder. Choose another path for --data-home.` or `Setup could not create or use the folder /Volumes/ro/spotultra-data: permission denied.` When the location came from `SPOTULTRA_DATA_HOME`, the message names that variable instead of the flag. A symbolic link whose target does not exist is reported as such (`data_path_broken_link`), naming the link and its target; create the target or choose another path. The record is not changed.

Without `spotultra-data` everything except file downloads works. If `data-location.json` cannot be read, the server still starts, file downloads are unavailable, and one line on stderr names the file and tells you to run setup again. Over MCP, the gateway's instructions and the `spotultra/api-operations` search entry say whether file downloads are available and where files are saved; when they are not, they give the same state `status` reports (never set up, recorded folder missing, folder named by the flag or variable not created, or record unreadable) and what setup does about it. See [API operations](api-operations.md).

The build also runs `npm run link:bin`, which creates the `node_modules/.bin/spotultra-mcp` link after the bundle exists. This uses npm's bin-link handling with lifecycle scripts disabled. It does not start the CLI or authenticate.

## Explicit sign-in

Replace `TENANT_GUID` and `CLIENT_GUID` with your own tenant and public-client application identifiers:

```sh
npx spotultra-mcp auth login --tenant TENANT_GUID --client-id CLIENT_GUID
```

The recommended mode uses a public-client app owned by the user or their organization, with a registered localhost browser redirect and the delegated permissions required by the selected Microsoft services. This application does not provision registrations or grant consent; the [client agent guidance](client-agent-onboarding.md) describes how the client agent checks the user's rights with the Azure CLI and, with the user's permission, creates the registration. `.default` acquisition uses permissions configured on that app; tenant consent policy still applies.

To select the alternative Microsoft CLI client identity explicitly:

```sh
npx spotultra-mcp auth login --tenant TENANT_GUID --auth-mode microsoft-cli
```

Both options use MSAL browser sign-in and the application's own protected cache. Neither runs Azure CLI nor reuses its session. macOS uses Keychain; the Windows adapter uses current-user DPAPI. No client secret is accepted. No token is printed or persisted in plaintext.

Login acquires the configured resources separately. `--resource fabric`, `--resource powerbi` or `--resource onelake` selects one, and `--resource graph` the optional Microsoft Graph sign-in once the directory lookup was chosen with `--directory-lookup users,groups,service_principals` (any of the three, or `none` to turn it off; own Entra app only, [0018](../decisions/0018-directory-lookup.md)); `--consent` explicitly requests another consent interaction. Successful login saves the public configuration identifiers and selected account so new gateway processes can acquire silently.

```sh
npx spotultra-mcp status
npx spotultra-mcp auth logout
```

`status` reads local metadata only; its `authentication` part shows whether sign-in is configured and an account is selected. Logout removes the selected app-owned cached account; it does not revoke consent or claim browser-wide sign-out. Authenticated tool requests never open a browser automatically.

Mixed-audience MSAL cache operations are serialized without serializing Microsoft tool calls. The maintained silent-attempt limit permits one silent retry for recoverable account/cache or interaction-required failures under the original deadline. A stalled SDK operation can return auth_cache_busy for subsequent requests until it settles; this does not mean the user signed out. No administrative tool call is replayed.

## User profile and precedence

Command names, option names, messages, storage locations, environment-variable names, browser commands, token-resource scopes, and limits are owned by [runtime.json](../../packages/spotultra-mcp/config/runtime.json). In the own-app mode, sign-in asks for the user permissions in [permissions.json](../../packages/spotultra-mcp/config/setup/permissions.json) by name, under the audiences in `runtime.json` `sign_in_scopes`, and never for an administrator permission ([0012](../decisions/0012-named-sign-in-scopes.md)); login output lists what was granted under `granted_scopes`. Tokens remain in protected persistence; the profile and selection metadata contain identifiers and settings only.

Every option that takes a value accepts `--option value` and `--option=value`. `--home` or `SPOTULTRA_HOME` overrides the state home, which also holds `data-location.json`. `--config` or `SPOTULTRA_CONFIG` selects a profile file. Authentication, corpus-root and corpus-repository precedence is command line, environment, then profile; authentication then falls back to the maintained mode default, the corpus root to the installed `spotultra-data/_operations`, and the corpus repository to the shipped `corpus.repository`. Tenant and user-owned client identifiers have no built-in default.

The profile follows [profile.schema.json](../../packages/spotultra-mcp/config/profile.schema.json). It can select authentication, set the corpus root or the corpus repository, explicitly disable known server IDs, and add Microsoft definitions that satisfy the maintained origin/resource/route policy. Duplicate IDs are rejected. Updates do not write into shipped definitions or overwrite user state.

Changing the selected account while a gateway process is running requires restarting that gateway. Read [limitations](../limitations.md) before relying on Windows behavior, automatic renewal, stateful sessions, or release packaging.
