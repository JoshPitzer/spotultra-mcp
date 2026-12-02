# Changelog

Every release is recorded here, newest first. Changes not yet released are listed under **Unreleased**.

## Unreleased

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
