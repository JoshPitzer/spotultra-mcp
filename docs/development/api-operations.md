# API operations server

`spotultra/api-operations` (package `@spotultra/server-api-operations`) interprets the Fabric, Power BI and OneLake reference corpus directly. It is reached through the `spotultra_gateway` broker like any other upstream. The corpus is the only operation format; there are no custom definitions, authored chains or import pipeline. Multi-operation chains are computed from the corpus's value sources ([0008](../decisions/0008-planned-operation-chains.md)).

## Corpus root

The corpus is external and read as-is. Its root is the folder that contains `index.json`, with `routing-index.json`, `value-source-rules.json`, `enum/` and one folder per plane beside it. The application resolves the root in this order ([0009](../decisions/0009-corpus-installed-from-git.md)):

1. `--corpus-root <directory>` on the command line;
2. the `SPOTULTRA_CORPUS_ROOT` environment variable;
3. `"corpus_root"` in the user profile;
4. the installed corpus, `spotultra-data/_operations`, which setup populates from the corpus's git repository.

An explicit root (1 to 3) that does not exist fails selection with `corpus_root_missing`, naming the root and where it was given; the installed corpus is never used in its place. With no explicit root and nothing installed, selection fails with `corpus_root_unconfigured`, telling the client to run setup. In both cases gateway startup, offline discovery and other upstreams are unaffected. A root that exists but cannot be read fails selection with `authored_server_unavailable`; when `index.json` or `routing-index.json` is missing, unreadable or not valid JSON, the message names that file and `details` carries `cause: operation_corpus_unreadable` and the configured `corpus_root`. `private_host_unavailable` is reserved for a failure to host the server on loopback.

## Installing the corpus

`npx spotultra-mcp setup --data-home <path>` installs the corpus into `spotultra-data/_operations` from its git repository, taken from `--corpus-repository`, `SPOTULTRA_CORPUS_REPOSITORY`, `"corpus_repository"` in the profile, or the shipped default in `config/runtime.json` (`corpus.repository`, `https://github.com/JoshPitzer/spotultra-mcp-corpus.git`). A plain setup with only the data location therefore installs from that repository; the flag, the environment variable and the profile entry override it. `--corpus-ref` chooses a branch, tag or commit; the default is the repository's default branch.

- **First install.** git clones without checking out into a hidden folder inside `spotultra-data`, checks out `index.json`, reads the planes it lists, and checks out only the corpus content: `index.json`, `routing-index.json`, `value-source-rules.json`, `enum/` and those plane folders. The repository's tooling, docs and README are never checked out. The copy is validated with the same reader the server uses (an unreadable index, or missing value sources, refuses it); only then is it renamed to `_operations`. A repository with no commits is refused as `corpus_empty`, and one whose `index.json` cannot be read as `corpus_invalid`. Any failure removes the hidden folder and changes nothing.
- **Later runs** leave an installed corpus as it is. `--update-corpus` fetches and moves to the ref recorded at install (a branch moves to its tip; a tag or commit stays) or to a new `--corpus-ref`, checks out the new content, validates it, and returns to the previous commit if it fails. Without an explicit repository it follows the repository the corpus was installed from; an explicit `--corpus-repository`, environment value or profile entry that differs is refused as another origin. The origin is read as recorded in the clone's git configuration, so a user's `url.<base>.insteadOf` rewrite (for example https to SSH) does not make it look foreign. It refuses, naming what it found, when the folder has local changes, local commits, another origin, or is not a git working tree; nothing is ever reset, stashed or discarded.
- **When the corpus cannot be installed.** Setup still completes `spotultra-data`, prints its full report with `corpus.state` `failed`, and exits with code 1; an installed corpus stays in use. `corpus.error.code` is `corpus_git_unavailable` (no git, including macOS's git stub without the Command Line Tools), `corpus_retrieve_failed` or, on update, `corpus_fetch_failed` (with `reason` `access`, `network`, `timeout` or `other`, and git's own output in `git_output`), `corpus_empty`, `corpus_invalid`, `corpus_ref_unknown` or `corpus_git_failed`. The message says why in plain words and gives the setup command to run again. The git output patterns behind `reason` are `corpus.failure_output`.
- git runs without a shell, with argument arrays, `--` before the repository, the timeout in `corpus.timeout_ms`, and the environment in `corpus.git_environment`, so it never prompts: no terminal prompts, an empty `GIT_ASKPASS` (which also bypasses `core.askPass` and `SSH_ASKPASS`), no Git Credential Manager dialog, no ssh askpass, and C-locale messages. Credentials already stored for git, for example in the macOS keychain, are still used.

## Keeping the corpus current

The corpus changes only on request, through two commands the client agent runs; the server never contacts the repository by itself, and `status` stays local.

- **Finding out.** `npx spotultra-mcp corpus check` fetches from the installed corpus's origin into `spotultra-data/_operations`. A fetch moves only git's remote-tracking refs, never the files the server reads. It records the time in the clone's git configuration (`corpus.checked_config_key`) and reports `up_to_date` or `update_available`, with the installed and available commits and a preview: operations added, removed and changed. `applicable` is `false`, with `blocked_by`, when the installed copy has local changes or local commits. Setup records a check time at install too.
- **Status.** `status` and `spotultra_status` compare the installed commit with what the last check fetched, from local refs only, and report `corpus.update`: `last_checked`, `available_commit`, `update_available` and `check_due` (no check within `corpus.check_interval_ms`, a week). `corpus.next_step` says to run `corpus check` when a check is due, and to tell the user and run `corpus update` once they agree when the last check found an update. An available update never makes the MCP non-operational.
- **Applying.** `npx spotultra-mcp corpus update` uses the recorded data location and runs the same update as `setup --update-corpus`: it refuses local changes, local commits and an unmanaged folder; fetches; checks out; validates; and returns to the previous commit if validation fails. The result gives `previous` and `commit`, `changes` (counts, up to `corpus.max_listed_changes` example operation IDs per kind), and a message that tells the agent to tell the user what changed and that the MCP client must be restarted. A first install applies the same schema check.
- **Exit codes.** `corpus check` exits 0 for `up_to_date` and `update_available`; both commands exit 1 for a failure, `not_installed` (the message gives the setup command) or `not_managed` (the corpus in use comes from an explicit `--corpus-root`, environment variable or profile, which setup does not manage).

