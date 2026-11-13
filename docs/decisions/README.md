# Architecture decisions

This directory records agreed decisions and their rationale. Historical records describe the decisions at their recorded time; they are not live lists of unresolved choices.

| Record | Status |
| --- | --- |
| [0001: Node.js and dual MCP transports](0001-nodejs-and-mcp-transports.md) | Historical initial foundation; current terminology, source language, and topology are superseded by 0002. |
| [0002: Single-process gateway and upstreams](0002-single-process-gateway-and-upstreams.md) | Accepted current architecture. |
| [0003: Stdio-first implementation](0003-stdio-first-implementation.md) | Active first-pass implementation choices and boundaries. |
| [0004: Local API operations and product data](0004-local-api-operations-and-data.md) | Owner-authorized first authored server, private hosting, and future Azure Storage boundary; operations, DAGs and shipped-definition setup superseded by 0005; data-directory location superseded by 0006. |
| [0005: Corpus-driven API operations](0005-corpus-driven-api-operations.md) | Accepted: the external reference corpus is the only operation format; config is compiled-in JSON; hardening deferred. Setup layout superseded by 0006. |
| [0006: User data directory and file downloads](0006-user-data-directory-and-downloads.md) | Accepted: one user-chosen `spotultra-data` directory with no default; file downloads are saved there as plain files. |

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
