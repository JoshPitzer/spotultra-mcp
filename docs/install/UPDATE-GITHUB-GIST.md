# Maintain the current SpotUltra installation guides

The public Gist is the sole hosted installation entry point. Maintain one current guide set and registry release manifest. The website links/redirects to the Gist; do not create a website-owned installation guide.

## Local sources and ownership

| Local file | Owner |
|---|---|
| `install.md` | Shared landing workflow: installation versus review, approvals, role, user choices, routing, completion and cleanup outcomes |
| `platforms/windows.md` | Native Windows commands, real-user environment, Python discovery, state/pipx paths and platform behavior |
| `platforms/macos.md` | Native macOS commands, environment, interpreter/package-manager discovery and Keychain behavior |
| `clients/codex.md` | Codex registration, exact-executable permission rule, effective host policy and verification-session facilities |
| `clients/claude-code.md` | Claude Code registration, permissions, sandbox behavior and supported session workflow |
| `releases/current/manifest.json` | Current artifact versions/locations/checksums, requirements, supported targets and pinned guide URLs/hashes |
| `BUILD-MANIFEST.json` | Generated compatibility mirror of the current release manifest |
| `INSTALL-WINDOWS.md`, `INSTALL-MACOS.md` | Small compatibility entries routing to the shared landing and platform guide; no duplicated installation procedure |
| `SHA256SUMS.txt` | Checksums for current distributable files, excluding itself |
| `spotultra-windows-install.zip` | Retired pre-registry testing bundle |
| `BUNDLE-SHA256.txt` | ZIP checksum outside the archive, avoiding a self-referential hash |
| `DOWNLOAD-WINDOWS.md` | Retired pre-registry download handout; may contain temporary signed access and must not be copied into the public Gist |

Portable guide source owners are tracked in the MCP repository under `docs/install/`. Copy that guide set into this package directory before regenerating release metadata; commit guide changes with the MCP release. A local-only build uses included relative links and is not the published registry/Gist release. During publication, assign verified revision-specific Gist URLs and public registry artifact URLs before publishing the manifest and landing.

Resolve this package directory on the publishing machine. Never turn the maintainer's local paths, sign-ins or test results into installation defaults. Shared/platform/client instructions each have one owner; generated compatibility files and archive copies must be produced from those owners, not edited independently.

## Public Gist mapping

Owner: `JoshPitzer`. Gist: `62c6cd944a4649db6cc0df90035c1eed`.

Stable entry:

```text
https://gist.githubusercontent.com/JoshPitzer/62c6cd944a4649db6cc0df90035c1eed/raw/install.md
```

| Local source | Gist filename |
|---|---|
| `install.md` | `install.md` |
| `platforms/windows.md` | `platform-windows.md` |
| `platforms/macos.md` | `platform-macos.md` |
| `clients/codex.md` | `client-codex.md` |
| `clients/claude-code.md` | `client-claude-code.md` |
| `releases/current/manifest.json` | `release-manifest.json` |

Gist filenames are flat. Publish explicit readable URLs rather than assuming raw Gist readers can resolve local directory links. Keep the same Gist ID and entry filename. The website's `web/src/try-now.njk` copy control and no-JavaScript fallback use that stable raw URL; legacy website install routes redirect to it.

## Prepare an update

1. Read the live Gist, local owner files, current manifest and any supplied platform corrections. Reconcile concurrent changes before overwriting.
2. Apply Windows-only corrections in `platforms/windows.md`, client-policy corrections in the appropriate client guide, and shared workflow changes in the landing. Preserve the real-user Windows context checks and Python discovery with and without `py.exe`.
3. Give changed application distributions a new version before promotion; do not overwrite a previously distributed version with different artifact bytes. Verify MCP application/lockfile identity and CLI project/module/installed metadata/discovery descriptor agree after rebuilding. Reject a different hash under an already-used version. Keep package versions, runtime requirements, public registry artifact URLs and hashes in the release manifest. Verify actual artifacts; do not infer availability from an old instruction or use a source checkout instead.
4. Preserve the review/installation boundary and required staged approvals, user-selected accounts/tenant/data root, regular-browser sign-in, and actual host authorization requirements. A guide cannot authorize session creation/deletion when the host requires an explicit user request or confirmation.
5. Check for personal paths, preselected user identities, stale commands and private tokens. Do not publish SAS URLs, storage keys, auth caches, cleanup utilities or private download handouts to the public Gist. Authenticated artifact locations and hashes are different from bearer credentials.

Publishing requires the maintainer's authorization. A request only to review these files is not a request to publish or install anything.

## Publish in dependency order

Use the existing authenticated GitHub CLI. Confirm `gh api user --jq .login` has authority for this Gist. Preserve unrelated files and visibility. With GitHub's Gist API, submit a JSON `files` mapping whose `content` values come from the exact local files, using a request file or stdin; never interpolate Markdown into a shell command.

1. Publish the four platform/client leaf files. Re-read the Gist response and fetch each returned revision-specific `raw_url` without private credentials; compare its bytes with the local source.
2. Put those exact readable URLs and SHA-256 hashes in the current manifest. Verify all platform/client combinations use one platform and one client guide. Publish `release-manifest.json`, fetch its returned raw URL, and compare bytes.
3. Generate every landing platform/client link from the selected manifest. Assert all four landing URLs exactly equal the corresponding manifest URLs; fetching each document separately is insufficient. Reject a deliberately stale URL for each leaf as a regression check. Put the selected manifest URL and leaf URLs into the shared landing. Publish `install.md` only after those dependencies are readable. Verify exact API content and revision-specific raw content, then the stable entry URL. Report a raw-content cache delay honestly.

For a landing-only update whose dependencies have not changed, the CLI supports replacing the reviewed local file directly:

```sh
gh gist edit 62c6cd944a4649db6cc0df90035c1eed --filename install.md ./install.md
```

For a multi-file change, use `gh api --method PATCH gists/62c6cd944a4649db6cc0df90035c1eed --input <prepared JSON payload>` in the dependency order above. Resolve the payload path before execution. Confirm expected prior content to detect concurrent edits.

## Keep local release files current

Package distribution uses the public npm registry and PyPI. After publication, verify their artifact bytes and update the Gist manifest, landing, local package copies and checksums from the same verified release.

Azure storage was used before registry deployment and is retired from the release process. Do not upload packages, regenerate signed links or refresh the old Azure ZIP and download handout as part of future releases. The existing Azure testing material is not an alternative installer source. Azure CLI remains available for the user's Microsoft organization/app setup where the platform guide requires it; that is separate from package distribution.

## Validation and finish

Validate Windows/Codex, Windows/Claude Code, macOS/Codex and macOS/Claude Code routing and required checks. Validate shell/PowerShell syntax where the appropriate parser is available; report when native execution was not performed. Static routing or hash checks do not prove native installation/runtime compatibility.

Report the stable Gist entry, pinned manifest and guide revisions, verified registry package versions and hashes, and any deferred native checks. Normal guide changes do not require a website deployment because the website hands off to the same stable Gist URL. Do not reintroduce a local website copy.