Status (`npx spotultra-mcp status` and the `spotultra_status` tool) reports `corpus`: `state` (`ready`, `missing`, `plans_unavailable`, `invalid` or `git_unavailable`; `plans_unavailable` means the operations work one at a time and plans do not, because this build cannot read the corpus's value sources, and `invalid` means the corpus cannot be read at all; for both, `next_step` says what works, names `corpus check` and `corpus update`, and says what it means when the last check found nothing newer), `root`, `source`, and for an installed corpus `repository`, `ref`, `commit`, `commit_date`, `local_changes` and `update`, read locally with no fetch; plus `value_sources` and `next_step`. For a missing corpus, `next_step` names the setup command with the data location and the repository it installs from. The MCP client must be restarted after an install or update.

## Retired operations

An operation Microsoft has withdrawn stays in the corpus, marked `retired` on its `index.json` entry with `removed_on`, `evidence` and either `replaced_by` (operations to use instead, each with an optional `when`) or `no_replacement` (with a `reason`) ([0010](../decisions/0010-retired-operations.md)).

- **Found, not callable.** `operation_search` returns it after the live operations, marked `retired` with the replacements' IDs, names and summaries and a one-sentence `message`. `operation_describe` returns only that. Form, compose, send, call and plan refuse it with `operation_retired`, whose message names the replacement and whose details carry the record. A plan that would look a value up through a retired operation is refused the same way.
- **Counted apart.** `operation_hierarchy` counts retired operations as `retired_count` and lists only live actions. The value-source layer skips them. The `corpus check` and `corpus update` previews count newly retired operations separately from changed ones.
- **Validated.** The record's shape is closed (`server-core`'s `config/catalog/retired.json`). A replacement must exist, must not be retired and must not be the operation itself. A malformed record fails catalog build, so an install or update with it is refused and the user keeps the corpus they had.
- **No version gate.** Stubs are published at index `1.0` and value sources `2.7`. A build without this support does not refuse them: it lists them, their cards say they are retired, and forming or planning them fails, but it could still call one ([0010](../decisions/0010-retired-operations.md)).

## Data setup

```sh
npm run build
npx spotultra-mcp setup --data-home <path>
```

