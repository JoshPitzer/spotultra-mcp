# Data and configuration ownership

This document defines maintained input ownership. The package includes JSON loaders, schemas, runtime settings, and the Microsoft upstream catalog; no tenant-specific profile or credentials are shipped.

## Maintained inputs and their owners

| Location | Responsibility |
| --- | --- |
| `packages/spotultra-mcp/config/` | Application-owned configuration definitions and maintained settings for endpoint selection, transport settings, limits, and defaults. |
| `packages/spotultra-mcp/config/<module>/` | The application's own values that are not deployment settings (codes it returns, file names, the tenant's and corpus's field names, messages), compiled into the build as JSON imports, one `config.ts` per source folder, as the authored servers do. |
| `packages/spotultra-mcp/data/` | The shipped registry of supported upstream identities, classifications, capabilities, and reference definitions. |
| `packages/servers/<server>/config/` | Configuration privately owned by an authored server package, compiled into the build as JSON imports. |
| Configured corpus root outside the installed artifact | The Fabric, Power BI, OneLake and Kusto reference corpus read by the authored servers. |
| User-owned storage outside the installed artifact | User settings and additional permitted upstream definitions in the state home; the `spotultra-data` directory with user files and downloaded files. |
| Package manifests | Package metadata and declared package dependencies. |

Maintained data describes what is supported. Configuration selects and configures those supported capabilities for a deployment. Give each value or dataset one owner; keep connection values in configuration and refer to them from registry definitions rather than copying them.

The application configuration boundary loads and validates these inputs and supplies the relevant values through explicit interfaces. The gateway core does not locate resource files or read ambient process settings itself. Keep changeable URLs, ports, limits, and defaults out of executable code wherever feasible.

## Authored server configuration

An authored server, the shared package `server-core` and the packages `gateway-core`, `upstream-mcp` and `authentication` keep every changeable value in JSON under their own `config/<module>/` (`packages/servers/<server>/config/<module>/`, `packages/server-core/config/<module>/`, `packages/gateway-core/config/<module>/`, `packages/upstream-mcp/config/<module>/`, `packages/authentication/config/<module>/`), mirroring `src/<module>/`. Package-wide files such as `tools.json` sit at the top of `config/`, and so do those of `authentication`, whose source is mostly one folder. Each source folder with values of its own has one `config.ts` that imports its JSON with `with { type: "json" }` and exports one typed object, so a missing or misspelled key is a compile error. The bundle inlines the JSON. For `server-core` and the authored servers (`rootDir: "."`) it is also compiled into `dist/config/**`; `gateway-core`, `upstream-mcp` and `authentication` keep `rootDir: "src"`, so their compiled code imports the package's own `config/` beside `dist/`; nothing is loaded from a resource directory at runtime, and no loaders or schemas exist for these files. `npm run check:literals` rejects data literals in the source of all seven packages. `gateway-core`'s `config/contracts/platform.json` is the one owner of the `abort` event name for every package that depends on it; the private host takes its admitted hostnames, endpoint template and authorization header and prefix from `runtime.json` through composition.

Inside `server-core`, folders depend only on folders earlier in this list (type-only imports included):

