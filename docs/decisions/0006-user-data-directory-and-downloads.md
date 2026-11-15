# User data directory and file downloads

Status: accepted by the owner. Supersedes the data-directory default and the `runtime/servers/<capability>` namespace of [0004](0004-local-api-operations-and-data.md) and [0005](0005-corpus-driven-api-operations.md). Decision point 2 is extended by [0009](0009-corpus-installed-from-git.md): `spotultra-data` also holds `_operations`, the corpus that setup installs from git.

Date: 2026-11-13.

## Problem

Some API operations return a file. The operation executor already streamed such a body to disk, but into a private artifact store under a hidden default data directory, and only when the caller passed `artifact: { mode: "sink" }`. The user could not see where the file went, the caller had to know an extra input, and the product wrote data to a location the user never chose.

## Decision

1. **One user-chosen directory named `spotultra-data`, no default.** `spotultra-mcp setup --data-home <path>` requires the path, creates `spotultra-data` inside it (or uses `<path>` when its last segment is already `spotultra-data`), and records the absolute path in the application's state home (`data-location.json`) so every later stdio launch uses it. `setup` without a path fails and tells the user to choose where `spotultra-data` lives. Launch resolution is `--data-home`, then `SPOTULTRA_DATA_HOME`, then the recorded value; nothing else. Running setup again with a different path replaces the record and provisions the new directory without moving or deleting the old one.
2. **One directory for everything the product keeps on the user's machine**: downloads and the small user files, such as the optional credential-bindings file. Nothing is written to a hidden default.
3. **Required for any operation that retrieves a file.** Without a configured, existing `spotultra-data`, an operation whose response can be a file download is refused before any request is sent with `download_folder_unconfigured`, whose message tells the user to run `spotultra-mcp setup --data-home <path>`. Structured-data operations keep working.
4. **Downloads are plain files under that root**: `spotultra-data/downloads/<plane>/<number>/<filename>`. The result gives the file's absolute path, filename, media type, SHA-256 and size. The artifact store is removed; no response data is written anywhere else.
5. **One-time setup; no per-download choice.** The client is never asked for a destination and cannot supply one. No tool input can direct a download to a path or outside `spotultra-data`.

## Alternatives

- Keep the hidden default under the state home: rejected; the user cannot find the files and did not choose the location.
- Let the client pass a destination per call: rejected; it lets model-generated input choose filesystem paths.
- Keep the artifact store with manifests and owner directories: rejected; the files are for the user to open, and the store's machinery protected only itself.

## Consequences

- The `artifact` tool input, the artifact store, its manifest, owner-hash directories and retention, and the unused upload (source) side are removed. `api-operations` takes an optional `downloads_root` instead of `runtime_root`.
- File downloads are available only where the application supplies a downloads root, which today means stdio after setup. Hosted Streamable HTTP remains deferred; see [limitations](../limitations.md).
- Existing `spotultra-mcp-data` directories are ignored, not migrated or deleted.

## Addendum, 2026-11-13: setup behaviour after the new-user test

A new-user test of setup found error cases and confirmation weak. The owner accepted these changes; points 1–5 above otherwise stand, including the record's file name and shape and the launch order (`--data-home`, `SPOTULTRA_DATA_HOME`, recorded value).

- **Unreadable record.** A `data-location.json` that is not valid JSON, has the wrong shape or holds a relative path no longer stops the product. The data directory is treated as not configured, everything except file downloads works, and one stderr line names the record file and says to run setup again. Setup with a location rewrites the record.
- **Symbolic links.** The refusal of paths with a symbolic-link component (`data_path_unsafe`) is removed. Setup resolves the location to its real path and records that. Failures name the path and the reason (`data_path_not_directory` when a path component is a file; `data_setup_failed` with "permission denied", "the file system is read-only" and similar). Downloads stay confined to `spotultra-data` and never overwrite a file.
- **Existing permissions.** Setup creates only missing folders, with owner-only permissions, and no longer changes the permissions of folders that already exist.
- **Environment variable.** Setup takes its location from `--data-home` or, when the flag is absent, `SPOTULTRA_DATA_HOME`; the recorded value alone does not satisfy setup. The output names the source used.
- **Retest follow-up.** `source` means the origin of the location in both setup and status output (`--data-home`, `SPOTULTRA_DATA_HOME` or `recorded`); the record file's path is always `recorded_in`. Setup failures that ask for another location name the source actually used. A location through a symbolic link whose target does not exist fails with `data_path_broken_link`, naming the link and its target. Status reports `not_created` when the folder named by the flag or variable does not exist, keeping `missing` for a recorded folder that is gone. The MCP downloads notice is chosen from the same state as `status`.

## Addendum, 2026-11-13: the client agent runs setup

The owner stated that the product is used by a client LLM over MCP, not by a person typing commands, and that the client agent is expected to perform setup. Points 1–5 stand: the location is still chosen by the user, there is still no default, and no tool input chooses a path. What changes is who runs the command. The gateway's downloads notice, the `api-operations` instructions and the `download_folder_unconfigured` message now address the client agent: ask the user only where `spotultra-data` should live, run `npx spotultra-mcp setup --data-home <path>` in the repository folder, and have the MCP client restarted. The command is handed to the user only when the agent cannot run commands. Where points 1–5 and the earlier addendum say the user runs setup, read that as the client agent running it for the user. Setup remains a command and is not an MCP tool; a client without a shell therefore still depends on the user.

User-facing commands are written `npx spotultra-mcp …`, run from the repository root; see [local setup](../development/local-setup.md#first-run).
