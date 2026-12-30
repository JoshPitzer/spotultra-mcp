# Changelog

Every release is recorded here, newest first. Changes not yet released are listed under **Unreleased**.

## Unreleased

## 0.9.0 — 2026-12-29

This release makes work with Spark, pipelines and refreshes easier to follow to its end. A plan can use the run it started in its next step, a failed Spark run's log can be read in the reply, and plans, approval requests and lists repeat less.

### Breaking

- This build needs `spotultra-corpus` 0.2.0. Update the MCP and corpus together and restart the client. 0.8.0 accepts that corpus, but the query tool and 13 operations stop working there, among them starting a Power BI refresh, scheduling or cancelling an item's job and downloading a report.
- The nine status tools of the CLI server no longer take `start_token`, which they never read. A call that sends it is refused.
- `description`, `keywords` and `requirements` are refused in a profile's `additional_servers`. Remove them from the profile.

### Added

- A plan can start a job or a Power BI refresh and use it in its next step, such as running a notebook and then reading its result, or refreshing a semantic model and then showing the details of that refresh. The plan ran the job and then stopped with `handed_value_missing`. It works for a refresh started without settings, and after following the job was interrupted and continued.
- The log of a Spark run is shown in the reply. A log too large for the reply is saved, and `operation_result` searches it and reads its lines from any offset.
- An operation's note, which says what to know before sending it, is shown in the plan, the run's reply, search and the form.
- A plan can schedule an item's job with run parameters.
- `from_file` can fill an input that takes a list, object, number or true/false: the file is read as JSON. A file that is not JSON is refused without showing its content.
- An input can take the value of one record from a list an earlier step returned. When several records fit, the plan asks which one, and uses that record for every input taken from the list.

### Changed

- A run no longer ends when a step returns no value for a later one. It waits, `continue` reads that step again, and `answers` gives the value or another condition. Completed writes are not sent again.
- Plans, approval requests, results and forms state each repeated fact once: `record_sources` lists the records an ID can be read from, `earlier_steps` the steps an approval builds on, and `operations` the sources that differ only in their operation.
- The results of the catalog search and the OneLake file list are returned as tables, and JSON text from a Microsoft server is returned without indentation.
- A Power BI refresh started without settings is followed to its end, as other refreshes are. A single call waits for it unless `wait_for_completion` is `false`, and the reply then names the refresh's ID.
- A refresh is checked every 15 seconds instead of every 2, unless the service states a wait. The CLI's `refresh_model` checks at the same pace.
- An input whose value SpotUltra fixes is accepted when the caller gives that same value. Any other value is refused before sending, with the correct one.
- A refused request says for each input what it takes: its type, limit or format, its allowed values, or the inputs the operation takes.
- A plan checks the file names of an item's definition, and shows the form of an input that a choice requires before the choice is made.
- The query tool says that SQL is T-SQL and that column aliases need brackets. It reads the language in any case and takes `tsql` and `t-sql` as `sql`. A SQL error caused by a table written a short time ago names the operation that refreshes it.
- A downloaded report is named `.rdl` or `.pbix` by its content.

### Fixed

- `refresh_model` finds its own refresh by the ID from the start's reply. For a full refresh it had only the history to go by.
- A SQL statement that may have changed rows is not repeated.
- A cancelled job that had already ended is told apart from one that the cancel stopped.
- `GET` and `HEAD` on a OneLake file path are no longer refused as ambiguous.
- An Office file is no longer read as XML, and XML the contract does not describe is shown instead of an empty object.

## 0.8.0 — 2026-12-26

This release lets an assistant finish a multi-step job in far fewer turns. In a test on 26 December 2026, an assistant created a workspace with a warehouse, a Spark job, a notebook, a pipeline and a report, loaded ten tables and checked the result. Compared with 0.7.0, it took about 20 turns instead of 61, used 78% fewer tokens in total and finished in 30% less time, with every result correct in both. These are averages of five runs, against three on 0.7.0.

### Breaking

- This build reads the operations corpus that adds item definitions. Update the MCP and corpus together and restart the client. 0.7.0 accepts that corpus, but 104 operations stop working there, among them creating a lakehouse, a warehouse or a semantic model and running an item's job.
- Setup installs the operations corpus from the npm package `spotultra-corpus` instead of its git repository, and Git is no longer needed. Status, `corpus check` and `corpus update` report corpus versions instead of commits. `--corpus-version` replaces `--corpus-ref`, and `--corpus-repository`, `SPOTULTRA_CORPUS_REPOSITORY` and the profile's `corpus_repository` are gone.
- The `microsoft-cli` sign-in option is removed. The options are the Azure CLI sign-in (`azure-cli`), now the default, and an Entra app of your own (`own-app`). A profile that names `microsoft-cli` is refused with `configuration_invalid`: remove `mode` from its `authentication` settings, then run `auth login`.

### Added

- A plan shows the files an item's definition takes, for a create or an update, and what the structured ones hold. The corpus's `items/` folder holds these definitions, and setup installs it.
- A plan shows, before anything is answered, the values the service refuses with what to do instead, inputs that exclude each other, the form a value takes, and the form run parameters take for each job type.
- A JSON file of a definition can be given as the object itself. A file's bytes are encoded for you where the service takes base64.

### Changed

- A new installation signs in through the Azure CLI by default. SpotUltra gets tokens from your `az login` session, keeps them in memory, and refuses a token of any account other than the one chosen at `auth login`. Signing out of the Azure CLI stops SpotUltra from reaching Microsoft. A saved Entra app keeps working, and the directory lookup works with both options.
- The setup guidance walks a first-time user through the Azure CLI sign-in and lists organizations by name. Adding SpotUltra to the client and checking it in a temporary chat are part of the requested installation.
- `setup` no longer needs a folder. A new installation gets `spotultra-data` in the `SpotUltra` folder of the home folder, and running setup again keeps the folder already in use. `--data-home` and `SPOTULTRA_DATA_HOME` still choose another place. The setup guidance no longer asks the user where the folder should live. Setup asks for a folder only when the home folder is synced to the cloud, the recorded location cannot be read, or a move has no new place.
- All refused answers come back in one reply, `answers_refused`, with what is wrong with each and the questions still open. It replaces `answer_ref_unknown` and `answer_form_invalid`.
- The query tool's description says what SQL, KQL and DAX each do and how to find the workspace and item IDs. It no longer tells the agent to show the person a statement that changes data and get a yes before running it.
- The server instructions ask for every call that can already be made in one turn, and list the Microsoft servers by ID only. The planner page says to list an item's job after the item, to query what code depends on before writing it, and to check finished work once.
- One confirmation covers all the writes of a planner run, also those that use an ID an earlier write of the run returns, or a value read back from what it made, such as a new warehouse's connection string. Creating a workspace, a folder in it and items in that folder asks once, as does a one-time write followed by a set of records or files. The confirmation shows each value still to come as a reference, such as `{g1.id}`. Before it sends such a write, the run checks that nothing but those values differs from what was confirmed. A write whose target has to be looked up after an earlier write still gets a confirmation of its own.
- A request of a set that cannot be composed, or a target an operation does not take, stops the run before the first write is sent, also when it comes after a one-time write.
- A corpus update is downloaded and validated before it replaces the installed corpus, so a version this build cannot read never touches the one in use.

