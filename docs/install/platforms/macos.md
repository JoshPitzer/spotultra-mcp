# SpotUltra platform guide for native macOS

Use this guide only after the landing workflow establishes an installation task, approvals, client and release. Read the selected client guide before making changes. For review-only requests, review without executing. This guide owns native macOS commands and path discovery; shared choices and completion remain in the landing guide.

## 1 Discover the current user's environment

Use the normal user's actual home, shell and architecture. Inspect relevant non-secret `SPOTULTRA_*`, `CODEX_HOME`, `PIPX_HOME` and `PIPX_BIN_DIR` overrides after inspection approval. Do not derive installation state from an assistant workspace or a developer path. Do not run the whole installation with `sudo`.

Read runtime requirements from the selected release. Check Node.js, npm, Git, Azure CLI and the selected assistant's local command/MCP capabilities. For an accepted CLI installation, resolve a Python interpreter meeting the release's pipx requirement and check pipx before changing anything. Reuse compatible installations; ask before replacements.

Install approved missing prerequisites from official distributions or the user's established package manager. A Mac using Homebrew can install missing pipx with `brew install pipx`, then `pipx ensurepath`. Refresh a shell after PATH changes or use resolved absolute paths. Do not assume Homebrew is installed or hard-code an architecture-specific Homebrew prefix.

