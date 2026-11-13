# Local setup and authentication

Use Node.js 26 and npm 11. From the repository root, install the lockfile dependencies and compile:

```sh
npm ci
npm run build
```

The executable is `packages/spotultra-mcp/dist/cli.mjs`. Register one command-based MCP server in your client using `node` and the executable's absolute path. No client configuration is modified automatically.

Configure the reference corpus root for the authored API operations server with `--corpus-root`, `SPOTULTRA_CORPUS_ROOT` or the profile `corpus_root` setting. To let API operations save the files they return, choose once where the `spotultra-data` directory lives:

```sh
node packages/spotultra-mcp/dist/cli.mjs setup --data-home <path>
```

Setup creates `spotultra-data` inside `<path>` (or uses `<path>` when it is already named `spotultra-data`), never changes existing files, and records the choice in `<state-home>/data-location.json` so the stdio server uses it on every later launch. There is no default location, and `setup` without `--data-home` fails. `--data-home` or `SPOTULTRA_DATA_HOME` at launch overrides the recorded choice. Without `spotultra-data`, everything except file downloads keeps working. See [API operations](api-operations.md).

The build also runs `npm run link:bin`, which refreshes the workspace executable link after the bundle exists. This uses npm's bin-link handling with lifecycle scripts disabled. It does not start the CLI or authenticate.

## Explicit sign-in

Replace `TENANT_GUID` and `CLIENT_GUID` with your own tenant and public-client application identifiers:

```sh
node packages/spotultra-mcp/dist/cli.mjs auth login --tenant TENANT_GUID --client-id CLIENT_GUID
```

The recommended mode uses a public-client app owned by the user or their organization, with a registered localhost browser redirect and the delegated permissions required by the selected Microsoft services. This application does not provision registrations or grant consent. `.default` acquisition uses permissions configured on that app; tenant consent policy still applies.

To select the alternative Microsoft CLI client identity explicitly:

```sh
node packages/spotultra-mcp/dist/cli.mjs auth login --tenant TENANT_GUID --auth-mode microsoft-cli
```

Both options use MSAL browser sign-in and the application's own protected cache. Neither runs Azure CLI nor reuses its session. macOS uses Keychain; the Windows adapter uses current-user DPAPI. No client secret is accepted. No token is printed or persisted in plaintext.

Login acquires the configured resources separately. `--resource fabric` or `--resource powerbi` selects one; `--consent` explicitly requests another consent interaction. Successful login saves the public configuration identifiers and selected account so new gateway processes can acquire silently.

```sh
node packages/spotultra-mcp/dist/cli.mjs auth status
node packages/spotultra-mcp/dist/cli.mjs auth logout
```

Status is local metadata only. Logout removes the selected app-owned cached account; it does not revoke consent or claim browser-wide sign-out. Authenticated tool requests never open a browser automatically.

Mixed-audience MSAL cache operations are serialized without serializing Microsoft tool calls. The maintained silent-attempt limit permits one silent retry for recoverable account/cache or interaction-required failures under the original deadline. A stalled SDK operation can return auth_cache_busy for subsequent requests until it settles; this does not mean the user signed out. No administrative tool call is replayed.

## User profile and precedence

Storage locations, environment-variable names, browser commands, token-resource scopes, and limits are owned by [runtime.json](../../packages/spotultra-mcp/config/runtime.json). Default macOS user state is beneath the user's Application Support directory. Tokens remain in protected persistence; the user profile and selection metadata contain identifiers and settings only.

`--home` or `SPOTULTRA_HOME` overrides the state root, which also holds `data-location.json`. `--config` or `SPOTULTRA_CONFIG` selects a profile file. Authentication and corpus-root precedence is command line, environment, then profile; authentication then falls back to the maintained mode default. Tenant and user-owned client identifiers have no built-in default.

The profile follows [profile.schema.json](../../packages/spotultra-mcp/config/profile.schema.json). It can select authentication, set the corpus root, explicitly disable known server IDs, and add Microsoft definitions that satisfy the maintained origin/resource/route policy. Duplicate IDs are rejected. Updates do not write into shipped definitions or overwrite user state.

Changing the selected account while a gateway process is running requires restarting that gateway. Read [limitations](../limitations.md) before relying on Windows behavior, automatic renewal, stateful sessions, or release packaging.