### Fixed

- A plan no longer offers a value the corpus records as refused by the service, and leaves out an optional input when no value remains. A refused value is answered with the input, the value and the correction.
- An input that takes many values can take a field of every record of a list an earlier read of the run returns, such as `value[].id`. The plan accepted it and the run then stopped with `handed_value_missing`. Conditions stated on that list apply, and a list that could not be read to its end hands over nothing.
- A planner write whose send failed unexpectedly is recorded as uncertain and stops the run. In a run without a set, `continue` could send it again. A run that stops releases every approval it still holds.

## 0.7.0 — 2026-12-22

### Breaking

- This build reads the operations corpus that adds the `kusto` operations, contracts that take their host as an input, and the query language file. Update the MCP and corpus together and restart the client. An earlier build refuses that corpus.
- Sign-in covers a fifth resource, `kusto`, which only KQL needs. An Entra app of your own needs the Azure Data Explorer `user_impersonation` permission for it; the sign-in problems page of `onboarding` says how to add it and sign in to `kusto`.

### Added

- `spotultra_query` runs SQL, KQL or DAX on one item, given its workspace and item IDs, and returns columns and rows. Paging, column choice and row filters read the saved result and never run the statement again. A statement whose outcome is unknown is recorded and is not sent again without a confirmation.
- An operation can be named by its method and path, such as `GET /v1/workspaces/{}/reports`, wherever an operation ID is taken. A path that several current operations share, or that only retired or deprecated ones hold, is refused with the operations it could mean.
- An answer can take `returned`: the step and field of a value an earlier operation of the run returns. A file takes `fill`, texts in it that such values replace. A text the file does not hold stops the run before the first write.

### Changed

- All the writes of a job can be planned in one goal, and a run of several operations returns what each completed step returned under `goal_results`.
- An optional input is no longer filled from an earlier step on its own. The plan lists the steps and fields that can fill it, and an answer asks for one.
- A JSON file an operation returns is also in the reply when it is small enough. It is still saved.
- An error that offers field names gives all of them as a tree, under `returns` for what a step or operation returns and `members` for the names an answer may use.
- An error from Microsoft's REST APIs keeps its whole code, message and text, in runs and in single calls. Every violation of a request is reported at once.
- The server instructions say what each Microsoft server is for, and the page of a server with one tool includes that tool's page.

### Fixed

- A server disabled in the profile is no longer listed or described.

## 0.6.0 — 2026-12-21

Withdrawn on npm 2026-12-22: superseded; install 0.7.0 or later.

### Breaking

- This build reads the operations corpus that declares every list an operation returns and each record's own ID (`own_id`). Update the MCP and corpus together and restart the client. An earlier build installs that corpus but cannot plan the 18 operations whose lists state `own_id`.

### Changed

- A file sent in a request body can be anywhere the MCP can read: give its full path in `operation_call` `from_file` and in the planner's `file` and `set` answers. `spotultra-data/files` is now the default folder, where a relative path is looked up, and no longer the only folder read. Links are followed. A set of files from another folder names each file from that folder on, such as `exports/a.json`.
- The server instructions send all the REST work of a job to the `spotultra/api-operations` planner, also when the IDs are known and when the job includes a KQL or SQL query. `operation_call` is for a job that is one request, and other `microsoft/*` tools for what no REST operation does.
- An operation that returns several lists offers each under its own ref, `g1/list:<name>`. A run returns the lists asked for, `other_lists` gives the totals of the rest, and `read` with that ref as `step` returns any of them without a new request.
- `id` names a record's own ID in the conditions of every list that states one, beside the field's own name. Field names in conditions ignore letter case.
- `operation_search` with `path` returns a short summary of each operation. `full: true` returns every field.
- An input that takes an ID can be filled `from_record`: the ID is read from a member of a record another input names.
- The `spotultra/api-operations` instructions page holds the call order, the plan reply and the common answers, so a plan no longer needs the `operation_plan` page first. After one plan, the answers go straight to `operation_run`, which returns the open questions when something is missing.

### Fixed

- Lookups on two lists of one operation in one run shared the first list's records, so a selective deploy could take a semantic model's ID for a report of the same name. Each list now keeps its own records.
- A planner run that cannot read a file names the path and the reason. It gave only an error code before.

## 0.5.0 — 2026-12-20

### Changed

