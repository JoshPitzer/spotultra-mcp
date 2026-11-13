# User data directory and file downloads

Status: accepted by the owner. Supersedes the data-directory default and the `runtime/servers/<capability>` namespace of [0004](0004-local-api-operations-and-data.md) and [0005](0005-corpus-driven-api-operations.md).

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