The user chooses where the `spotultra-data` directory lives. Setup takes the location from `--data-home` or `SPOTULTRA_DATA_HOME` and returns `data_home_required` when neither is set. It creates `spotultra-data` inside `<path>` or uses `<path>` itself when it is already named `spotultra-data`. Setup creates any missing `user/servers/<server>` folder of each authored server, `downloads/`, `files/` and `catalog/` (the Spotultra CLI's catalog, left empty: [0026](../decisions/0026-cli-server.md)), writes `tenant.json` with the profile's saved tenant when the profile holds one, and records the resolved real path in `data-location.json` in the state home. A launch resolves the location from `--data-home`, then `SPOTULTRA_DATA_HOME`, then the saved value. Running setup with another path provisions the new directory, updates the record, and leaves the old directory in place. `npx spotultra-mcp status` shows the current location. See [local setup](local-setup.md#data-directory).

`user/servers/api-operations` may hold `credential-bindings.json`, which maps credential binding names to environment variables.

A request field whose contract declares `credential_input.sql_token` takes the signed-in user's Azure SQL access token, which the server fills in itself ([0025](../decisions/0025-sql-token-fill.md)). The client gives the marker the form names (`credential_input.sql_token.marker`, also `answer_forms.sql_token` in a plan) and nothing else: composition sets the declared `sets` values (refusing different stated ones), refuses a stated `absent` member, places a fixed placeholder in the wire body and a redaction in the preview, and refuses a body that holds the placeholder elsewhere (`sql_token_refused`, `credential_refused`). A plan refuses an answer whose value holds the placeholder (`answer_form_invalid` with a `sql_token_placeholder` violation), without repeating the value. At send, the transport, on the delegated lane only, acquires the `sql` token, checks its form and size, and replaces the placeholders. A Microsoft error to a filled request is read whole, scrubbed of the token (body and headers) and returned as `sql_token_service_refused` with `request_attempted: true` and Microsoft's `http_status`, `error_code`, `error_message` and `error_text` as for any Microsoft error; an error body that is not text is returned as its HTTP status only. A successful reply is read whole and scrubbed of the token. Lifecycle follow-ups carry no fill.

Every `spotultra_gateway` request, including offline server discovery, requires a ready `spotultra-data` directory. When the location is missing or unconfigured, the gateway returns `data_folder_required`. `spotultra_status` reports the current state and the setup step to take.

## File downloads

The body of every final answer is saved under `spotultra-data/downloads`, whatever its kind: a JSON, XML or text answer is written there before it is read against the contract, each page of a paged read as `page-<n>.json` in a folder of its own, and the result's `download` gives the path. A body that comes for a status whose contract variant declares none is saved the same way, and its file is given under `undeclared_body` (see below). The tool descriptions, the instructions and the status text say so. The files stay until the user removes them.

An operation whose contract response variant has a binary root returns a file. The operation executor streams the body, without buffering and with no size limit, to an ordinary file at `spotultra-data/downloads/<plane-directory>/<number>/<filename>` and returns:

```json
{ "download": { "path": "/Users/me/Documents/spotultra-data/downloads/power-bi/289/dax-query.arrow", "filename": "dax-query.arrow", "media_type": "application/vnd.apache.arrow.stream", "sha256": "…", "bytes": 52428800 } }
```

The client must tell the user where the file was saved. The client is never asked for, and cannot supply, a destination.

- Filename: the response's `Content-Disposition` filename when the service sends one, otherwise the contract's declared logical filename, otherwise `response.bin`. It is reduced to one safe path segment: `/`, `\` and control characters become `_`, and leading dots and spaces are removed (`../../etc/passwd` becomes `_.._etc_passwd`).
- An existing file is never overwritten: a collision gets a short random suffix before the extension (`dax-query-3f9a1c.arrow`).
- The body is written to a hidden `.<random>.partial` file in the same folder and renamed into place when the stream ends. A failed stream (`download_incomplete`), a write failure (`download_write_failed`) or a cancellation (`operation_cancelled`) removes the partial file.
- No time limit applies to a download or to any other request to the tenant: it ends when the tenant answers, when the caller cancels or when the application shuts down ([0027](../decisions/0027-time-limits-removed.md)). Error statuses still produce `api_error_response`, and a wire policy's `response_media_types` list is still enforced. The Fabric long-running result fetch downloads through the same path.
- When the application supplied no downloads root, an operation that can return a file is refused with `download_folder_unconfigured` at compose, at a direct send and at an `lro_operation_id` continuation, before any request is sent. The refusal message tells the client agent to set `spotultra-data` up itself: ask the user only where the folder should live, run `npx spotultra-mcp setup --data-home <path>` in the repository folder, and have the MCP client restarted, the same wording the gateway uses in its instructions and search entry.

`operation_form` lists the statuses that return a file under `file_downloads`.

## A response read against its contract

A response body is read member by member against the contract's response variant for its status. A member the contract does not declare is left out. A declared member must hold a value of its declared type, and a response that does not is refused with `response_contract_violation`, naming the member (`diagnostic.path`); nothing of the body is returned. Every `response_contract_violation` carries a `diagnostic`: a status the contract does not declare has `constraint` `declared_response_status`, `path` `response` and the status as `observed`.

A variant that declares no body treats a body the service sends as it treats an undeclared member: the body is set aside and the call completes. This holds wherever the reply is read from such a variant: a terminal answer, a long-running operation's result, and an accepted answer that cannot be followed. A terminal or `accepted_untrackable` answer is streamed to its file, so any media type is kept; a 202 whose reconciliation read cannot be followed was read in memory, and a body there that is not JSON or XML is still reported as `api_response_invalid`, as an applied write (below). The body is saved under `spotultra-data/downloads/<plane-directory>/<number>/` like any other answer (named by `Content-Disposition`, else `response.json`, `response.xml` or `response.txt` by media type, else `response.bin`), and an empty body saves nothing. The reply's `response.projection_outcome` is `body_set_aside`, `response.data` is `null`, and `undeclared_body` holds `note` (that the contract declares no body for that status and one came, with its media type and size; `undeclared_body` of `server-core`'s `config/execution/results.json`), `media_type`, `bytes` and the saved file as `download`. No `result` handle is issued for it. A planned run gets the saved body as before when it is JSON.

A contract can state that the service also writes a member in another form, and the member is then read in either form and returned as its declared type:

- `coercion: canonical_base10_integer_string` on an `integer`: a string holding a base-10 integer.
- `coercion: canonical_boolean_string` on a `boolean`: a string holding one of the texts in `boolean_strings` of `server-core`'s `config/responses/projection.json` (`true`, `false`).
- `aliases` on any member: other names the member is read under.

A string that is not one of those forms is refused like any other mismatch. The contract loader refuses a `coercion` on a member of another type.

### A write Microsoft answered with a success status

`successful_write_response` is `true` only when a write operation's own request got a 2xx answer, or when a later call that follows a write's accepted long-running operation (`lro_operation_id`, `resume_token`, or a run's resume) cannot build its reply from the result it read; a read sent with `POST` never sets it. Whatever fails after that answer (a body that breaks the contract, a body that cannot be read or saved, a status the contract does not declare, a cancellation while saving) does not make the write uncertain. The reply keeps the error `code` and adds `http_status`, the lifecycle outcome when one was reached (`outcome`, `complete`, `stop_reason` and the rest), the `diagnostic`, the saved body as `download`, and as `message` `applied_message` of `server-core`'s `config/execution/invoke.json`: the write was applied, a 202 means accepted and under way, read the current state and do not send it again. No uncertain-write record is kept for it, so the same request can be composed again; the reply tells the client not to send it. A planned run counts such a write as `completed` (as `accepted` for a 202), with the error kept on its step. When the error message is otherwise empty, the API operations server fills it with `refused` of its `config/server/errors.json`, which names `requests_attempted`, `successful_write_response` and `outcome_uncertain`.

## Operation identity

An operation is identified by its corpus location `<plane-directory>/<number>`, for example `power-bi/164`. There are no other operation identifiers.

## Tools

The authored server registers ten tools. Discover, describe, and call them through `spotultra_gateway`.

| Tool | Purpose |
| --- | --- |
| `operation_search` | Search the corpus by text, provider, domain, area, method, path template or effect. Offline. |
| `operation_hierarchy` | Browse provider, domain and area categories with counts. Offline. |
| `operation_describe` | Summary, contract, documents, identity requirements and `operation_sha256`. Offline. |
| `operation_form` | Input slots, fixed and application-owned fields, enums, wire policies, response choices and file-download statuses. Offline. |
| `operation_compose` | Build an exact request from slot-keyed input and return an account-bound, single-use digest for review. Sends nothing. |
| `operation_send` | Send a composed request once by its digest; a read may instead be sent with `id`, `operation_sha256` and `input`. Also follows a `resume_token` or `lro_operation_id` with declared follow-up reads. |
| `operation_call` | Execute one read directly. Writes are refused with `compose_required`. |
| `operation_result` | Read a saved response by its account-scoped `result` handle. Select fields, filter, search, or page through held records locally. |
| `operation_plan` | Compute a plan from the goal, answers, and corpus value sources. Return its steps, input bindings, questions, blocked inputs, and `plan_sha256`. Offline. |
| `operation_run` | Recompute and start a runnable plan using its goal, answers, and `plan_sha256`. Use `run_id` to answer questions, confirm or discard pending writes, continue, or read held results. |

The current role of `capability-gaps.json` is corpus validation and status reporting. `spotultra_status` reports the file's state, and `operation_search` includes `capability_gaps_unavailable` if validation fails. [Decision 0016](../decisions/0016-capability-gaps.md) records the earlier design for using gap records in search and planning.

### Choosing the members to return

`select` on `operation_call`, `operation_send`, `operation_compose`, `operation_result` and `operation_run` names members of the response. One rule resolves a name (`server-core`'s `src/shared/select.ts`), tried in this order: the full address (`response:value[].displayName`); the name within the response (`value[].displayName`); the name within a record of a list the response holds, the outermost list first (`displayName`). A name that stands for an object or a list selects every member under it.

A name that resolves to nothing is refused before any request is sent: a single call answers `path_not_selectable` with `not_selectable`, the first `select_refused.max_listed` selectable addresses and their total (`server-core`'s `config/execution/projection.json`); a run answers `run_select_invalid` when it is started, naming what its goals return. In a run a name applies to each goal that returns it.

`match` on a single call looks at every record of each page it reads: a page that was read is never cut at `lifecycle.max_items`; the limit stops the read between pages.

### A read repeated over a set

A read goal that runs once for each record of a set (the items of every workspace) keeps each parent's records. The report gives, under each item, `reads` with that parent's `total`, `list_complete` and records, and under `result` the total over all parents, how many parents were read and how many records are listed; `max_items` is the number of records listed over all parents. `read {"step": "<goal>", "offset": n}` pages through all of them, each with its `parent`.

When the read has a condition on its own records, every parent is read before anything is concluded. A parent with no matching record has a total of 0. "No records satisfy the stated conditions" is concluded once, after the last parent, with the values the parents hold (as a note of a completed run when the plan only reads); the excluded values a condition names are checked against all parents together.

### A condition on a member the list does not return

When the member a condition is on holds no value in any record that was read, the run stops with `member_not_returned`: the list does not return that member, so the condition could not be checked. It is never reported as "no records satisfy the stated conditions". The rule is the same for a set, for a read's condition on its own records and for a condition on a child list (in both its `where` and its `none` form). `stop.facts` holds `list`, `members_not_returned` and `records_read`.

### The forms an input takes

Where the corpus lists the forms an input takes (`accepts`, for example a user's sign-in name or a Microsoft Entra object ID), a value that has the shape of none of them is refused when the plan is made, naming the forms and when each applies. The shapes are `accepted_forms` in `config/planning/formats.json`, by the corpus's form name; an input one of whose forms has no shape there is not checked. Which form goes with which kind of principal is stated by the corpus in words only, so a value in the wrong one of the listed forms is not refused.

### What a report says about records

A condition that names a record of another list is read back with that record's name and ID (`folderId is Archive (ID …)`), also when the record was chosen from candidates. When a list read under a record fails for one record, the stop names the list, the record and its ID (`stop.facts.list`, `stop.facts.parent`).

A step's `names` lists records by the confirmation's naming rule; records that have no name are counted in `no_name_count` and given in `no_name` with the field their text came from (`named_by`), as targets are.

A run whose plan holds no write is worded as a read: its stop and notes never say that nothing was sent or that a step was not sent (`read_wording` in `config/runs/texts.json` pairs each phrase with its wording for a read). In such a plan a condition that no record meets is an answer, not a stop: the run ends `completed`, `result.total` is 0, and the sentence that a plan with a write gives as its `empty_set` stop, with the values the list holds for the field, is a note. This holds for a read's condition on its own records, for a read repeated over a set, and for an empty set of parents. A plan with a write goal still stops with `empty_set` before anything is sent.

### Values the person states

A value with allowed values is taken when it stands in the person's words, and a name the corpus gives that value stands for it: with `User` named "person" and "people", the answer `User` is taken when the person said "people". Nothing else about the stated-value rule changes; plural forms and yes or no for true and false are not read.

### Refusals

A 401 or 403 carries the scopes Microsoft documents for the operation (`required_scopes`). The hint that a permission is missing is given only when Microsoft's error code names a permission (`permission_code` in `server-core`'s `config/execution/service-errors.json`) or the answer gives no code; for any other code the hint says Microsoft's reason is not about permissions. A call to the Microsoft Entra directory while the optional directory lookup is not enabled is refused before anything is sent with `directory_lookup_not_enabled` and a `reason` that points to `spotultra_status`.

### Writes in stages

A plan whose later write takes a value an earlier write returns is sent in stages. Before the first confirmation is offered, every later write of the same record is composed with what the plan holds and a stand-in for each value still to come (`stand_ins` in `config/planning/runtime.json`: a fixed text, a zero GUID for an ID, the first allowed value, the lower bound of a number). A later request that cannot be composed stops the run with `compose_refused` before anything is sent, naming the later operation, the earlier one and the input; a refusal that concerns only a stood-in value is ignored. A value the plan proposes from an earlier step is never proposed for an optional member that lies under a choice nobody opened, since filling it would make the choice's own inputs required. A lookup that needs a value an earlier write returns waits for it, also where it probes a record outside its list.

### Lists of records

A question for an input that takes several records offers `each`. Each element holds `match`, `id` or `token`, and takes `from` and `said` from the answer when it has none. One record named with `match`, `id` or `token` for a plain list input is that list's single element.

### Server-managed write preconditions

A write whose contract declares `concurrency` (kind `etag`) gets its precondition from the server, never from the caller. The compose review shows the declaration as `server_managed_concurrency`. Just before the write is sent, `operation_send` (and a run's step) composes the read the declaration names (`read.plane`, `read.spotultra_id`, with `read.bindings` taking the write's own inputs), sends it, and takes the ETag from the response header or body member the declaration names. That value is set on the write exactly as received, quotes and a weak `W/` prefix included, in the header or body member `apply` names (`If-Match` in the corpus) (`server-core`'s `src/lifecycle/concurrency.ts`). The read can be of one member of a collection, of the collection the write replaces in bulk, or of the same path as the write.

Nothing is written when:

- the read is not answered by a terminal 2xx variant its contract declares, nor by an absent variant (`precondition_read_refused`). A 404 that carries none of the absent variant's codes, or comes with no body, refuses;
- the response has no ETag at the named place, or one over the token bound (`etag_unavailable`);
- the caller set the header itself (`etag_override_refused`).

A read whose resource may not exist yet (the read before a create-or-update) can declare a variant `{"status": 404, "lifecycle": {"kind": "absent", "error_codes": [...]}}` ([0031](../decisions/0031-absent-read-in-a-write-precondition.md)). When the read answers that status and one of the listed codes is among the codes the error body carries (the top-level code and the codes of `moreDetails` or `error.details`, `code_paths` and `detail_codes` in `server-core`'s `config/execution/service-errors.json`), the write is sent without `If-Match`. A code that several kinds of absence share (Fabric's `EntityNotFound` for a missing role and a missing item) matches all of them, so the contract lists the codes that name the resource the write creates. The absent variant is used only here: a plain call of the read answered by it is still `api_error_response`, and `describe` does not list it.

The `operation_send` reply records the precondition beside `plane`, `id` and `http_status`; a run carries it in a step's `result` document when it builds one. Its `precondition` member holds `applied: true`, the `etag` sent and the `plane` and `id` of the read it came from, or, when the read found nothing, `applied: false`, the read's `http_status`, the listed `error_code` it carried and the read's `plane` and `id` (the member names are `precondition` in `server-core`'s `config/execution/results.json`). A write without a declaration has no such member.

### Waiting for an operation to end

`operation_send` follows an accepted request with the reads its contract declares: the Fabric operation status and result for a long-running operation, or the linked read of a write that is followed by another operation's read. It stops when the operation ends, pausing between reads as the service asks; no time or count of polls ends the wait ([0027](../decisions/0027-time-limits-removed.md)), and the caller's cancellation still does. A later page that Microsoft throttles is waited for as long as it asks and read again, however many times. A reply that is still `in_progress` (with `wait_for_completion: false`, or after a single check) carries what is needed to ask again: `operation_id` for `lro_operation_id`, or a `resume_token`.

`wait_for_completion: false` means do not wait, on every path:

| Sent with | What happens | `stop_reason` while not ended |
| --- | --- | --- |
| a digest, or `id` with `input` | The reply is given as soon as the service has accepted the request. No follow-up read is made. | `accepted_deferred` |
| `resume_token` or `lro_operation_id` | Exactly one status read is made at once, with no pause before it. The reply is what that read shows: completed (a long-running operation's result is fetched in the same call), failed, or still `in_progress` with a new `resume_token` where one is used. | `checked_once` |

With the flag absent or `true`, both paths read until the operation ends or a limit stops them. The flag changes nothing for an operation that is complete in its first response. A run has no such flag: it follows each step to the limits and holds a step that has not ended.

### Limits in the tool schemas

A tool's advertised input schema states the range of every bounded input, and the number comes from the configuration that owns the limit, never from the schema file. In `config/tools.json` a schema keyword whose value is `{ "$limit": "<owner>.<name>" }` (`limit_reference` and `owner_separator` in `config/server/schema.json`) is replaced by that number when the server registers its tools (`src/server/schemas.ts`); a name no owner holds stops the server from starting. The owners are `catalog` (`server-core`'s `config/catalog/limits.json`), `projection` (`limits.projection` in `server-core`'s `config/execution/settings.json`) and `planning` (`config/planning/limits.json`).

| Input | Tools | Range |
| --- | --- | --- |
| `limit` | `operation_search` | 1 to `catalog.max_page_size` |
| `max_items` | `operation_call`, `operation_send`, `operation_compose`, `operation_result` | `projection.minMaxItems` to `projection.maxMaxItems` |
| `max_bytes` | the same four | `projection.minMaxBytes` to `projection.maxMaxBytes` |
| `select` | the same four | at most `projection.maxSelectPaths` paths of at most `projection.maxPathBytes` each (the schema counts characters, the handler bytes) |
| `goal.operations` | `operation_plan`, `operation_run` | at most `planning.max_goal_operations` |
| `said` | `operation_plan`, `operation_run` | at most `planning.max_said_bytes` |

`operation_run` states no range for `max_items`, `max_bytes` and `select`: a run applies them step by step, and a list read by the run takes any value while a single record read takes the range above. `read.limit` of a run is cut to `read_max_limit` (`config/runs/limits.json`) and not refused.

## Value sources

A corpus publishes, per operation, `operation-contract/operation-contract-value-source.json`, and once, beside `index.json`, `value-source-rules.json`. Together they give every input of every operation one kind (`identity`, `fixed_values`, `person`, `same_record`, `option`, `runtime` or `gap`) and, where the kind needs one, one source. The server reads them as-is when it is selected and validates them against the shape in `server-core`'s `config/sources/shape.json`:

- no rules file: value sources are unavailable, with the reason; every other tool works;
- a rules file with a shape the server does not understand: unavailable, naming the file and the JSON path;
- a per-operation file that is missing or has an unknown shape: the layer is degraded, and only that operation cannot be planned;
- a per-operation file with a choice whose `scope` disagrees with its contract's (below): only that operation's value source is unavailable, found when the operation is planned or its form is read; the layer's status does not count it.

A `choice` holds `at`, `choose`, `applies`, `selected_by`, `branches` and `basis`, and may hold `reason` and `scope`. A choice whose discriminator the contract scopes to branches of an enclosing one ([0028](../decisions/0028-scoped-discriminators.md)) states the same scope: `scope: { member, values }`, where `member` is the enclosing choice's selector in the address form of `selected_by.member` (`body:connectivityType`, `body:configuration.type`) and `values` is a non-empty list of distinct, non-blank strings, the selector's values under which the choice applies (`choice_scope` in `shape.json`, with the `distinct` list type and the `non_blank` pattern). The planner decides from the contract's scope and checks the file against it: the contract's discriminator at `selected_by.member` has a scope exactly when the choice has one, `member` is the contract scope's `path` addressed in the body, and the values are the same. A choice that disagrees, one stated on only one side included, makes that operation's value source unavailable as a malformed file does, with a reason that names the choice and both scopes (`scope_disagrees` in `config/planning/errors.json`): `operation_form` and `operation_describe` return `value_sources` unavailable with `value_source_unavailable`, a plan with the operation as a goal is refused with `value_source_unavailable`, and an input it would supply is blocked.

`operation_form` and `operation_describe` add `value_sources` with the operation's records, lists and choices (each choice with its `applies` and, where it has one, its `scope`), or `{ status: "unavailable", code, reason }`. When value sources are available, the form leaves out the superseded value-directory `instructions`; when they are not, it keeps them. A credential input is the exception: its value-directory instruction always stays on its slot as `credential_input.instruction`, beside the server's general `credential_input.accepts`, and the plan's question for that input repeats it as `answer_forms.credential_instruction`, because the value-source layer states nothing about what a credential input takes. The inputs in the same object as a credential input (not the body root) keep their instruction too, as the slot's `instruction`, on the plan's `optional` entry and in a plan question's `answer_forms.instruction`, because the value they must take can depend on the credential value; today that is the other `credentialDetails` members of `power-bi/124` and `127`. A refused credential value is `credential_refused` when it cannot be a binding name and `credential_binding_unavailable` when it is a binding name that does not resolve, each with a `credential_refused` violation; the plan refuses the answer with `answer_form_invalid` and names the same violation in `details.violations`.

## Planned chains

`operation_plan` takes `goal { operations, need: { said } }` and `answers` keyed by the refs the plan returns. `operations` is the operation that achieves the outcome, or several in the order they run for each record. The plan starts from the goal operations and follows each identity input to the one list that supplies it, binding that list's inputs as its context states, and so on to the root. It returns the steps in order, every input with its state and binding, questions (each with why it is needed and the answer forms it accepts), and blocked inputs. It is runnable when nothing is open or blocked. A plan that writes needs the person's stated reason.

A choice whose discriminator the contract scopes to branches of an enclosing one ([0028](../decisions/0028-scoped-discriminators.md)) is decided after the enclosing one. Under a branch in its scope it is asked as any choice, and a choice with `applies: "when-present"` stays unopened until its selector or one of its members is given: its selector is asked as the plain value the enclosing branch requires, and its members are `not_chosen` until then. Under another branch it asks for nothing, its members the enclosing branch does not take are `not_chosen` and an answer for them or for the choice is refused; while the enclosing one is not chosen its members are `awaiting_choice`.

Answers carry `from`. An answer `from: "person"` must include `said`; `from: "client"` is accepted only for options; `from: "run"` is for tokens a run issued. Names, ids, existing values, fixed-value words and `external:*` gap values must appear in `said`; the bound of a date or number condition is a free value and need not. An identity is answered with `match` (member-value pairs on the members the question offers: the source's `match_on`, which holds the name and every other text member one record can be named by, nested ones by their dotted name, and its `select_by` members, offered as `narrow_by`), `id`, `token`, `set` (`"all"` or `{ where }` on the list's conditions; a `where` entry is one value; for a condition whose `compare` is `identity`, `fixed_values` or `value` also `{"any_of": [...]}` (equals one of the values) or `{"none_of": [...]}` (equals none of them, a record without the member included; inside an array, no element has any of them), each value resolved under its own ref `<condition ref>/each:<index>` and never sent as a filter; for a text condition (`compare` `value`, no `basis`) also `{"starts_with": "..."}`, `{"ends_with": "..."}` or `{"contains": "..."}`, one key, compared after the same normalization as a whole value, the fragment required to stand alone in `said`, and also taken as an entry of `any_of` or `none_of`; for a condition whose `compare` is `date` or `number` an object of operators: `before`/`after` or `below`/`above`, one or one of each for a range, `absent: true` alone, or a bound with `or_absent: true`; for a condition whose `compare` is `child_list`, named by the child list's operation ID, `{ where }` with conditions of that list, met when at least one record of the list read for the record meets them), `each` (several named elements), or `same_as` another input. A value from the record being processed is `from_record`. A branch of a choice is `branch`.

Each `operation_plan` call computes a plan and returns it to the client. The server retains a plan only as part of a run. To start execution, submit the same `goal` and `answers` with `plan_sha256` to `operation_run`. The runner recomputes the plan and requires a matching digest and a runnable plan before it creates a `run_id` and begins execution.

- Reads run on their own, under the limits in `config/runs/limits.json`: `read_limits` bound the pages, records and bytes of each list read. A call of a run reads as many lists as the run needs; no count of lists pauses it ([0027](../decisions/0027-time-limits-removed.md)).
- A child-list condition reads the child list once for each record that met the record's own conditions. A call of a run has no time budget ([0027](../decisions/0027-time-limits-removed.md)): it goes on until the run ends or stops for one of its other reasons, and a cancelled call pauses the run between those reads.
- A set inside a set (two `set` answers on one goal operation, the list of one read under the records of the other) reads the inner list once for each outer record under the same two limits. Each inner record is one item that carries its outer record; the confirmation groups the targets by outer record. Nested selection keeps its parent cursor and completed reads across pauses.
- Zero or several matches stop the run with candidate tokens for the person to choose from.
- A list whose later page Microsoft throttles is waited for and read again, up to the throttling retry limit. A list still not read to its end stops the run with the reason, the pages and records read, and Microsoft's status, code and wait; a record a list returns more than once is used once (`duplicates_dropped`) ([0015](../decisions/0015-list-reads-cut-short-and-repeated-records.md)).
- A value stated once for a member of list elements (`updateDetails[].newValue` beside a set that fills `updateDetails[].name`) is placed in every element. A value that no input gives elements to is blocked at planning (`blocked_unplaceable`) and refused at run time (`value_unplaceable`); it is never dropped ([0014](../decisions/0014-list-elements-and-record-parents.md)).
- A parent the person did not name is taken from each selected record when the corpus declares that the record carries it (the list's condition filters by that parent's own list); the list is then read without the filter, across every parent ([0014](../decisions/0014-list-elements-and-record-parents.md)).
- A 401 or 403 that names Microsoft's documented scopes also says which of them the account holds (`granted_scopes`, `not_granted`); when it holds them all, the hint says the refusal is not a missing permission and gives Microsoft's code ([0012](../decisions/0012-named-sign-in-scopes.md)).
- An identity given by `id` that its list does not return is used only when a read proves it ([0013](../decisions/0013-ids-outside-their-list.md)): the list's record read returning the same ID, or else a read of a list directly under it. The plan names those reads under `if_unlisted`; the step reports `outside_list`, the confirmation `accepted_outside_list`, and the notes say it in a sentence. A write may use such a record as a parent, but changes it only when its record read succeeded (`outside_list_target`). When no read succeeds the run stops with `id_not_confirmed` and sends nothing. Names are never looked up outside the list.
- Before any write the run stops with `needs_confirmation`, and `{ run_id, confirm: digest }` sends the confirmed requests.
- Every valid selected record set stays in one run. A call of a run prepares and dispatches the whole set; no count of records pauses it between batches ([0027](../decisions/0027-time-limits-removed.md)). An operation that accepts an array keeps its documented per-request cardinality, including shared array limits. The runner checks the complete selection before offering a stage confirmation.
- Record stages store a compact ordered request manifest with exact wire digests and target evidence. The runner recomposes and checks each approved request immediately before sequential dispatch. Conditional or dependent writes still receive approval when their concrete inputs are available. No completed or uncertain write is replayed.
- `read: { confirmation: true }` pages reviewed requests. `read: { targets: true }` pages the selected records, including their parent, withholding, and `request_item` when applicable. Use `request_item` to match a target to its reviewed request, including requests that carry several records. `read: { evidence: true }` pages in-kind reports and outside-list proof. Follow `next_offset` on each page. Very large request previews can be omitted, with the target and digest retained.
- A file-set answer uses either `set: { folder }` or `set: { files: [...] }`. The planner checks whether the corpus offers the file set and whether the person stated the folder or each path. The runner inventories regular staged files incrementally. Folder selections use path order, explicit selections use the order given, and repeated references to the same canonical staged path select one item.
- A file-set run uses byte-weighted batches with per-file preparation and reporting overhead from `config/runs/limits.json`. A supported file larger than the batch target is processed on its own. The work target applies to a batch, and the run goes on to the next batch in the same call. Each request still carries one whole file and is subject to the operation's documented limits.
- Each file-set stage has one confirmation digest covering the ordered request manifest. The runner retains review metadata, including file paths, sizes and hashes, and releases composed request bodies after review. Use `read: { confirmation: true }` and follow `next_offset` to see every reviewed request. A large request preview can be omitted. Its method, URL, file metadata and request digest remain visible.
- A file-set call goes through the inventory, review and preparation to send in one call; it pauses only for a confirmation or the caller's cancellation, and is continued on the same run ID. Both review and preparation to send checkpoint the file offset, digests, and encoding state. The runner reopens the same staged revision at the checkpoint and closes the file before returning from a pause.
- Before dispatch the runner recomposes each file-set request and verifies its digest against the approved representation. Recomposition also records SHA-256 digests for fixed-size blocks of each file in the request. The stream checks each block before passing its bytes into the request encoding. A file change before dispatch stops the run without sending that request. A file change detected during dispatch can leave verified bytes in flight and stops the run with an uncertain outcome. The runner never replays the write. A one-time write that provides inputs for a later stage receives its own earlier confirmation.
- The raw and selected file manifest views use the same byte budget and `next_offset` as request review.
- The directory scan reads each directory's immediate entries into memory, then validates entries in bounded increments without keeping a directory handle between calls. Run state retains inventory, review metadata and outcomes in proportion to the selection. File bodies are streamed and never retained across calls.
- Sets run one record or one request at a time; the run continues only on `completed`, and every write is sent once.
- Goal operations that run once before a set (`set.once` in the plan) are sent once and their results held apart from the records (`RunState.once`); every later request reads a handed-over value from there. A lookup that waits on such an operation, or on an earlier goal in a plan without a set, is resolved when the goal it serves is reached ([0020](../decisions/0020-one-time-steps-and-lookups-after-a-write.md)). The run view shows `once` (each one-time step's outcome and the value it handed on) and, once a write has been sent and the run waits, `between_stages`.
- `{ run_id, continue: true }` resumes a pause, or renews a confirmation that has expired by composing the unsent writes again; `{ run_id, answers }` changes answers before any write has been sent, and after one takes only a candidate token for the question the run is stopped on, without planning again; and `{ run_id, read: { step | items | confirmation, offset, limit } }` pages through held records and results.
- The server keeps the run's plan, progress, and candidate tokens in memory, scoped to the signed-in tenant and account. Run entries expire after one hour without access, and the bounded store can evict them sooner. Restarting the server clears this state. Saved response files remain in `spotultra-data/downloads`.
- Where a producer's result is fetched by an operation the plan does not include (`state.result`), the plan and the run list it under `follow_ups`; the run does not fetch it.

## In-kind lists

A corpus may publish `in-kind-lists.json` beside `index.json` ([0011](../decisions/0011-in-kind-lists.md)). Each entry joins a list a plan may read (`list`) to a list on another plane that returns the same records (`with`), with the key that identifies a record on each side, how the other list's inputs are filled, and how its members are written in the first list's shape.

- **Loading.** The file is read when the server is selected, after the value sources, and validated against the `kin` shapes in `server-core`'s `config/sources/shape.json` and by `server-core`'s `src/sources/kin.ts`. Absent: no joins. Invalid: setup and `corpus update` refuse the corpus, and `operation_plan` and `operation_run` refuse every plan with `in_kind_lists_unavailable` and the reason.
- **Planning.** A step that reads a joined list carries `in_kind`: the group, the other operation, any own-source operation it also reads, and the write operations the join declares. Those operations are in the plan's digest, and so is the file when a plan uses a join.
- **Running.** The run reads the plan's list, then the other list: once per distinct value of the member named by `from_records`, plus the identities of the other list's own source when `and_own_source` is set, up to `in_kind_max_reads` (`config/runs/limits.json`). Records are merged by key. A record on both sides keeps the first list's values; a record only on the other side is added in the first list's shape.
- **Failures.** A `failed` or `refused` in-kind read, or one whose request cannot be composed (`compose_refused`), is listed under `in_kind[].failures` with the input value, HTTP status and error code, noted on the run, and skipped; it is not resent in the same run. A refusal before sending ends that list's remaining reads. Throttling, pauses and cancellation behave as for any read.
- **What is reported.** `in_kind` on the step, the list result, the confirmation's `set` and a zero-match question: `reads`, `matched`, `added`, `differing`, `skipped`, `unmapped` (added records with a value the join does not list), `incomplete`, `failures`, and `unavailable` when the read could not be made at all. A confirmation for a write with no set lists the same under `in_kind_lookups`, one entry per lookup step. A selection adds `selected_in_kind_only` and, when a stated condition uses a member the other list does not supply, `undecided`. `read` of a step adds `in_kind_only`, giving for each such record its index, the list it was found through and its original record. An empty set also lists the values seen for each member compared as a value; this applies with or without a join file. `in_kind_complete` beside `list_complete` is false when any in-kind read failed, was not made, was incomplete or was unavailable; `list_complete` describes the plan's own list only.
- **Tokens.** A record token is accepted for an input only when it was issued for the list that input reads; a token from another list stops the run with `token_unknown`. The same holds for a token that answers a set condition, which must come from the list that condition names; a token is refused at planning for a condition on a plain value and for a condition that is looked up separately for each record. Before this change a token answer was not checked against its list.
- **Writes.** A write is not sent for a record found only through the other list unless the join declares that operation under `writes`. The run reports those records under `withheld`, with `found_through`; the write's outcome for that item is `withheld`, and read goals before it in the plan still run. In a confirmation, `set.count` is every selected record, `set.sent_to` is how many will be written, and each withheld target is marked. Withheld records do not count toward the limit on how many records one run writes to. When every selected record is withheld the run stops with `in_kind_only` and issues no confirmation.

## Flow

1. Find the server with gateway search, then describe and call its tools with the gateway's `schema_sha256`.
2. `operation_search` or `operation_hierarchy` to find an operation ID.
3. `operation_describe` for `operation_sha256`, and `operation_form` for the input slots.
4. Reads: `operation_call`, or `operation_send` with `id`, `operation_sha256` and `input`.
5. Writes: `operation_compose`, review the composed request, then `operation_send` with the returned digest. A write cannot be sent without composing first.

`operation_sha256` identifies the corpus operation; the gateway's `schema_sha256` identifies the MCP tool definition. They are separate checks. Requests are never replayed automatically; inspect accepted, partial and uncertain outcomes before continuing. A write whose outcome was uncertain is remembered for the account for 24 hours (in memory): composing or sending exactly the same request again is refused with `write_outcome_uncertain` for that period, telling the client to read the current state first; planned runs follow the same rule. A write is uncertain only when its outcome is unknown: the request may have reached Microsoft and no answer came (a dropped connection, a file changed while it was sent, a 5xx). A write Microsoft answered with a 2xx is applied, not uncertain, whatever failed afterwards.

Execution uses the explicitly selected Microsoft account. Operations whose contract requires application identity need confidential application credentials in the same tenant. The server never opens a browser.

See [limitations](../limitations.md), [decision 0005](../decisions/0005-corpus-driven-api-operations.md) and [decision 0006](../decisions/0006-user-data-directory-and-downloads.md).