1. `shared/`: config access, pattern builder, JSON and error primitives, display-name comparison, text interleaving, and the wire shapes of a composed request that `requests/` builds and `lifecycle/` sends
2. `contracts/`: contract model and loader
3. `requests/`, `responses/`, `lifecycle/`: siblings that do not import each other
4. `catalog/`: corpus indexes, search, hierarchy, describe and corpus documents (imports `shared/`, and the contract vocabulary in `contracts/`' configuration). The search takes the corpus's names of values through a function composition supplies, so `catalog/` still imports nothing above it
5. `sources/`: the value-source layer: shape validation, loading, addresses and views
6. `ports/`: interfaces only
7. `execution/`: the operation executor that wires contracts, requests, responses, lifecycle and ports, including the invoker that `api-operations`' `runs/` uses. What it needs from the value sources (which text inputs a sibling encodes) reaches it through a port that composition fills, not by importing `sources/` data itself
8. `storage/`: filesystem adapters implementing ports
9. `work/`: the registry of the work a server carries on outside the client's call, each piece held under a key with its own abort controller (imports nothing). The `cli` server's steps and `api-operations`' runs both use it
10. `assembly/`: builds, in two stages, the catalog and the value sources from a corpus root, and an executor from that catalog and a set of ports. The [contract loader](operation-wire-policies.md) validates transport settings when the executor loads an operation.
11. `index.ts`: the one public entry point

Inside `api-operations`, folders depend on `@spotultra/server-core` and only on folders earlier in this list:

1. `protocol/`: the names of a run request's members (`config/protocol/runs.json`) and the closed-runtime error, shared by the folders after it
2. `planning/`: the offline planner that computes backward chains from the value sources, and the reader index that finds, for each identity list, the reads that can prove an ID the list does not return (settings in `config/planning/readers.json`). Its configuration is the one home of the argument names only `api-operations` reads (`config/planning/arguments.json`), which `runs/` and `server/` read from it; the corpus value-source member names the planner reads are server-core's `config/sources/keys.json`, exported as `KEYS`
3. `runs/`: the chain runner, its matcher and its in-memory run and token store. A run's modes are answers, confirm, continue, discard, read, status and cancel; a run whose plan repeats the goal for each record is carried outside the client's call on `server-core`'s work registry; conditions on a set, on a read goal's own list and on a list read for each record all go through one matcher
4. `composition/` and `runtime`: build the object graph from `server-core`'s assembly, the planning corpus and the runner
5. `server/`: the MCP tool surface
6. `index.ts`: public exports

Inside the CLI server (`packages/servers/cli`), folders depend on `@spotultra/server-core` and only on folders earlier in this list:

1. `shared/`: its error texts
2. `layout/`: the subjects and the `downloads/cli` layout, and the locations composed from them
3. `operations/`: the corpus operations it uses, checked at start, and the calls through a per-call executor
4. `outcomes/`: `outcome.json` and the per-subject lock
5. `work/`: starting a run, a step's entry, the work carried on in the server, the status tools and their hold, and the answer files
6. `tools/`: each tool's work and its check after an interruption
7. `dispatch.ts`: routing a tool call to its work, or a status tool's call to the step it reports
8. `runtime` and `server/`: the runtime and the MCP tool surface, with the descriptor composition imports
9. `index.ts`: public exports

Inside the query server (`packages/servers/query`), folders depend on `@spotultra/server-core` and only on folders earlier in this list:

1. `shared/`: its error texts
2. `tables/`: reading a reply into columns and rows
3. `languages/`: the corpus file that says how each language runs, checked at start
4. `results/`: the saved results and the views of them
5. `running/`: sending a statement and recording its outcome
6. `capability.ts`: the capability without MCP
7. `server/`: the MCP tool surface, with the descriptor composition imports
8. `index.ts`: public exports

## Reference corpus

The [CLI server](../../packages/servers/cli/README.md) resolves roles and request slots from `cli/exchange/operations.yaml`. It checks each ID against the operation contract, supported capabilities and allowed routes. Setup also installs deployment, schedule and response settings from `cli/exchange/` and four model queries from `cli/model/queries.json`. MCP verifies the approved query digests.

Every live operation must declare `delegated_scopes` in its `execution-identity.json`. The executor uses these groups for permission advice and the planner checks them before offering optional directory lookups. MCP controls authentication, consent and enforcement. The catalog also requires `servers/microsoft/service-errors.json` and verifies its digest before using the service error fields, request ID headers and Analysis Services details.

The [refresh policy reader](../../packages/servers/cli/src/operations/refresh-policy.ts) resolves the model, start and history contracts for both workspace variants. The start contracts identify the detail reads. The [job policy reader](../../packages/servers/cli/src/operations/job-policy.ts) validates the scheduler run, list and detail contracts against the job types and the shared state enum. MCP controls polling, concurrency and recovery.

For `fabric_core_lro`, the status and result operations declare their own `lifecycle_tracking` roles. The loader validates both roles and the state groups. The executor and CLI share the resulting policy. MCP controls trusted origins, dispatch, delays, cancellation and retries.

The corpus is the only operation format. `api-operations` reads it as-is from the corpus root, the folder that contains `index.json`; there is no import step, transformation, manifest or derived index. Setup installs it from its npm package (`corpus.package` in runtime.json) into `spotultra-data/_operations`, and that is the default root. The package's `files` list, in the corpus repository, is the one owner of what is installed, and its `version` is the corpus's version. The corpus and the application are versioned separately: neither names or checks the other's version, and the application accepts a corpus when it can read its content. Value sources (`planning/value-source-rules.json`, and each operation's `operation-contract-value-source.json`) are read the same way and are the only source of planned chains; their supported shape is configuration (`server-core`'s `config/sources/shape.json`), not code. Beyond where each input's value comes from, they state the lists, how each list identifies and names its records, and the conditions a list can be selected by, the names of allowed values, which records an operation does not take, which read hands its content to which write, which text inputs a sibling encodes, and the branches of an enclosing choice a choice applies under, which must agree with the scope its contract states; the planner, the runner, the search and the executor read those statements and hold no operation, field or value name of their own. An operation’s list can declare [in-kind reads](../api-operations.md#in-kind-lists) through `lists[].in_kind`. The planner resolves each supplementary read from the owning list and the runner merges records by key. An operation is identified by `<plane-directory>/<number>`, for example `power-bi/164`. An operation Microsoft has withdrawn keeps its ID and folder and is marked `retired` on its `index.json` entry, with the operation(s) that replace it; the catalog finds it but refuses to call it. The application resolves the root from `--corpus-root`, then `SPOTULTRA_CORPUS_ROOT`, then the profile's `corpus_root`, then the installed `spotultra-data/_operations`. An explicit root that does not exist fails selection with `corpus_root_missing`; with nothing installed, selection fails with `corpus_root_unconfigured`; other upstreams stay available either way.

## Permitted upstream definitions

The registry distinguishes two upstream categories:

- Spotultra-authored MCP servers, separately packaged and hosted in the application's process through private loopback Streamable HTTP endpoints.
- Remote Microsoft MCP servers reached through Streamable HTTP over HTTPS.

The application composes the release-owned authored server factories. Registry records describe how the gateway discovers and reaches them; records do not import code. User-supplied records cannot establish trusted first-party status by declaring it themselves.

User additions remain restricted to the permitted categories. They do not introduce arbitrary module imports, local third-party commands, or other transports. No third-party MCP software or runtime installation is required for the shipped Microsoft collection. Upstream stdio and production in-memory transport definitions are outside this architecture.

The gateway's client-facing transport selection is independent of these upstream definitions; see [MCP transport boundaries](mcp-transports.md).

## Shipped inputs and user-owned inputs

Shipped inputs are maintained as part of the release. User settings and definitions live outside the installed artifact so application updates do not overwrite them. The application owns validation and combination of both sources.

The profile schema allows authentication settings, application authentication settings, the corpus root, additional Microsoft definitions, and explicit disabling of known IDs. Duplicate IDs are rejected rather than overriding shipped records. Authentication settings use command-line values before environment, profile, and the maintained mode default; tenant and user-owned app IDs have no built-in default. Storage layout is maintained in the application runtime configuration and can be overridden explicitly.

After validating those inputs, composition assigns record provenance as `shipped` or `user`. This field is runtime-owned metadata, not a user-configurable trust claim; the gateway uses it for trust decisions and does not return it in call results.

An authored server package may declare a read-only catalog search tool in its own `config/tools.json`, naming its query input (`query_argument`) and, optionally, its page-size, offset and filter inputs (`limit_argument`, `offset_argument`, `filter_arguments`). Composition copies that declaration onto the server's definition as `search_tool`, which records cannot set. `spotultra_search` with `"mode":"operations"` calls that tool once, without retry, passing only the `query`, filters, `offset` and `limit` the caller sent, after validating them against the tool's schema. A field the declaration does not name is refused with `operations_argument_unsupported`. The gateway embeds the result's `structuredContent`, or a single text content's parsed JSON object or array, or else the text. It bounds the embedded part by the output budget left after the tool list and the member key, and by the depth limit less one. Any failure is returned in `catalog_search.error`, and the tool list is kept. A `spotultra_call` result is returned as the upstream's own content blocks; its `structuredContent` is added as one more text block only when no text block restates it, compared by canonical JSON.

User-added Microsoft upstream records must pass the same HTTPS origin, route, and resource admission policy as shipped records. They cannot introduce executable modules or trusted authored-server status.

## Credentials and runtime state

Everything the product keeps on the user's machine apart from the state home lives in one directory named `spotultra-data`. `setup` records its real path in `<state-home>/data-location.json` and takes the location from the first of these:

1. `--data-home <path>`, then `SPOTULTRA_DATA_HOME`: setup creates `spotultra-data` inside `<path>`, or uses `<path>` when it is already named `spotultra-data`.
2. The recorded location, so running setup again keeps the directory in use. The reply's `source` is `recorded`.
3. The default, `spotultra-data` in the `SpotUltra` folder of the home folder (`suggested_folder` in `config/data/sync-folders.json`). The reply's `source` is `default`.

Setup returns `data_home_required` and asks for `--data-home` when the home folder is itself inside a synced folder, when the recorded location cannot be read (a default would start a second directory and leave the first one behind), and when `--move-data` or `--leave-old-data` is given with only the recorded location. `src/data/setup-location.ts` makes this choice.

Launches never use the default: they resolve `--data-home`, then `SPOTULTRA_DATA_HOME`, then the recorded value. `spotultra_status`, and `spotultra_search` for a server's, tool's or parameter's instructions, are available during setup. Every `spotultra_call` request, and `spotultra_search` for the server directory or REST operations, requires a ready data directory and returns `data_folder_required` when the configured location is unavailable.

Setup refuses a location inside a folder that a cloud sync service manages (OneDrive personal or work, including a `Documents` folder redirected into it, Dropbox, Google Drive, iCloud Drive and Box), with `data_root_in_sync_folder`, the provider, its `sync_root` and a `suggested_data_home` in the user's home folder. `--allow-sync-folder` uses it anyway and returns the same entry under `warnings`, which `status` and `spotultra_status` also show for an existing install. The signals (environment variables, the OneDrive account registry values, Dropbox's `info.json`, and folder names under the home folder or a drive root) are in `config/data/sync-folders.json`. Links and junctions are resolved first, and Windows and macOS paths are compared without regard to case.

Running setup with a new location moves the data directory when asked. `--move-data` renames the recorded directory into the new place on the same drive, or copies it, checks every file's size and then removes the old one; the installed corpus comes along, so nothing is downloaded again. When the recorded directory holds user files (anything other than the corpus, `spool/` and `tenant.json`, listed in `config/data/relocation.json`), setup refuses with `data_move_choice_required` until the user picks `--move-data` or `--leave-old-data`. Otherwise it leaves the old directory in place and reports it under `previous_data_root` with `safe_to_delete`.

```text
spotultra-data/
  user/servers/<capability>/          user files, such as api-operations' optional credential-bindings.json; setup creates one per authored server
  downloads/<plane>/<number>/<file>   files returned by API operations, as ordinary files
  downloads/cli/                      the CLI server's answers, filed by subject and item GUID; replaced each time a tool runs
  files/                              the default folder for files sent in a request body: a relative path is looked up here, and a full path is read where the file is
  catalog/                            the Spotultra CLI's catalog: setup creates the empty folder, and only the CLI writes inside it
  endpoints/<server>/<pid>.json       a direct endpoint's address and key, one file per MCP process, readable only by the user on every platform, removed when the process closes normally (end of stdin, SIGINT or SIGTERM); after a crash it stays until the next process that opens that server's direct endpoint removes it
  spool/<pid>/                        long string values of the calls one MCP process is serving, and in held/ those a composed request holds; on Unix readable only by the user (on Windows, see below), removed when the call or the request ends and with the process
  runs/<capability>/                  an authored server's runs: setup creates runs/, and api-operations is given runs/api-operations (data.runs_directory)
  runs/api-operations/<run id>/       one run's record: run.json, reads/<nnn>.json, tokens.json, progress.jsonl and holder.json (the process that carries it); written only by api-operations
  runs/.write-outcomes/attempts.sqlite  the record of writes whose outcome is not yet known, shared by the authored servers that take uncertain_root
  tenant.json                         the profile's saved tenant ID, written by setup, auth login and tenant set, and read by the CLI
  _operations/                        the operations corpus, installed by setup from npm, with the install record .spotultra-install.json
```

Before it writes to a spool folder, `src/data/spool-directory.ts` checks the folder, its parent, the folder above the parent and the folder's identity marker. On every platform each of those folders must be a real folder, not a link or junction, and the marker must be a regular file whose content matches the folder's device and inode. On Unix it also checks that the folder, its parent and the marker belong to the current user and have exactly the private modes in `config/configuration/files.json` (`0700` and `0600`); otherwise spooling is refused and long values stay in memory. Windows has no permission bits (Node reports `0666` for every writable path), so on `win32` (`spool.windows_platform` in `config/data/spool.json`) the mode checks are skipped. Node gives no process user ID there (`process.getuid` is undefined), so the owner checks are skipped too, and only the structure is checked. SpotUltra sets no ACL on the spool: it inherits the access of the data home. Endpoint files are private on every platform. On Unix they are written with the same private modes. On Windows, `src/data/user-access.ts` writes the file inside a new staging folder that `icacls` has already limited to the current user's SID (from `whoami`), then gives the file its own protected ACL for that SID only and moves it into place, so the key is never written where others can read it. If the file cannot be made private, no key is written and the direct endpoint does not open (`data_access_unprotected`, settings in `config/data/user-access.json`); the gateway still works. Spooled text can include credential values, so whoever chooses the data home is responsible for who else can read it. A folder under the user's profile is private by default; a data home on another drive or a shared path may be readable by other users.

Composition passes each authored server the folders and credential functions its own configuration names (`takes` in its `config/server/identity.json`), and only when `spotultra-data` is configured and present. It passes `api-operations` its `user_root` (`user/servers/api-operations`), `uncertain_root` (`runs`), `downloads_root` (`downloads`), `runs_root` (`runs/api-operations`), `files_root` (`files`, named by `data.files_directory` in `runtime.json` and created by setup) and `spool_root` (`spool/<pid>`, named by `data.spool_directory`; a package takes it by naming `authored_composition.spool_root` in `takes`). Composition also passes such a package `spool_registry`: a check against the spool scope of the call being served, since a string stands for a spooled text only inside the call whose ingress wrote it, a record of the files a compose claims into that scope, and the ceiling `stdio.spool.check_max_bytes` up to which a check reads a spooled text back. For an upstream that does not take `spool_root`, composition puts the content back before the call. For one that does, it puts the content back everywhere except in the argument member that the tool names as `spooled_member` in its `tools.json`. It passes the CLI server its `uncertain_root` (`runs`), `catalog_root` (`catalog`, named by `data.catalog_directory`) and `downloads_root` (`downloads/cli`, its own folder, named by its key), and of the credential functions only `acquire` and `granted`. The CLI server reads from the catalog only a subject's payload folder, named in `deploy_item`'s `payload`, and streams its files from disk; a step's small request travels in its arguments. It writes its answers only under `downloads/cli`; `server-core` keeps its uncertain-write record under `runs/.write-outcomes/`. Composition opens a direct endpoint for each enabled server whose key `direct_host.servers` in `runtime.json` names, when `spotultra-data` is ready, and writes its file under `endpoints/<server key>/` (`data.endpoints_directory`). An `authored_servers` entry with `gateway: false` is hosted, and gets its direct endpoint if `direct_host.servers` names it, but has no gateway definition. `direct_host` also owns the file's extension, and `config/data/process.json` owns the error code of a process that has ended; the hosting configuration owns the refusals' codes, messages and statuses. A file reference in a request is resolved inside `files_root` only; the corpus, the user folder, the downloads and the data folder itself are refused. The status tool reports the folder as `files_to_send`, the name every shipped text uses. `api-operations` knows only whether it received a downloads root; it does not assume a transport. No response data is written anywhere else. The state home holds `profile.json`, `data-location.json`, the authentication metadata under `auth/`, and the CLI registration receipts under `cli-discovery/`. See [API operations](../api-operations.md).

Plans are computed on demand from goal, answers, and corpus value sources. Once a run starts, its plan and progress live in a bounded, account-scoped store in the authored server process, and `api-operations` also writes the run's progress to `runs/api-operations/<run id>/`; a run's folder is removed when the run expires or is dropped, and at start for runs whose time has passed. Restarting the server clears the store; a run is read back from its folder by the first call that names it. Saved operation responses stay in `downloads/`.

Future Azure container hosting must read the corpus and read/write user/runtime content from Azure Storage through matching storage semantics. PostgreSQL is excluded. Local container disk is not planned as authoritative hosted state. Hosted owner namespaces must derive from verified caller authority.

The optional directory lookup has one owner for each of its values. `config/setup/permissions.json` owns the Microsoft Graph permissions and which kind (`users`, `groups`, `service_principals`) each belongs to, under `optional` of the `graph` API; an API with `optional` is left out of the counts of permissions every app gets. `runtime.json` owns the optional sign-in resource (`authentication.resources.graph`, `optional: true`), its audience (`sign_in_scopes`), and the `directory_lookup` settings: which resource and permission list it uses, the command-line value that clears it, and the status sentences. The user's choice is `authentication.directory_lookup` in the profile. The scopes Microsoft returned for an optional resource at the last sign-in are runtime state: the authentication package writes them beside the account selection (`cache.grants_file`), keyed to that account, and status and the planner read them without calling Microsoft. In `api-operations`, the provider table (`server-core`'s `config/execution/settings.json`) owns the plane, origin and `optional` flag of `microsoft-graph`; the application tells it what is recorded for an optional resource through the credential port (`optional`), and it decides per operation from the scopes the operation's evidence card documents.

