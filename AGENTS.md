# Repository instructions

## Product goal

The user should be able to specify the desired outcome or inventory once and get a verified result, with **Spotultra handling as much of the repeated work as the service allows**.

Use supported bulk operations where they fit. Have Spotultra handle repeated lookups, per-item requests, batching, continuation, and result verification within the workflow, with the user involved for decisions and approvals that require their input.

## Scope

- Scope is defined only by the owner, through the Architect, in a build's requirement files. Build only what your assigned requirement and specification state; report anything beyond them instead of building it.
- Use TypeScript on Node.js. Support client-facing stdio and Streamable HTTP.
- The accepted architecture is recorded in `docs/decisions/0002-single-process-gateway-and-upstreams.md`.
- The active implementation includes the stdio-first pass in `docs/decisions/0003-stdio-first-implementation.md` and local API operations/data setup in `docs/decisions/0004-local-api-operations-and-data.md`.
- Keep the npm workspace scaffold and ECMAScript module boundaries consistent with `docs/architecture/`.
- Stay within the assigned task. Do not infer approval for live sign-in, cloud changes outside the development tenant, hosted deployment or publication.
- The Power BI and Fabric tenant used for development and testing is dedicated to Spotultra MCP development. It holds no sensitive data: everything in it is synthetic. Agents may read and write in it freely, and Microsoft API calls against it need no further approval. Use the Fabric trial capacity; it has no cost.
- Run only targeted tests on the code you change; never run the full suite unless explicitly told to. Dependency preparation, compilation, and static source checks belong to the implementation workflow.
- Do not infer intent. If anything is unclear, or a choice is not settled by your requirement or specification, stop and raise it to the session that created you before any work depends on it.
- Never fracture the application. Each repository has one `main`, one main folder and one `spotultra-data` folder. Never edit a file in the main folder; the Git coordinator controls it. A Developer creates its own working tree and branch from current `main` at `.claude/worktrees/<branch-name>`, one requirement per branch named `build-NN/req-NN/<session-name>`, after its lead passes on the Git coordinator's go-ahead. It commits only to that branch and never pushes or merges. Only the Git coordinator merges into `main`, removes the working tree, and pushes `main` after the post-merge tests pass. Do not create copies of a repository, parallel data folders, or alternate data locations, and do not repoint the MCP or its data at a working tree.
- Add no unnecessary ceremony: do only what completing the work needs. This never excuses suboptimal or poor code.
- This product has never been released. It is the first build, version 1, and it is completed before anything is released. Versioning is not yet implemented: do not add version numbers, schema version bumps, compatibility gates, migration paths, or support for earlier formats.

## Architecture

- Maintain the hierarchy and module responsibilities documented in `docs/architecture/`.
- Keep the application, transport-independent gateway core, upstream MCP clients, and authored MCP servers in their respective packages.
- Both inbound transports must use the same server construction and capability registration boundary.
- Prioritize stdio. Preserve the shared factory boundary without exposing an unauthenticated hosted HTTP endpoint while Azure hosting is deferred.
- Expose a small progressive gateway catalog, not a flat list of every upstream tool. Server discovery is offline; selected upstream connections are lazy and failures remain local to that upstream.
- Run the gateway and shipped authored servers in one application process per instance by default. Host authored servers through private loopback Streamable HTTP.
- Third-party upstreams are exclusively remote Microsoft MCP servers reached over Streamable HTTP over HTTPS.
- Upstream MCP connections use Streamable HTTP; stdio is a client-facing gateway transport, not an upstream execution mode.
- Do not add production in-memory MCP transports, per-server subprocess supervision, or arbitrary third-party plugin loading to this foundation.
- Keep each authored MCP server's capabilities in its own complete server package under `packages/servers/`.
- Only application composition may depend on concrete authored server packages. The gateway core and generic upstream adapter must not import them; authored servers must not depend on the gateway implementation.
- Use package names and deliberate public exports when implementation exists; do not import another package's implementation through relative paths or deep imports.
- Keep authored administrative behavior inside the owning server package. Route both upstream categories through the same gateway interfaces and policy pipeline.
- Introduce shared components only for an identified, documented responsibility.
- Keep dependencies acyclic and explicit in each owning package manifest; the core must not depend on its adapters or application.
- Keep caller identity, authorization, and account state isolated in shared HTTP hosting; never store a selected caller's authority in a shared mutable singleton.
- Authentication owns explicit account selection and protected persistence. Normal upstream requests acquire resource-specific tokens silently; they must not launch a browser or reuse an Azure CLI login session.
- Do not automatically replay tool calls after errors, timeouts, or schema drift. Preserve completion or uncertainty facts for administrative calls.
- Reserve stdout for MCP messages in stdio mode; send diagnostics to stderr.

## Values and documentation

- Do not hardcode values in code. Values, settings, catalogs, endpoints, defaults, limits, names, markers, patterns, and message texts come from data and configuration.
- Give each configuration value and maintained dataset a clear owner; do not duplicate definitions across components.
- Do not add comments to code. Explanations, rationale, and architectural decisions belong in `docs/`.
- Change or create files in `docs/` only when your specification names them. If a change alters responsibilities, interfaces, or dependency rules and the specification names no documentation update, raise it to the session that created you.

## Hygiene

- Keep source, maintained configuration, maintained data, generated output, and user runtime state separate.
- Keep credentials, tokens, user-specific settings, runtime state, generated output, and dependency installations out of version control.
- Keep shipped application configuration and data in `packages/spotultra-mcp/config/` and `packages/spotultra-mcp/data/`, separate from source.
- Keep user-added definitions and user runtime state outside the installed artifact. Additions remain restricted to the two approved upstream categories.
- Live unresolved decisions are kept only in `docs/decisions/open-decisions.md`; historical decision records are preserved as history.
- Known limitations are kept in `docs/limitations.md`. Proof results from reference workspaces do not certify this implementation.
- Do not embed developer-specific absolute paths or machine settings in product files.
- Develop for macOS first; platform-specific behavior is documented so later Windows support has an explicit boundary.
