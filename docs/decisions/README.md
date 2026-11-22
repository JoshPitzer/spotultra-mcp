# Architecture decisions

This directory records agreed decisions and their rationale. Historical records describe the decisions at their recorded time; they are not live lists of unresolved choices.

| Record | Status |
| --- | --- |
| [0001: Node.js and dual MCP transports](0001-nodejs-and-mcp-transports.md) | Historical initial foundation; current terminology, source language, and topology are superseded by 0002. |
| [0002: Single-process gateway and upstreams](0002-single-process-gateway-and-upstreams.md) | Accepted current architecture. |
| [0003: Stdio-first implementation](0003-stdio-first-implementation.md) | Active first-pass implementation choices and boundaries. |
| [0004: Local API operations and product data](0004-local-api-operations-and-data.md) | Owner-authorized first authored server, private hosting, and future Azure Storage boundary; operations, DAGs and shipped-definition setup superseded by 0005; data-directory location superseded by 0006. |
| [0005: Corpus-driven API operations](0005-corpus-driven-api-operations.md) | Accepted: the external reference corpus is the only operation format; config is compiled-in JSON; hardening deferred. Setup layout superseded by 0006; corpus-root default and setup scope superseded by 0009. |
| [0006: User data directory and file downloads](0006-user-data-directory-and-downloads.md) | Accepted: one user-chosen `spotultra-data` directory with no default; file downloads are saved there as plain files. |
| [0007: Installation from one published package](0007-published-package-installation.md) | Direction set by the owner, not implemented: users install one published npm package and need only Node.js; name, registry, license and corpus delivery remain open. |
| [0008: Planned operation chains from corpus value sources](0008-planned-operation-chains.md) | Accepted design, implemented with offline tests: backward chains computed from the corpus's value-source layer, run by `operation_run`; answers the open DAG question without authored definitions. |
| [0009: Corpus installed from git into spotultra-data](0009-corpus-installed-from-git.md) | Accepted: setup installs only the corpus content from its git repository into `spotultra-data/_operations`, validated before use and updated only on request; it is the default corpus root, and the official corpus repository is the shipped default. Supersedes the corpus-root default of 0005 and extends 0006. |
| [0010: Retired operations kept in the corpus](0010-retired-operations.md) | Accepted: a withdrawn operation keeps its ID and folder, is marked `retired` in `index.json` with its replacement, and is found by search but refused for calling; no version change. |
| [0011: In-kind lists](0011-in-kind-lists.md) | Implemented: a corpus file declares lists on different planes that return the same records; a plan that reads one also reads the other, merges by key, reports what it could not read, and withholds writes for records found only on the other plane. |
| [0012: Named sign-in scopes](0012-named-sign-in-scopes.md) | Implemented, offline suite passed, verified live (a guest account that is not an administrator signed in; granted scopes shown in a refusal report): in the own-app mode sign-in asks by name for the permissions a user can consent to and never for an administrator permission, so administrator consent is not a condition of signing in. |
| [0013: IDs outside their list](0013-ids-outside-their-list.md) | Implemented, offline suite passed, verified live: an identity given by ID that its list does not return is used when a read of the record, or of a list under it, succeeds; every such use is reported, and a write target needs the record read. |
| [0014: List elements and record parents](0014-list-elements-and-record-parents.md) | Implemented, offline suite passed, verified live: one stated value is placed in every element of a filled list and is never dropped; an unanswered parent is taken from each selected record where the corpus declares the record carries it. |
| [0015: List reads cut short and repeated records](0015-list-reads-cut-short-and-repeated-records.md) | Implemented, offline suite passed, built, verified live (the in-place wait for a throttled page offline only): a throttled page is waited for in place, and a read Microsoft keeps throttling pauses the run; a list still cut short stops naming Microsoft's answer and what was read; a record a list returns twice is used once. |
| [0016: Capability gaps](0016-capability-gaps.md) | Records the original design for matching requests to declared capability gaps. The current server validates the optional corpus file and reports its state. See [the current tool reference](../development/api-operations.md#tools). |
| [0017: Content passed between operations by reference](0017-content-by-reference.md) | Implemented, offline tests only: a compose input may point at a saved response, a plan carries content a read returns into a later goal's body, and reviews show long text as size and SHA-256. |
| [0018: An optional directory lookup](0018-directory-lookup.md) | Implemented, offline tests only, no Graph sign-in made: an optional `graph` sign-in the user chooses at setup, a lookup of a principal's object ID by name through three Graph lists, sent as the list's own filter, and a plan that says when the lookup is not enabled. |
| [0019: Carrying on past refused records in a set](0019-carrying-on-past-refused-records.md) | Implemented, offline tests only: at the confirmation the person may choose to pass over a record the service refuses; an uncertain outcome and a configured number of refusals in a row still stop the run, nothing is sent twice, and the result names every record that is not done with the reason. |
| [0020: One-time steps before a set, and lookups after a write](0020-one-time-steps-and-lookups-after-a-write.md) | Implemented, offline tests only: goal operations that run once may precede a set and hand it a value, confirmed first and never passed over; a lookup of named records may wait for such a write; after a write a run takes only the token answer to its open question, and an expired confirmation is renewed with `continue`. |
| [0024: An Azure SQL Database sign-in resource](0024-azure-sql-sign-in-resource.md) | Implemented at the owner's direction, built, offline tests not run, no sign-in made: the own app carries Azure SQL Database `user_impersonation` and sign-in adds a required `sql` resource; the token is sent only by the SQL token fill of [0025](0025-sql-token-fill.md). |
| [0025: The SQL token fill](0025-sql-token-fill.md) | Implemented at the owner's direction, built and checked, offline tests not run, not tried live: the server fills the signed-in user's Azure SQL token into the fields the corpus declares with `credential_input.sql_token`, at send time, behind a placeholder, with the corpus's conditions, Microsoft's error text withheld and replies scrubbed. |
| [0028: Discriminators scoped to a branch of another](0028-scoped-discriminators.md) | Implemented, offline tests only: a contract discriminator may carry `scope` (the enclosing discriminator's `path` and the `values` of its branches), and is then checked and asked only under those branches; elsewhere the branch in force of the nearest enclosing discriminator governs its members, in requests, responses and plans. |
| [0029: Undeclared response bodies and writes Microsoft applied](0029-undeclared-bodies-and-applied-writes.md) | Implemented, offline tests only: a body sent where the variant declares none is set aside and saved (`undeclared_body`); every response contract violation carries a diagnostic; a 2xx write, and the followed long-running operation of an accepted write, is never a plain error, keeps its status, outcome and diagnostic, and says it was applied; the uncertainty record is kept only where the outcome is unknown, and `successful_write_response` is set only for write operations. The CLI consequence is superseded by 0030. |
| [0030: A CLI change the tenant applied whose reply cannot be read](0030-cli-change-with-an-unread-reply.md) | Implemented, offline tests only: a CLI change answered with a 2xx whose reply cannot be read is settled at once by the check made after an interruption, as `completed`, `failed` with `change_not_made` or `uncertain` with `work_interrupted`, and the step's entry keeps the reply as `unread_reply`. |

Maintain unresolved implementation choices only in [open-decisions.md](open-decisions.md) and link to that file from other documents. Do not reintroduce settled requirements as open questions.

Create a separate Markdown record for each decision, using a sequential number and descriptive filename.

Each record should state:

- Status and date.
- The requirement or problem being addressed.
- The decision and its scope.
- Alternatives considered and reasons for the choice.
- Consequences and affected component boundaries.
- Any decision it supersedes.

Keep unresolved questions explicit and preserve the distinction between a proposal and an agreed decision.