- Update the corpus with this build and restart the client. A plan now says what the service does when an optional input is left out. `operation_plan` returns `if_omitted`, keyed by ref, for each optional input the plan lists whose behaviour the corpus states: `{"value": …}` (the value the service applies), `{"from": "<ref>"}` (it takes that input's value) or `{"effect": "…"}`. An input leaves the table once it is answered, and for an optional input not listed the plan has no verified statement. The corpus must carry an `if_omitted` statement on every request member that is not required and not a runtime value; a value-source file without it does not load. `operation_form` and `operation_describe` show each statement with its `basis` and `evidence`.
- A list in the corpus can state which field of its records repeats one of the request's inputs (`restates`). A read leaves that field out of each record when the reply or the request already states the value: the parent's `id`, an ID the request gave, or a record found by `match`. A field named in `select` is still returned.
- A read-only run over a set carries on past a parent the service reports as not found (HTTP 404) and reads the rest. The parent's row gives the service's reason and the run ends `failed` with `records_failed`. Any other failure still stops the run at that parent, and writes are unchanged.
- In a read-only run over a set, `items` has a row only for a parent that returned records or did not complete. A parent that returned nothing, or that the run never reached, has no row and no `not_completed` entry; `item_count`, `counts` and `result.read_for` state them, and `read` names them. `records_listed` counts only the records in the rows shown.
- A list read over a set has the same shape whether the set matches one record or several: the records on the record's row and the counts in `result`. `goal_results` no longer repeats the step `result` holds.
- A reply for a run that is still running holds `run_id`, `status`, `wait_seconds`, `item_count`, `counts` and `conditions_read_as`. The `items` table and `not_completed` come with the reply once the run stops; `read` returns each item's state at any time.
- A failed step is stated once per item, under `errors`, or under `failures` where no error was stored for it. `not_completed` lists only unfinished items that have no row in `items`; `not_completed_count` still counts them all.
- A run stopped by a failed write gives the service's status, code and message in `error.message`, as a failed read does. A write that was never sent says why.
- For a 401 or 403 where the account meets the documented scopes, the reply carries `scope_requirements_met: true` and `scope_hint` only. The scope lists are sent when a scope is missing or cannot be checked.
- Before a plan says `runnable` it builds each goal request with the request builder the run uses, with a stand-in for each value known only at run time, and refuses what the builder refuses: a value of the wrong type, a required member left out of a body list's row, two alternatives where one is allowed. Typed text for an input the corpus declares as base64 is refused when it is not base64. An input that is a list of records inside each element of a list is reported as blocked, with `operation_call` named for it.
- A run refused with `plan_not_runnable` carries the plan's reply under `reply`, as `operation_plan` returns it for the same goal and answers.
- `conditions_read_as` covers every set a request states, in the plan and in the run, and a confirmation echoes a set's conditions with those of the sets it sits inside.
- Records that share a name are no longer told apart by a field that differs only by holding the record's own ID, such as a URL.
- The note of a write the service only accepts names the read of the record the write acted on when no read exists on the write's own path.
- Every message a read-only run can end with is worded for a read.
- The `spotultra/api-operations` instructions say that a read takes `select` with the fields the person asked about, that writes which do not need each other's results can share one goal and one confirmation, and that every member of a `written_lists` row is written as its plain value.

### Fixed

- An installed corpus now includes the server list and the Microsoft servers' instruction pages. On an installed corpus `spotultra_search` with `{"mode":"servers"}` answered `directory_unavailable` and no `microsoft/*` server's instructions were found. Update the corpus with this build.

## 0.4.1 — 2026-12-19

### Changed

- A read goal that runs once for each record of a set returns each parent's read as columns of the `items` table (`total`, `records`, and `records_read`, `records_listed` and `list_complete` when they apply) in place of a `reads` list in each row. Where a parent has several repeated read steps, each value is keyed by step, as `outcome` is. `list_complete` appears only when the list was not fully read. The reply for 24 parents with one selected field fell from 4,746 to 3,091 characters.
- The `spotultra/api-operations` instructions page gives the `spotultra_search` call that reads the `operation_plan` instructions, to be read before planning.

## 0.4.0 — 2026-12-19

Withdrawn on npm 2026-12-19: superseded; install 0.4.1 or later.

### Breaking

- This build requires the new operations corpus layout. Update the MCP and corpus together, restart the MCP client and rebuild saved plans. The routing index has been replaced by selectors in operation contracts. Use SpotUltra CLI 0.4.0 for the matching release.

### Changed

- The GitHub release includes signed build provenance for the npm archive. See [SECURITY.md](SECURITY.md) for verification instructions.
- Updated the HTTP client dependency `undici` from 8.14.0 to 8.14.1.
- MCP installs and reads the shared rules from `planning/value-source-rules.json`. Update the corpus with this build and restart the client. Each operation still identifies the rules by filename.
- MCP reads cross-plane list relationships from each originating list’s value-source document. Update the corpus and restart the client. Inspection still reports the number of supplementary reads and no longer reports a separate file path.
- MCP no longer installs or validates `capability-gaps.json`. Status replies omit `capability_gaps`, and search replies omit `capability_gaps_unavailable`. The relevant operation summaries now explain item access and workspace roles.
- Update the installed corpus with this MCP build and restart the client. MCP requires delegated scopes on each live operation and a validated Microsoft service error profile. `operation_describe` shows scope alternatives, and permission errors can identify missing grants.
- The CLI reads operation bindings, schedules, deployment roles, response fields and model queries from the corpus. It checks them against the supported operations and request inputs at startup.
- The CLI uses the model, refresh and job contracts for scheduling and history matching. Exclusive job requests return `uncertain` when a listed job has a missing or unknown state, so the CLI avoids starting a duplicate run.
- The corpus now specifies which writes MCP can verify after an uncertain response. Update the corpus and restart MCP to keep automatic verification for Power BI refreshes in My Workspace and group workspaces.
- Fabric polling and CLI deployment recovery use the same status and result contracts. The server validates both roles and the status enum before running operations.
- The planner reads Power BI refresh and Fabric job history rules directly from the corpus. Update the corpus before using this build and restart the client. Plans now track changes to those rules through the value-source files they use.
- MCP now reads request encoding, XML layout, paging, upload limits and response rules from the installed operation contracts. Update the corpus alongside MCP and restart the client. The operation form no longer includes a separate `wire_policy` field.
- OneLake Blob metadata now takes an object of names and string values in `header:x-ms-meta`. Each entry becomes its own header. Setting metadata replaces the previous set.
- A run of one record whose plan has several goal steps now returns a `steps` table of step, operation, name, ID, HTTP status and outcome, in place of the last step's result. Each step's full response is read with `read {"step": ...}`. Single-step runs reply as before.
- When a run reply holds only part of a list, `result.rest` gives the whole `operation_run` call that reads the rest, including the run ID, step and offset. Paged `read` replies include `next_offset` while records remain. `list_complete` appears only when the list was not fully read. A completed read-only run with one goal step also lists the records it looked up to fill its inputs.
- The server instructions name the `spotultra/api-operations` planner first.
- A contract can state the least number of members a request body or object takes (`min_properties`). A request with fewer is refused before anything is sent, `operation_form` states the rule as `body_min_properties`, and `operation_plan` asks for at least one body field before it reports the plan runnable. Update the corpus with this build and restart the client.
- Sign-in and token requests ask for each Microsoft resource's configured `/.default` scope, so the request stays short however many permissions the app has. The permissions setup lists for the Power BI Service API now include 32 more Fabric item permissions.

### Fixed

- With the updated corpus, direct Power BI capacity reads retain `users` when supplied, including empty arrays. Admin capacity reads also retain `azureResourceId` on rows that contain it.
- The CLI identifies missing items and OneLake paths using each read operation’s HTTP status and service code. Separate recovery rules keep an interrupted write uncertain when the read cannot establish its outcome.
- A CLI refresh with a known request ID waits for its own history entry. A different refresh can no longer trigger a full-table follow-up in its place. The CLI reports `uncertain` when the match is ambiguous or the polling limit for missing records is reached.
- Ranged OneLake reads use their declared 206 response. Query Blob Contents can return its result stream on 202, while DFS Append remains accepted until the separate flush.
- OneLake undelete accepts a deletion ID selector or no selector. A path-prefixed selector is rejected before sending the request.
- A read goal that runs once beside a set of records now returns its own result, in `goal_results` and through `read {"step": ...}`. It used to return one empty row for each record of the set.

- Airflow requirements deployment (`fabric/134`) now sends raw UTF-8 text when the corpus declares a plain-text request body. Inline and streamed inputs preserve quotes and line breaks.

## 0.3.0 — 2026-12-13

### Breaking

- The client-facing tools are now `spotultra_call`, `spotultra_search` and `spotultra_status`. `spotultra_gateway` is renamed `spotultra_call` and only calls tools; it takes no `mode`. `spotultra_instructions` is replaced by `spotultra_search`, which returns the server directory or a server's, tool's or parameter's instructions (`"mode":"servers"`) and searches REST operations (`"mode":"operations"`).
- `operation_call` runs reads and writes in one step; `operation_compose` and `operation_send` are removed.
- The `schema_sha256`, `operation_sha256` and `plan_sha256` digests are no longer sent or returned.
- REST operation search takes `dimensions` instead of a plain-text `query`, in `spotultra_search` (`"mode":"operations"`) and in `operation_search`: a list of exactly seven values, text or `null`, in the order `action`, `resource`, `part`, `parent`, `scope`, `selection`, `access`. Operations rank by how well each value matches the words their labellers gave for that dimension. A blank value is left out and explained in `values_not_used`; a value no operation holds is named in `values_in_no_operation`. Without `dimensions`, filters such as `path` and `method` still list matching operations.
- A dimensions search reply is compact, through `spotultra_search` and `operation_search` alike: `items` is a table of `id`, `operation`, `method`, `path` and, when any row has them, `sources`, with each distinct sources list written once in `source_lists`, follow-ups in `produced_for`, the inputs `operation_plan` looks up from a name in `by_name`, the name, method and path of linked operations that are not rows in `linked_operations`, and selector twins in `selectors`. `deprecated_matches` is a table of `id`, `method`, `path` and `replaced_by`. `filters`, `offset` and `next_offset` appear only when they say something: filters sent, an offset other than 0, a next page.
- `operation_plan` replies are tables, built to the [reply shape standard](docs/architecture/reply-shape.md): `runnable`; `questions` rows `[ref, form]`, with `ask` only where the person must decide; `forms` and `values`, keyed and written once however many refs use them; `optional` rows `[ref, form]`; `lists` with a list's conditions only when a `set` answer or `"lists": true` needs them; and, when they apply, `read_as`, `unchecked`, `without_content`, `conditions_read_as`, `read_conditions`, `written_lists`, `blocked` and `unused_answers`. A choice is a form whose `branch` table gives each branch's members, optional members and member forms. Answered inputs, steps, operations, `value_sets`, `condition_forms`, deprecated values, value meanings and explanatory text such as `why` are no longer returned, and a runnable plan returns no questions: only `runnable`, its optional inputs with their forms, and the notes above that apply.
- `operation_run` reports why a run stopped, paused or needs an answer as `error` (`code`, `message`) instead of `stop` (`reason`, `detail`); a discard replies `{"run_id", "status": "stopped"}`. `needs_answer` gives `questions`, `forms` and `values` as a plan does, and `candidates` keyed by ref (`records_read`, rows `[token, name, id]`). A confirmation gives `targets`, `defaulted` and `writes` (`[operation, method, url, body]`) as tables, and `batches`, `after` and `starts_work` as data instead of sentences. A run reply that carries `error` is no longer flagged as a failed tool call.
- An `api-operations` refusal puts its details beside `code` and `message` in `error` instead of under `details`. `answer_ref_unknown` names the unknown `ref` and lists `valid_refs` with their forms; `answer_form_invalid` gives the reason as `message`, with `ref` and, for a condition, `member`.
- `spotultra_call` returns the upstream result's own content blocks as its MCP content, with the upstream's `isError` as the MCP `isError`; the `kind`, `server_id`, `source`, `tool` and `result` wrapper and the second JSON escaping of the upstream text are gone. `structuredContent` that no text block restates follows as one more text block. An upstream error that is too large to show is cut to a summary and followed by a block with `diagnostic_truncated`, `diagnostic_file` and `next_step`. Gateway call errors no longer carry `automatic_retry`. The first Q03 plan reply fell from 4,239 to 3,586 characters as received.
- `arguments_invalid` lists its violations as a table (`violations`, and `alternatives` with a `branches` table for `oneOf`/`anyOf`). Schema values are stated once in `schema_parts` and notes once in `notes`, referred to by keys such as `s1` and `n1`, with a `/` suffix as a JSON Pointer into a part. The Ajv `message`, `declared_name` and `details.tool` are no longer returned; `path` names the member.
- `operation_form` states each fact once: `slots` is a table of `key`, `required` and `descriptor`; `response_variants`, `required_wrappers`, `member_groups` and `file_downloads` are tables, and `selectable_response_paths` is no longer returned beside the variants' `selectable_paths`. In `value_sources`, `members` is keyed by address, and shared source-operation fields, pagings, contexts and meanings are stated once and referred to by key. `operation_describe` leaves out of its contract and form what the catalog record or a slot already states, and a slot refers to its `deprecated_values` entry by `enum_ref`. For `fabric/343`, the form fell from 11,314 to 7,965 characters and describe from 15,692 to 11,694.
- `operation_call`'s `match` no longer takes `slice_ms`; scans use the configured slice time.
- Needs spotultra-corpus `0fea379c` or later: the lookups, defaults and searches below come from its value sources.

### Added

- `operation_plan` resolves inputs from names through the corpus's lookups, so the person names records and the run finds their IDs and values:
  - A member with a lookup takes `match` as well as `value`, also per element of an array, a list-valued member or a written list; each matched element is looked up on its own.
  - A match that fits several lists (`any_of`) is looked up in every one of them at run time: one record across them is the value, several come back as candidates that name their list, none is asked.
  - A match that leaves out an input of its list, such as a table's schema, is searched for under each record of that input's list (search-each). With `first_value`, the value it names (`dbo`) is tried first, and the other records only when nothing fits there.
  - `identity_part` sends part of a URL or path as the identity; with `match_tail`, a file or folder can be named by the trailing part of its path.
  - A person member with a `default` is filled from a record of a list another input selects: a OneLake shortcut's destination folder is `Tables/<defaultSchema>` of the destination lakehouse. The plan marks it `default_when`, and the confirmation lists it under `defaulted`, where the person can change it.
  - `from_inputs` joins request inputs into one value; a lookup's context can come from the match, with a suffix, or from a condition; a condition's value can be looked up from a name; and a `set` can be answered over a lookup.
- A plain value for a member that has a lookup or names an existing record is used, and listed under `unchecked` in the plan and in every confirmation.
- Answers that a list choice leaves without use are listed under `unused_answers` instead of being refused.
- A read-only run notes the records it left undecided or could not verify.
- `tool_not_found` lists the server's tools in `tools`, and `arguments_invalid` names in `path` the declared member a supplied one matches apart from letter case.
- `spotultra_search` servers mode takes `source`: `offline` (default, the stored documents) or `live`, which asks one server for its current instructions, tools and full input schemas, through the same lookup, `context` rule and errors as `spotultra_call`.
- `operation_search` items name, in `sources`, the operations that supply their required identity inputs, and in `produced_for`, the operations that take a handle they produce, so a chain of operations is found in one search. Deprecated and retired matches carry their replacements' method and path.
- An identity source may carry `held_by`: when an earlier goal step of the plan read and selected the records an input needs, the input takes them from that read instead of reading again. The holder must be a read with exactly one list whose context maps the input's context; the first confirmation already shows the held records.
- An identity source may carry `composed` (`parts` and `separator`): the value sent is the selected record's parts joined by the separator, so a target the service addresses by a joined name, such as a OneLake Delta table's `catalog.schema.table`, is filled from a list that returns the parts separately. Matching and display still use the source's identity, name and `match_on`.
- A list value an earlier goal returns can be handed over into an input that takes many values.
- `config/planning/runtime.json` lists `client_chosen_handlers`: a runtime value the client chooses, such as the block ID of a block upload, is asked of the person or taken as stated instead of being blocked.

### Changed

- The server instruction and the `spotultra_call` description route agents: a REST job that names records, covers many records or needs several dependent operations goes to the planner before any lookup; one request with known values goes to `operation_call`; a job that ends in a `microsoft/*` tool finds its IDs with `microsoft/fabric-core` `search_catalog` or that server's lookups. `spotultra_call`'s example is an `operation_plan` call.
- The `api-operations` instructions state plan-first once and keep only what an agent needs, with the common answer forms on the `operation_plan` page; eleven parameter pages are removed. With the normalized replies, the first plan reply of the Q03 evaluation (a OneLake shortcut named by workspace, lakehouse and table) fell from 13,420 to 3,586 characters, its runnable plan from 9,511 to 356 and its confirmation from 4,857 to 1,200; tokens per path fell by about 43%.
- An `operation_call` or `operation_result` reply sent without `max_items` or `max_bytes`, and a run's single-record goal, return every item at any size; before, they were cut to 20 items and 8 KB. A run still lists 50 records of a list goal by default. The 100-item and 32 KB ceilings and the 256 KB whole-reply limit are removed, so `json_too_large` is gone, a download's file list is no longer shortened to a count, and a refused call keeps the service's whole error text.
- A lookup on a list that can be read only by its first page counts the read as complete when that page has no next token, so a single fit is taken without asking.
- Shorter server instructions and tool descriptions, with call and search examples. Each tool and parameter description opens with its call shape, and the planner rule reads "named records or more than one REST call" everywhere. The `api-operations` tool, parameter and server texts follow the same standard, name only reply keys that exist, list `microsoft-graph` among the providers and `match_incomplete` among match outcomes, and state the approval rule for `operation_call` writes on the server page.
- The server instruction's count of additional servers leaves out the servers it already names.
- A value-source file that gives one input address two members makes only that operation's value sources unavailable, with `repeated_entry`.
- REST operation search has no default page size; a path matches with its parameters left blank as `{}`, and filters ignore case.
- A single value given for a written-list member is taken as a one-element list, and a written list whose elements hold a list of their own is answered as the whole list.
- A plan whose read selects records by a fragment of a value says what else that condition also selects.
- A lookup whose context comes from a filled list is read with one element's value, not the whole list.
- A lookup nested inside the lookup of a held input, such as a schema lookup behind a table lookup, is resolved for each held record during the run.
- A value-source `same_record` member of a lookup follows the lookup's context input to the record it comes from, so a nested lookup is sent with the held item's value.
- An input a request needs once its optional body is sent is asked when that body is given.
- A plain response header is handed over as it is; only the `location` header is read as a URL.
- Values beside a list read's records, such as `workspaceHead` beside a Git status list, are handed over to later steps. An optional input whose producer returns `null` is left out instead of stopping the run.

### Fixed

- Operations whose response repeats a discriminator under scopes, or has more than 32 branches, load: `fabric/290`, `fabric/297` and `fabric/301`. `onelake/83` and `onelake/85` return container and blob names.
- Upstream tool results with `null` optional fields, such as the Microsoft Eventhouse server's, are accepted, and an unrecognised upstream error reports its details instead of `upstream_unavailable`.
- A body that the wire policy never sends is left out instead of blocked as a secret.
- An input whose records depend on several context inputs is held whatever their order.
- A confirmation that sends one request no longer says it is sent as several requests, and an item combined with element-list records is named "<item> with <records>" instead of as if one were inside the other.

## 0.2.0 — 2026-12-07

Withdrawn on npm 2026-12-13: superseded; install 0.3.0 or later.

### Breaking

- SpotUltra MCP 0.2.0 and SpotUltra CLI 0.2.0 work only with each other: update both together. The MCP reads a CLI payload folder only through its `parts.json`, in the short-name layout CLI 0.2.0 writes, and refuses a folder from CLI 0.1.x as `payload_invalid`. CLI 0.2.0 in turn needs an MCP that reads `parts.json`.

### Added

- The corpus index can mark an operation `deprecated`, with `retires_on`, `evidence` and either `replaced_by` or `no_replacement`, in the same shape as `retired`. Search leaves a deprecated operation out of `items` and lists it under `deprecated_matches` with its replacements; `operation_hierarchy` counts deprecated operations apart; a plan never chooses one for a lookup but still plans one named as the goal. Describe, compose, send and call keep working and carry the deprecation notice. A corpus entry that is both retired and deprecated, or a deprecated operation whose replacement is retired or deprecated, is refused.
- A contract response member may carry `deprecated`, with a reason and up to four replacement operations, so agents stop relying on fields Microsoft leaves empty. `operation_describe` shows it.
- A contract request member may carry `deprecated` at any depth. `operation_form` shows it on the field, a plan shows it on the input, and `operation_compose` and `operation_send` list every deprecated field a request sends under `deprecated_inputs`. The instructions tell the agent to leave such a field out and never report its change as done.
- An enum may list `deprecated_values`, each with a reason and an optional replacement. They stay accepted, and the form, plans and `operation_describe` show them apart from the current values.
- On Windows, `setup` and `status` warn when the `spotultra-data` folder path is too long for the deepest path below it and long paths are not enabled, with the two options: a shorter folder or enabling long paths. `status` reports `data.windows_long_paths`.

### Changed

- A collection's `aliases` are read wherever paging, counting, stored results, the paged inventory and the saved-file scanner read a list; results keep the declared name. When a page has neither the declared name nor an alias, exactly one undeclared top-level key that matches it ignoring case is read as the list or continuation field. `power-bi/57` now returns its records, which Power BI sends as `ArtifactAccessEntities`.
- The CLI server reads each payload folder through its `parts.json`: `deploy_item` sends each part under its published path from its stored file, and `write_onelake_file` uses the single listed file. A folder without a valid `parts.json` is refused as `payload_invalid`.
- `run_queries` refuses an answer location whose folder part is longer than 16 characters or whose file name is longer than 28, and says the limits. A download named by a service is cut to 48 characters, with characters Windows cannot store replaced, and reports `original_filename` whenever the saved name differs.
- After an accepted write, the follow-up read prefers a live operation and falls back to a deprecated one when it is the only read for the location.

### Fixed

- A paged list sent under an alias or another letter case was reported as a completed empty result while its data sat in the saved page. A page holding both the declared name and an alias is now refused as ambiguous, and a misnamed list or continuation field is refused instead of reported empty.

## 0.1.8 — 2026-12-06

Deprecated on npm on 2026-12-07: superseded; install 0.2.0 or later.

### Added

- `operation_run` takes `wait: true` with a `run_id`. It holds the call until the run's work ends, that is it finishes or stops for a question, a confirmation or an error, or until a time limit passes, and replies with the run's view without `wait_seconds`. Cancelling the call ends the wait, not the run.
- A run that only reads and completes replies from the start or `wait` with `goal_results`: the first page of each goal step's results, as `read {step}` returns them, so its results need no further call.
- The wait limit is 50 seconds by default, under common client tool-call timeouts. A client that holds long calls can be given its own limit, by the name it gives when it connects, in `authored_composition.client_wait_ms` of `config/runtime.json`; Claude Code (`claude-code`) is given 20 minutes, so a run takes one call.

### Changed

- For a run the server carries outside the call (a plan whose set repeats the goal for each record), the start, `answers`, `confirm` and `continue` hold the call as `wait` does, instead of replying `running` at once. `status` still replies at once, with `wait_seconds`.

## 0.1.7 — 2026-12-05

Deprecated on npm on 2026-12-06: superseded; install 0.1.8 or later.

### Added

- A member of a request-body array element may be typed `dynamic_scalar`: it takes any text, number or true/false and sends it as given, and refuses an object or a list. Elsewhere in a contract the type is refused. A dataflow run (`fabric/223`) uses it for a parameter's override value, so `"west"` or `25` is sent where an object was required before.
- A corpus list entry may state `key` (one or more members, or null), `name` (or null) and `match_on`. A read goal on that list identifies its records by the key, as one value or, for a key of several members, a list of values, and by none when the key is null, and names them by `name` and `match_on`. A list entry that states none of these is read as before.

### Changed

- `operation_plan` and `operation_run` take the agent's values as given. An answer is only its value in one form (`match`, `id`, `token`, `set`, `each`, `same_as`, `value`, `file`, `branch` or `from_record`), and the goal is only `operations`. `from`, `said` and `goal.need` are gone, and a request that still sends them is refused with `arguments_invalid`. The planner no longer checks that a value appears in the person's words, so `answer_not_stated`, `answer_not_from_person` and `answer_said_required` are no longer returned. The person still reviews every value in the confirmation before anything is written.
- A value for an input or condition with allowed values that fits none of them, or several, still comes back as a question. Its likely values now come from the value given, matched word by word at separators and capitals.
- The run's `stated` list repeats back every answer by ref and binding, options, run tokens and the conditions on a read's own list (`g1/list`) included, without the person's words. Runs saved by an earlier version cannot be continued.
- An empty answer is refused when the plan is made: `null` or blank text as a `match` value or a condition value, a blank `id`, `token`, `same_as`, `file` or file-set path, a blank exact or existing value, and a list or an object as a `match` value. An answer object must hold exactly one form.
- A plan takes any number of answers, and a filter any number of conditions. The limit of 256 on each is gone.
- A plan says once, under `if_unlisted.says`, how an ID missing from a lookup's list is read; each lookup step keeps only its `if_unlisted.reads`.
- A plan states each operation's `name`, `effect`, `list`, `scope` and `paging` once under `operations`, a step no longer repeats its key as `serves`, and `written_lists` are grouped by goals like `optional`.
- A plan's `inputs` are grouped by goals like `optional`: each input carries its `member`, and its binding's `step`, `ref` and `set` name the goal's own refs without the goal; refs inside `where` keep it.
- A group of `inputs`, `optional` or `written_lists` that holds for every goal names its goals as `"all"` instead of listing them.
- When goals share steps, a plan lists those steps once, grouped like `inputs`, with `steps_grouped` saying how to read them: the step named `goal` is the goal itself, and a goal runs after the goal before it. A plan whose goals share no steps, or whose steps cannot be rebuilt exactly from the groups, lists them one by one, as before.
- A run reply lists the stated answers once, under `stated` at the top. The confirmation no longer repeats them.
- A plan lists optional inputs once for each group of goals that share them: each group of `optional` has `goals` and `inputs`, and each input its `member` in place of a ref, with a secret-input notice on it naming members the same way. Its ref is `<goal>/<member>`.

### Fixed

- A confirmation names every earlier write a step waits for, not only the first. Its `condition` lists them all, and `after` on a confirmation request is now a list of step keys instead of one key.
- A read goal with conditions on its own list names and identifies its records as the list states. With a corpus whose lists state them, tenant settings (`fabric/98`), for example, are named by `title` and identified by `settingName`, instead of being reported as having no name and no ID.
- When several parents with no ID no longer exist as their child list is read, each is reported as gone, not only the first.
- A record whose list names its records but which has no name, and is shown by its ID member, is reported as having no name also when that member is the name member itself.
- On a list with no key, two records count as the same only when they also agree on every field the request copies from the record, not only on the value the input takes.
- A record whose ID is a number or true/false is found by that ID given as text, so it can be named by ID and stays chosen when the review is checked again before it is confirmed. Before, the run asked again.
- A record chosen by its token is sent with the fields the request copies from it. Before, a shortcut chosen from candidates (`fabric/381`) stopped with `shortcutName` missing.
- Where two records with no ID in one list share a name, a resumed run and a choice made for one of them tell them apart by their content, so they are not taken for each other. If such a record's content changed in between, the person is asked again; a resumed run whose record cannot be placed by its content stays where it was saved, as before.
- An offset-paged list whose contract does not take a `$skip` of 0 is read from its first page without `$skip`. Before, listing apps as an admin (`power-bi/7`) was refused before anything was sent, because its contract asks for at least 1.
- A lookup decides which records are the same by the key its list states, not by the field the input takes. Before, of two OneLake shortcuts in one folder (`fabric/377`, key `[path, name]`), a lookup by path kept only the first and could not find the other, and a shortcut named twice in two folders could be taken without asking.
- A lookup on a list that states it has no key no longer drops records whose value differs from another's only in case or spacing. Before, of the dataflow parameters `Region` and `Region ` (`fabric/225`), a run asked for `Region ` used `Region` and reported the other as the same record returned twice; it now asks which one is meant, and the chosen one is the one written, also when the review is checked again before it is confirmed. On such a list only records that give exactly the same value are used once. A record given by ID is taken when its ID is matched exactly and another record's ID differs from it only in case or spacing, on any list; before, the run asked which one was meant.

## 0.1.6 — 2026-12-03

Deprecated on npm on 2026-12-05: superseded; install 0.1.7 or later.

### Changed

- Setup adds the people-lookup permission to a new app by default without asking, unless the user turned directory lookup off, and asks the app-creation question before the optional lookup question.
- Each setup step tells the user in one plain sentence what is needed and why, and asks short direct questions. Opening Microsoft sign-in after the sign-in option is chosen, adding SpotUltra to the client, and starting and archiving the verification chat happen without asking. Verification chats are archived, never deleted.
- Plans are smaller: child lists come as short index rows that expand on request, repeated enumerations are sent once under `value_sets`, and condition texts are sent by SHA-256. A run stopped on a set question names the expand request with its merged answers, and a goal's own conditions are repeated on its step.
- Agents need fewer round trips: the gateway passes the search limit to the catalog search, an unknown ref is refused with the plan's valid refs, plans read their stated conditions back as sentences, a call whose schema digest does not match returns the current description instead of being sent, and describe takes several tools at once.

### Fixed

- A run that took more answers, was restored after a restart, or was rechecked after a long pause no longer refuses answers that were stored as elements. Stored answers are turned back into request form before planning again, and a saved record whose answers are not an object is treated as unreadable.

## 0.1.5 — 2026-12-03

Deprecated on npm on 2026-12-03: superseded; install 0.1.6 or later.

### Added

- `spotultra-mcp app check` compares an existing own Entra app with what SpotUltra needs, from the JSON of `az ad app show --id <app-id> -o json` piped to it or named with `--file <path>`. It reports `compatible`, or each wrong setting with the expected and found value and each missing required permission with its ID, and lists the optional permissions configured (the administrator permission and the directory lookup kinds) and any unexpected ones. It exits 1 when the app is incompatible. `app check --client-id <app-id>` instead prints that one command for the app, with the absolute launcher, and runs nothing. It reads nothing from Microsoft and runs no Azure CLI command. Setup's existing-app check uses it instead of looking up permission IDs by hand.
- `spotultra-mcp app requirements` also prints each permission's ID, from the package's published-permission data.
- `spotultra-mcp onboarding --section <name>` prints one section of the setup guidance; an unknown name is an error that lists the sections.
- `spotultra-mcp selftest` checks an MCP client registration end to end without the client: it starts the gateway with the command and arguments that `status` reports as `server`, the way an MCP client starts it, with the environment of the shell it runs in, completes the MCP handshake and lists the tools. It prints JSON with `state` `pass` or `fail`, the server name and version, the tools and the registration it started, which is always the one `status` reports; on `fail` it names the stage and the reason, the server's own messages pass through on stderr, and it exits 1. Its next step names the installed program with its absolute path.
- Setup refuses a data folder inside OneDrive (personal or work, including a `Documents` folder redirected into it), Dropbox, Google Drive, iCloud Drive or Box, with `data_root_in_sync_folder`, the provider, the sync root and a suggested local folder. `--allow-sync-folder` uses it anyway with a warning, and `status` and `spotultra_status` warn about an existing install in such a folder.
- `setup --move-data` moves spotultra-data to a new location with its catalog, files, runs and installed corpus, without downloading the corpus again, and removes the old folder. When the old folder holds user files, setup asks for `--move-data` or `--leave-old-data` instead of leaving them behind; otherwise it reports the old folder under `previous_data_root` as safe to delete.
- `status` reports `install.auth_dependencies`: whether the sign-in libraries and their native modules load, and on Windows whether the DPAPI token store works. When they load, npm's notice that install scripts are not covered by `allowScripts` is informational; when they do not, it gives the error and the reinstall command.

### Changed

- Setup runs the read-only app checks right after the tenant is confirmed, so the sign-in question says whether a compatible app already exists and whether the user may create one.
- Setup ends with one closing message: it says setup is complete (or names the component the person chose to set up later), tells the person to delete the SpotUltra Setup Assistant chat now, and says where to work next.
- The setup guidance says which output holds each directory-lookup field: `granted_scopes` is in the `auth login` output, and `directory_lookup.enabled` and `directory_lookup.kinds` are in `status`. It describes this build's behaviour instead of naming earlier versions.
- `spotultra-mcp onboarding` prints the list of setup sections with their descriptions and the `setup` and `setup/rules` sections, instead of the whole guidance at once, which overflowed an agent's tool output. The guidance says to print each section with `onboarding --section <name>` when setup reaches it.

### Fixed

- Data-folder messages and command-line usage errors name the installed program with its absolute path instead of `npx spotultra-mcp`.
- `--help` shows this platform's default state home instead of the macOS one, and names the installed program instead of `npx`. The files-to-send errors no longer recommend `npx spotultra-mcp setup`, and the missing-git message names the install command for the platform.
- Printed commands quote the installed program's path and the `--data-home` folder when they contain spaces or other shell characters, so commands such as `app check --client-id` and `setup --data-home` work from paths like `C:\Users\First Last\` or `/Users/First Last/`. macOS and Linux get single quotes; Windows gets double quotes, which cmd and PowerShell both accept. On Windows, double quotes do not stop PowerShell from expanding `$` or a backtick, or cmd from expanding `%NAME%`, so a path that contains those characters still needs editing by hand before the command is run. `onboarding.server.command` must now be a bare name or path without whitespace or quotes, because no quoted executable runs in both cmd and PowerShell.

- The registration that `status` reports as `server`, and `selftest` starts, now includes `--home`, `--config` and `--data-home` when the state home, profile or data home was chosen with an option or environment variable. Before, a client registered from it started against the default state, which was not set up.
- `--directory-lookup` and every other list option accept values separated by commas or spaces, further values in the following arguments as long as each is an allowed value, the option given again for each value, and `--option=<values>`. A following argument that is not an allowed value, such as a command, ends the list. From PowerShell, the npm `.ps1` shim turns an unquoted `users,groups,service_principals` into `users groups service_principals`, which was refused. An invalid list now names the value received and the allowed values. Which options take lists, the separators and the word for no value are set in `runtime.json` → `cli.lists`.

## 0.1.4 — 2026-12-02

Deprecated on npm on 2026-12-03: superseded; install 0.1.5 or later.

### Added

- `spotultra-mcp tenant set --tenant <tenant-id>` saves the chosen tenant in the profile without signing in, keeping the profile's other settings, and records it in `spotultra-data` for the CLI. When the tenant changes, it removes the saved app ID, which belongs to the old tenant, and says so. It warns when `SPOTULTRA_TENANT_ID` overrides the saved tenant and when `spotultra-data` is not ready for the CLI record.
- `spotultra-mcp app requirements` prints, as JSON, the settings and delegated permissions an own Entra app needs, with each permission's consent class and whether it is required or optional. It reads nothing from Microsoft and runs no Azure CLI command.
- `spotultra-mcp app consent` reports, after sign-in, which of those permissions Microsoft has granted to the signed-in account for the own Entra app: each is granted, not granted or unverified with a reason, and each directory-lookup kind is summarised. It asks Microsoft silently for the account's own token, so it needs no directory-read role, never opens a browser, grants consent or runs the Azure CLI, and never reports consent it could not read as missing. It exits 1 when a required permission is not granted.

### Changed

- Setup guidance follows the public install order: data folder, sign-in, adding the MCP to the client, the optional CLI, then a new `setup/verify` section last. The setup chat no longer calls `spotultra_status` or starts verification sessions before then.
- Setup guidance uses the new commands instead of hand edits: `tenant set` replaces writing `profile.json`, `app requirements` supplies the expected app settings and permission names, and the CLI's `catalog init --data-root` replaces writing its `settings.yaml`. In Claude Code with sandboxing on, the CLI step grants write access to the CLI's settings folder as well as the data folder. The app's name, sign-in audience and redirect in the setup pages come from the packaged app settings, and the directory-lookup page uses `app consent` instead of Azure CLI reads of the app's consent grants. For an existing app, setup now signs in first and asks about the optional Groups and Applications lookups only when `app consent` shows them not granted, so missing administrator consent for a lookup shows after the first sign-in.
- Verification runs the CLI's `doctor --json` and the required read-only `connections --tenant --json` check. It replaces the helper that imported CLI internals and treated a synthetic run's `run_unknown` reply as a pass; this needs a CLI release that has `doctor` and `catalog init --data-root`.
- OneLake requests find each item's endpoint through Microsoft's endpoint lookup. SpotUltra connects only if the returned endpoint is inside the permitted origin, path and token audience. Microsoft endpoints can also be admitted by configured origin patterns, such as OneLake's regional hosts.
- Server search lists every server by default. When a search finds nothing, the reply says how to search again.
- The instructions add a OneLake page and route questions to Microsoft Learn more clearly. `spotultra_instructions` accepts a registered CLI's topic.
- The README is rewritten around what SpotUltra MCP adds and how to get started. The docs now match the code and the public release.
- Dependencies updated: `@azure/msal-node` 7.2.3, `@azure/msal-node-extensions` 5.6.3, `undici` 8.14.0, `stream-json` 3.9.0 and `@types/node` 26.6.11. The lockfile's `cross-spawn` is now 7.1.2, for GHSA-ghv9-86vm-4v8m. The GitHub Actions are on their current major versions.

### Fixed

- Windows: large values use the upload spool again. Node reports every writable Windows folder as mode 0666, so the Unix permission check always failed and spooling turned itself off, which kept large values in memory. On Windows the mode check is now skipped. The real-folder, no-link and identity-marker checks still apply.
- Windows: the direct-endpoint key file can be read only by the current user.
- Windows path handling: file URLs and `--import` preloads are converted with `fileURLToPath` and `pathToFileURL`, boundary-check paths are reported with forward slashes, and text files are checked out with LF line endings.
- Tests: temp folders are removed only after the runtime that holds the write journal closes. Before, an EBUSY on Windows kept the streaming-upload test running until the 30-minute job limit. The upload memory sampler now stops when its test does. The journal stress test is sized to the busy timeout. The Windows ACL test resolves SDDL account aliases. The two corpus-wide sweeps get a time budget sized to the corpus.

## 0.1.3 — 2026-12-01

### Changed

- Regression tests now cover complete saved inventories, expanded child predicates and metadata, retained-history coverage, and current setup and status guidance. Superseded plan-size and child-description restrictions have been removed from the tests.

### Fixed

- Keep the CLI instruction separator in instruction configuration, preserving rendered guidance and satisfying the source-literal check.
- Wait for transient SQLite write-journal locks and report structured storage failures without exposing local paths or write contents.
- Preserve the original write outcome and durable protection against duplicate sends when journal settlement fails.

## 0.1.2 — 2026-11-30

Deprecated on npm: superseded; install 0.1.3 or later.

### Changed

- License changed to Apache 2.0, with package metadata, license text and notices included in the distribution.
- Setup reuses a verified compatible existing app without a redundant confirmation, retains people lookup by default unless explicitly excluded, checks existing consent before optional lookup choices, and verifies each intended lookup kind.

### Fixed

- Include the explicit copyright owner and year in the license file, replacing the appendix template fields.
- Publish the local npm tarball using an explicit relative path so npm does not interpret it as a GitHub repository.

- Graph-only sign-in no longer inherits consent scopes for unrelated Microsoft services. Interactive sign-in keeps `.default` consent separate from explicit permission scopes.
- Full sign-in refreshes optional-resource tokens so newly granted Graph permissions can be checked without a routine logout. Normal tool operations retain silent token caching.
