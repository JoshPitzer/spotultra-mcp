# Installation from one published package

Status: direction set by the owner; not implemented. Narrows the Distribution row of [open decisions](open-decisions.md).

Date: 2026-11-13.

## Problem

Every documented installation step assumes the user already has this repository on their machine: `npm ci`, `npm run build`, and an MCP client entry that points at `packages/spotultra-mcp/dist/cli.mjs` by absolute path. A new user on a new machine has no copy of the repository, the repository has no remote, and the package is private and unpublished. Today there is no way for such a user to install the product.

## Decision

1. **The product is installed as one published npm package.** The artifact is the `packages/spotultra-mcp` package: the bundled CLI, its shipped `config/` and `data/`, and its declared runtime dependencies, which npm installs with it.
2. **The user needs Node.js and Git.** Git is used to fetch the operations corpus. No clone, no build, and no other Spotultra or third-party MCP server software.
3. **The MCP client starts the published package.** The user registers one stdio entry that launches the package through npm's runner, in place of today's `node` plus an absolute path into a checkout. The intended shape, with the package name still to be settled, is:

   ```json
   {
     "mcpServers": {
       "spotultra": {
         "command": "npx",
         "args": ["-y", "<package-name>"]
       }
     }
   }
   ```

4. **Setup and sign-in stay as they are.** The client agent still runs `setup --data-home <path>` and `auth login` on the user's behalf, through the same runner. The user's part remains choosing where `spotultra-data` lives and signing in, with their own public-client app (recommended) or `--auth-mode microsoft-cli`. The application still does not provision app registrations.
5. **Building from a checkout becomes the contributor path.** [Local setup](../development/local-setup.md) continues to describe it and remains the only working path until the package is published.

## Alternatives

- Hand each user a copy of the repository to build: rejected as the user path; it requires a toolchain and a build on every machine and has no update mechanism.
- A hosted Streamable HTTP service with nothing installed locally: remains a separate deferred boundary (see [0003](0003-stdio-first-implementation.md)); it does not replace local stdio.
- A standalone executable or platform installer: not chosen now; the package manifest already declares the `bin`, `files` and runtime dependencies an npm package needs.

## Consequences

- This record sets the direction only. It does not authorize publication, and nothing has been published.
- These choices remain open and are tracked in [open decisions](open-decisions.md): the package name and who owns it, the registry (public or private), the license, how the reference corpus reaches the user, how updates and version pinning work, and release metadata.
- Verification is outstanding and tracked in [limitations](../limitations.md): no install from a packed or published artifact has been tested on a clean machine. `@azure/msal-node-extensions` has native components, so the install must be checked on each supported platform.
- When the package is published, the first-run steps in [local setup](../development/local-setup.md), the README and the setup text the server sends over MCP (owned by `packages/spotultra-mcp/config/runtime.json`) must change from repository-root commands to the published-package form.