Sources: [Node.js](https://nodejs.org/en/download/), [Python](https://www.python.org/downloads/macos/), [Git](https://git-scm.com/install/mac), [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli-macos), [pipx](https://pipx.pypa.io/stable/how-to/install-pipx.html).

## 2 Resolve artifacts and verify downloads

Use the selected manifest's filenames, versions, SHA-256 hashes and artifact locations. Verified supplied local packages can be installed directly. If a private Azure download is needed, the landing guide selects the download identity. Verify that identity and the manifest's storage tenant before downloading; neither selects the user's Fabric/Power BI account.

When an approved tenant-scoped Azure sign-in is needed, use its regular external-browser flow for the selected purpose. Ask before changing account/tenant context; do not silently change subscriptions, clear existing sessions or substitute identities. Onboarding may leave Azure CLI in another selected tenant, so recheck context before later private CLI downloads.

Create a temporary package directory. Populate the variables below from the loaded release manifest and real local paths before execution; do not execute placeholders literally:

```sh
spotultra_package_dir="$(mktemp -d)"
spotultra_mcp_archive="$spotultra_package_dir/<manifest MCP filename>"
az storage blob download --account-name '<manifest artifact account>' --container-name '<manifest artifact container>' --name '<manifest MCP blob>' --auth-mode login --file "$spotultra_mcp_archive" --only-show-errors --output none || exit 1
printf '%s  %s\n' '<manifest MCP SHA-256>' "$spotultra_mcp_archive" | shasum -a 256 -c - || exit 1
```

The package directory is not the chosen SpotUltra data directory. Retain its actual path in task state and restore the variable in any new shell. Stop on a failed download/hash check; do not install a different version or source checkout as a shortcut.

## 3 Install and configure MCP

After the applicable approval and existing-installation checks:

```sh
npm install --global --ignore-scripts=false --allow-scripts=@azure/msal-node-extensions,keytar "$spotultra_mcp_archive" || exit 1
spotultra_npm_root="$(npm root --global)" || exit 1
node "$spotultra_npm_root/spotultra-mcp/verify-auth.mjs" || exit 1
spotultra-mcp --help || exit 1
spotultra-mcp status
spotultra-mcp onboarding
```

Keep the required native authentication dependency scripts enabled during installations and upgrades. The scoped npm 11.19 allowlist above permits `@azure/msal-node-extensions` and `keytar`; do not use `--ignore-scripts`. Require `verify-auth.mjs` to exit successfully before sign-in, including when the selected version is already installed. A help/status check alone does not verify that the protected authentication dependencies can load. If verification fails, stop and report the installation error; repair the approved package installation with its required scripts enabled, then repeat the check.

If PATH has not refreshed, resolve the actual npm global prefix and its `bin/spotultra-mcp` command. Preserve intended user permissions; do not solve a prefix error by applying broad privileges to all commands.

The default macOS MCP state home is `~/Library/Application Support/Spotultra`; inspect installed runtime configuration and explicit overrides rather than assuming the default. Record the actual state home/profile. After the landing guide obtains the user's storage choice, pass that actual parent to `setup --data-home`. Record status `data.data_root`, which includes the `spotultra-data` directory created there.

Complete corpus retrieval and Microsoft sign-in through the landing workflow and installed onboarding, using the user's selected tenant and regular external browser. The Mac authentication cache uses Keychain. Do not reuse an Azure CLI session as proof of SpotUltra sign-in. Register the returned MCP server through the selected client guide and keep the intended state/profile context consistent.

## 4 Install and configure the optional CLI

Only after MCP is operational and the CLI and prerequisites are accepted, inspect pipx installations. Download the manifest-selected CLI wheel using the verified release download identity if needed, verify its hash, and resolve an actual Python executable meeting the selected release's pipx requirement:

```sh
spotultra_cli_wheel="$spotultra_package_dir/<manifest CLI filename>"
az storage blob download --account-name '<manifest artifact account>' --container-name '<manifest artifact container>' --name '<manifest CLI blob>' --auth-mode login --file "$spotultra_cli_wheel" --only-show-errors --output none || exit 1
printf '%s  %s\n' '<manifest CLI SHA-256>' "$spotultra_cli_wheel" | shasum -a 256 -c - || exit 1
pipx install --python '<resolved supported Python executable>' "$spotultra_cli_wheel"
```

Resolve every placeholder first and check the install exit code. Supplied local wheels use the same manifest verification without a download. Ask before replacing another installation, including a differently built wheel sharing the same version.

Use `pipx list --json` and `pipx environment --value PIPX_HOME` to locate the environment's own `bin/spotultra` and `bin/python`, rather than only an exposed symlink. Verify help, package version and import location. Use those actual paths for permissions and registration.

Merge the exact MCP data root into the effective CLI YAML settings using PyYAML through the installed environment, preserving other settings. Normally this is `~/.spotultra/settings.yaml`; inspect overrides. MCP uses `SPOTULTRA_CONFIG` for JSON while CLI uses it for YAML, so do not export one application's override globally for both.

## 5 Verify and register

Apply the selected client guide's execution/permission steps. In the authorized mode, run the installed CLI's `catalog init` and `catalog status --json`, check exit codes and the catalog location, and perform the landing guide's authorized read-only CLI-to-MCP check while its MCP connection is live. Catalog initialization also writes under `_templates`; clients retaining filesystem isolation need the complete selected data root, not just `catalog`.

After the checks pass, run installed MCP `cli register --cli-executable` with the exact pipx environment executable and confirm `cli status` reports registration and catalog readiness separately. Keep the same MCP state/profile options. Refresh a connection for the CLI capability notice and report actual results to the landing workflow. Outside-sandbox success must not be reported as proof of sandbox access.

## Explain this setup to the person

The commands and technical paths in this guide are for the Setup Assistant to execute. Lead user-facing messages with the step's purpose, their actual choice and what happens next. Reuse the shared wording for prerequisites, data location, Microsoft account/organization, sign-in, CLI access and verification. Keep already-given decisions and approvals; do not repeat the CLI-installation question when the opening request included it. State concrete proposed software/settings changes before obtaining any required approval, and keep versions, identifiers and paths as supporting evidence.

When something fails, explain the unavailable capability and next recovery step in ordinary language, retaining the exact error for diagnosis. Do not make the person troubleshoot command syntax, internal directory structure or package-manager messages when the assistant can handle them. Stop at a real host refusal and identify the manual step only when it is necessary. Make no machine-specific storage or identity assumptions.

If macOS shows a Keychain prompt, explain that Keychain is this computer's protected sign-in storage and that the prompt concerns access by the displayed program. Let the person review and respond to the operating-system prompt; do not ask them to paste a password into chat or choose an access level for them. Do not imply every Mac will show a prompt. Explain an npm-prefix permission issue through the particular installation action; do not ask for unrestricted access to the computer.
