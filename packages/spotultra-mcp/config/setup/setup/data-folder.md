Needed only when status lists `data` as pending.

1. **Ask** the user where the `spotultra-data` folder should live. There is no default. It holds files that API operations download, the user's own small files and the operations corpus. The user names a parent folder, for example their Documents folder; `spotultra-data` is created inside it, or used as it is when the user names an existing `spotultra-data` folder.
2. Run `{program} setup --data-home <parent-folder>`. It creates what is missing in `spotultra-data` and installs the operations corpus, the reference data the REST operations server needs, into `spotultra-data/_operations` from the corpus git repository; no corpus option is needed. Add `--corpus-repository <repository>` only when the user asks for another corpus repository. An installed corpus is left as it is on later runs; `--update-corpus` updates it.
3. If setup fails before the folder is ready, give the user the folder and the reason from the message and ask for another location.
4. If the folder is ready but the corpus is not, setup exits with code 1 and `corpus.error.message` says why and what to do. Everything except the REST operations server works without the corpus, so tell the user that message and go on with the rest of setup. When `corpus.error.reason` is `access`, the repository is private or missing for this machine: setup never asks for credentials, so the user signs git on this machine in to an account that can read it, or gets access. Once the cause is fixed, run the same setup command again.
5. Run `{program} status` and confirm `data.state` is `ready` and `corpus.state` is `ready`.

Keeping the corpus current later is not part of setup: `spotultra_status` says when to check for an update, and the instructions topic `servers/rest-api/corpus-updates` covers `{program} corpus check` and `{program} corpus update`.

A running MCP server reads the folder location and the corpus when it starts. The `spotultra_status` tool lists `restart` under `to_do` when the client must be restarted to pick them up.

Next: `setup/azure-cli` if `sign_in` is pending.

Inspect `setup_complete` and `setup_state` as well as data/corpus readiness. A local corpus filesystem error reports its stage, operation, filesystem code and relevant paths; preserve that diagnostic in the setup summary. Resolve local access/locking issues and rerun setup with the same selected parent. Do not diagnose OneDrive as the cause without evidence, change credentials for a filesystem failure, instrument installed code, or replace the managed sparse checkout with a full direct clone.