The SQL token fill has one owner for each of its values. The corpus owns which request fields take the token and the conditions that go with each (`credential_input.sql_token` in the contracts). `server-core` owns the marker, the placeholder and the form and preview texts (`config/requests/sql-token.json`), the grammar keys and the template's token string (`config/contracts/grammar.json`, `keys.json`), and the sign-in resource the token comes from, the token's form and the reply texts (`config/execution/sql-token.json`). The application owns the `sql` resource itself (`runtime.json`) and passes its token through the credential port.

The refusal of a secret given as a value also has one owner for each value. The corpus owns which inputs take a secret (`sensitivity` in the contracts). `server-core` owns the rest: the reason, the message, the guidance's instruction and address, the up-front notice's instruction, conditions and view mark, and the reply's member names (`config/requests/secrets.json`), and the violation code `secret_refused` (`config/requests/violations.json`). The notice reuses the guidance's address; nothing else holds it. `api-operations`' planner gives the same reason, violation and guidance through `server-core`'s public `secretGiven` and `secretGuidance`, and the same notice through `secretInputs` and `secretInputsNotice`.

Definitions refer to resource IDs, not credentials. Tracked resources must not contain credential values. Account selection, tokens, execution results, caches, and other runtime state remain outside installed resources and source-controlled reference data. The authentication package uses Keychain on macOS and current-user DPAPI on Windows, with no plaintext fallback. User profile and selected-account metadata contain configuration identifiers but no tokens.

## Distribution boundary

The application artifact must include its required implementation, shipped configuration, and registry data. Authored server configuration is compiled into the bundle. The reference corpus is not part of the artifact; it is supplied through the configured corpus root.

Resource loading must work from the installed artifact without depending on a developer's checkout path or the client's current working directory. Source implements validated behavior; maintained inputs describe settings and capabilities without becoming an executable extension mechanism.
