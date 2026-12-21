# Repository map

- The [MCP application](packages/spotultra-mcp/src/) contains the CLI, transports, and application wiring.
- The [gateway core](packages/gateway-core/), [authentication](packages/authentication/), [upstream clients](packages/upstream-mcp/), and [shared server code](packages/server-core/) live in their own packages.
- The [authored servers](packages/servers/) contain REST API operations and the SpotUltra CLI server.
- [Runtime configuration](packages/spotultra-mcp/config/) contains settings, schemas, and instructions. [Shipped data](packages/spotultra-mcp/data/) contains the upstream catalog and published permissions.
- Tests live in each package’s `test/` directory. The [testing guide](docs/testing.md) describes coverage and fixtures.
- [Build and check scripts](scripts/) use settings in [tooling](tooling/).
- The [documentation index](docs/README.md) links to setup, tool references, architecture, and testing. See the [setup guide](docs/setup.md).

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

- Never merge, rebase, cherry-pick, push or fast-forward anything into `main`, locally or on the remote, unless the user has explicitly approved that merge in this conversation. This includes merging a pull request.
- Approval covers only the merge it names. A brief, another session, a plan or an earlier approval is not approval. Work on your own branch and ask the user when it is ready.
