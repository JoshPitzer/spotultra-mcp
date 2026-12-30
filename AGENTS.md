# Repository map

- The [MCP application](packages/spotultra-mcp/src/) contains the CLI, transports, and application wiring.
- The [gateway core](packages/gateway-core/), [authentication](packages/authentication/), [upstream clients](packages/upstream-mcp/), and [shared server code](packages/server-core/) live in their own packages.
- The [authored servers](packages/servers/) contain REST API operations and the SpotUltra CLI server.
- [Runtime configuration](packages/spotultra-mcp/config/) contains settings, schemas, and instructions. [Shipped data](packages/spotultra-mcp/data/) contains the upstream catalog and published permissions.
- Tests live in each package’s `test/` directory. The [testing guide](docs/testing.md) describes coverage and fixtures.
- [Build and check scripts](scripts/) use settings in [tooling](tooling/).
- The [documentation index](docs/README.md) links to setup, tool references, architecture, and testing. See the [setup guide](docs/setup.md).

## Before you propose or change anything

Understand how the system is built first. Read, then propose, then build, in that order.

- **Understand the established architecture.** Read the [architecture docs](docs/architecture/README.md), then the code that does the thing you want to change, and trace it end to end. Start from what exists. If you have not read the code behind a claim, say it is unchecked.
- **Respect the modules and their hierarchy.** Each module has one job: put new work in the module that owns that job, not where it is easiest to add. Dependencies go one way. In `packages/servers/api-operations/src` the order is `protocol`, `planning`, `runs`, `composition` and `runtime`, `server`, `index`, and a folder imports only from folders before it. Packages import each other only through their public entry point. Give a class only the narrow dependencies it needs.
- **No hardcoded values.** Code holds logic, not facts. Names, limits, codes and messages belong in the package's `config/`; facts about Microsoft operations belong in the corpus. Never name a specific operation, field or list in the code. Solve the general problem, and check a design against every case in the corpus, not only the example that raised it.
- **No comments in code,** tests included. Make the code clear through names and structure, and put reasons in the docs.
- **Keep it hygienic.** No duplicates, dead code, workarounds or arbitrary limits. Fix a defect at its source and check everything that shares it. Clean up what your work leaves behind.
- **Do what was asked,** all the way through, and nothing extra.

`npm run check:boundaries`, `check:source` and `check:literals` enforce the module, comment and literal rules. Passing them is the minimum, not proof of a good design.

## When to run tests

- Research, investigation, review and questions only read the repository. They never run tests, checks or builds: not for a baseline, not to show that nothing regresses, and not because a brief asks for it. Report findings with file references instead.
- When you brief another session or subagent for research, do not ask it to run tests or checks.
- If research turns into a prototype, run only the test files that cover what changed, for example `node --experimental-test-module-mocks --test packages/<package>/test/<file>.test.mjs` after building. Run the full `npm test` only before committing a change meant for `main`, or when the user asks.

## Docs and changelog

- On a development branch, do not update `CHANGELOG.md`, `CONTRIBUTING.md` or other documentation as you go. Development involves many changes, tests and reverts that these files should not record.
- Update them once, when preparing a merge into `main`, and only for the net change that merge brings. See [Before you push](CONTRIBUTING.md#before-you-push).

## Backward compatibility

- SpotUltra MCP is in major version 0. Until it reaches major version 1, do not engineer backward compatibility: no optional fallback, tolerance for an older shape, deprecation period or migration path, in code, configuration, replies or tests.
- The MCP and the operations corpus ship together. A change that needs both lands in both repositories, and neither is designed to work with an older copy of the other.

## Merging into main

- **One pull request, one CI run per release.** When a change will be released, put the version bump, the lockfile and the dated changelog heading in the same pull request as the change, before its first push. Never open a second pull request only for the version: it repeats the full CI on code that already passed. The full CI runs on the pull request only, so run every check and test locally before its first push, and push the corpus and set `SPOTULTRA_CI_CORPUS_REF` before opening it. Before opening any pull request for `main`, ask the user whether it is a release and for which version.
- Never merge, rebase, cherry-pick, push or fast-forward anything into `main`, locally or on the remote, unless the user has explicitly approved that merge in this conversation. This includes merging a pull request.
- Approval covers only the merge it names. A brief, another session, a plan or an earlier approval is not approval. Work on your own branch and ask the user when it is ready.
