# Corpus installed from git into spotultra-data

Status: accepted by the owner. Supersedes parts of [0005](0005-corpus-driven-api-operations.md) and [0006](0006-user-data-directory-and-downloads.md), named below.

Date: 2026-11-13. Amended the same day: the owner named the shipped default repository (point 2); point 5 and point 8 were made precise while verifying setup with it; and the owner asked for a process the client agent follows to keep the corpus current (point 9).

## Problem

The corpus was read from a path the user had to configure, with no default. During development that path pointed into another project's repository, which tied this product to it. The owner decided four things:

- The corpus is maintained in its own git repository, with its contents at the repository root and no parent folder. Tooling and docs sit beside the content.
- The corpus is installed by the product's own setup into the user's `spotultra-data`.
- The product uses the installed corpus by default.
- Explicit settings still override the installed corpus.

## Decision

1. **Layout.** The corpus root is the folder that contains `index.json`, with `routing-index.json`, `value-source-rules.json`, `enum/` and one folder per plane beside it. There is no dataset folder level. Every corpus path is built from the root.
2. **Installed location.** `setup` installs the corpus into `spotultra-data/_operations` from its git repository:
   - The repository is a configuration value: `--corpus-repository`, then `SPOTULTRA_CORPUS_REPOSITORY`, then the profile's `corpus_repository`, then the shipped default `corpus.repository` in the application's runtime configuration. The shipped default is the official corpus repository, `https://github.com/JoshPitzer/spotultra-mcp-corpus.git`, so a plain `setup --data-home <path>` installs from it with no corpus option. A machine-specific path is never shipped.
   - `--corpus-ref` chooses a branch, tag or commit. The default is the repository's default branch.
3. **Only the corpus content.** The install is a sparse checkout of `index.json`, `routing-index.json`, `value-source-rules.json`, `enum/` and the plane folders that `index.json` lists. The repository's tooling, docs and README never reach `spotultra-data`. The list comes from the index through a function `api-operations` exports, so the application does not learn the corpus format and a new plane needs no code change.
4. **Validated before use.**
   - The clone is made in a hidden folder inside `spotultra-data`. It is validated with the reader `api-operations` uses: an unreadable index, or value sources missing or at an unsupported `schema_version`, refuses the install. Only a valid clone is renamed to `_operations`.
   - An update that fails validation returns to the previous commit.
5. **Explicit updates only.**
   - Launch never changes the installed corpus. Setup leaves an installed corpus alone unless `--update-corpus` is given.
   - An update fetches and moves to the recorded ref (a branch moves to its tip; a tag or commit stays) or to a new `--corpus-ref`.
   - Without an explicit repository (option, environment or profile), an update follows the repository the corpus was installed from, so a changed shipped default never strands an existing install. The origin is read as recorded in the clone's git configuration, not through `insteadOf` rewriting.
   - It refuses, naming what it found, when the folder has local changes, local commits, another origin, or is not a git working tree. Nothing is reset, stashed or discarded.
6. **The commit is the version.** Without release versioning, the installed commit identifies the corpus. The chosen ref is kept in the clone's git configuration (`spotultra.ref`). Status reports `repository`, `ref`, `commit`, `commit_date` and `local_changes`, all read locally.
7. **Resolution at launch.** `--corpus-root`, then `SPOTULTRA_CORPUS_ROOT`, then the profile's `corpus_root`, then `spotultra-data/_operations`.
   - An explicit root that does not exist fails selection with `corpus_root_missing`; the installed corpus is never used in its place.
   - With nothing installed, selection fails with `corpus_root_unconfigured`, telling the client to run setup.
   - A missing corpus does not make the MCP non-operational. Only the REST operations server needs it.
8. **git, safely.** git runs without a shell, with argument arrays, `--` before the repository, no terminal prompts and a configured timeout.
   - Missing git, an unreachable repository, a repository the machine has no credentials for, one with no commits, or one whose index cannot be read leaves everything as it was. Setup still completes `spotultra-data`, says in plain words why the corpus was not installed and which command to run once the cause is fixed, and exits with code 1.
   - A private repository needs the user's own git credentials; setup never prompts for them. The git environment is configuration (`corpus.git_environment`): no terminal prompts, no askpass helper, no Git Credential Manager dialog, no ssh askpass.

9. **Keeping the corpus current.** The client agent finds out and applies updates through two explicit commands; nothing contacts the repository on its own.
   - `corpus check` fetches into the installed clone, which moves only remote-tracking refs. It records the check time in the clone's git configuration and previews the available commit: operations added, removed and changed, and the value-source schema version before and after.
   - `status` and `spotultra_status` stay local. From the refs and the recorded time they report whether the last check found an update and whether a check is due (`corpus.check_interval_ms`), and `next_step` tells the agent which command to run.
   - `corpus update` (the same update as `setup --update-corpus`) reads the target commit's schema version before checkout and refuses a version this build cannot read, saying that Spotultra MCP itself must be updated first. Its result says from which commit to which and what changed, and that the MCP client must be restarted.
   - The agent tells the user what an update would change and applies it only when the user agrees, then relays the result. An update never runs silently and never discards local changes.

## What this supersedes

- From 0005: "The corpus is external. The application supplies a configured corpus root … with no built-in default", and "`setup` only creates the user and runtime namespaces". The corpus is still not shipped in the artifact; the rejection of shipping it there stands.
- From 0006: decision point 2. `spotultra-data` now also holds `_operations`, the installed corpus.

## Alternatives

- **Copy a local folder into `spotultra-data/corpus/`:** superseded by the owner's choice of git. A clone keeps the commit, makes updates fast-forwards, and lets local changes be detected rather than overwritten.
- **Read the repository's working tree directly:** rejected. A tree under maintenance would expose the product to half-made changes.
- **A full clone including tooling and docs:** rejected in favour of a sparse checkout, which keeps the data folder data-only.

## Consequences

- `api-operations` exports `corpusContent`, `corpusIndexFile` and `inspectCorpus`, and `corpusRevision` and `corpusChange` for the update preview and the schema check. The application's `data/corpus.ts` installs, checks, updates and reports the corpus.
- The MCP client must be restarted after an install or update.
- The default repository is named. Its hosting access (it is private, so every machine needs git credentials that can read it) and its versioning (installs follow the default branch; there are no release tags) remain open; see [open decisions](open-decisions.md).
- Tests use temporary fixture repositories. The shipped default is exercised by rewriting its address to a fixture repository with git's `url.<base>.insteadOf`, with network transports disabled. No test clones the real corpus repository or writes to a user's `spotultra-data`.
