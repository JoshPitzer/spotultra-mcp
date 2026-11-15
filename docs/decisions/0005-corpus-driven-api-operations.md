# Corpus-driven API operations

Status: accepted by the owner. Supersedes the operation, DAG, shipped-definition and setup parts of [0004](0004-local-api-operations-and-data.md). Its setup layout is superseded by [0006](0006-user-data-directory-and-downloads.md). Its corpus-root default and setup scope are superseded by [0009](0009-corpus-installed-from-git.md): setup installs the corpus, which is the default root.

Date: 2026-11-12.

## Problem

The first `api-operations` server carried its own definition format, five hand-authored operations, a DAG layer, an import pipeline, a copied corpus with a digest manifest, and shipped-definition provisioning. The maintained reference corpus already describes every Fabric, Power BI and OneLake operation. The second format duplicated it, covered a small part of it, and needed digest, manifest and copy machinery to stay consistent.

## Decision

- The reference corpus is the only operation format. The server is a generic interpreter of it. An operation's identity is its corpus location `<plane-directory>/<number>`; no other identifiers, manifests or indexes are introduced for what the corpus expresses.
- The corpus is external. The application supplies a configured corpus root (`--corpus-root`, `SPOTULTRA_CORPUS_ROOT`, or profile `corpus_root`, in that order) with no built-in default. The package never embeds a corpus path, and the artifact does not ship the corpus.
- Custom definitions, the five hand-authored operations, the DAG layer and its tools, the import scripts, the in-package corpus copy and its manifest, and shipped-definition provisioning are removed. `setup` only creates the user and runtime namespaces.
- The server exposes seven tools: `operation_search`, `operation_hierarchy`, `operation_describe`, `operation_form`, `operation_compose`, `operation_send` and `operation_call`. Writes are composed and then sent once by digest; reads may be called or sent directly.
- Package configuration is JSON under `config/<module>/`, mirrored by `src/<module>/config.ts`, and compiled into the build. There are no runtime config loaders or config schemas.
- Source holds no data literals; `npm run check:literals` enforces this for `api-operations`.
- Production hardening (validation layers, budgets, integrity digests, retention and similar) is deferred.

## Alternatives

- Keep the custom format and import more operations into it: rejected; it duplicates the corpus and needs integrity machinery to stay consistent.
- Ship a copy of the corpus inside the artifact: rejected; it needs digest verification and makes the artifact carry a dataset maintained elsewhere.

## Consequences

- The corpus path has no tests and the operation executor has not been run against live services. See [limitations](../limitations.md).
- DAGs are not available.
- Existing data homes may still hold the old `manifest.json` and `shipped/` directory; the application ignores them.
- Private hosting, authentication binding and the future Azure Storage boundary from 0004 are unchanged.
