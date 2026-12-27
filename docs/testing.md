# Build and test SpotUltra MCP

These steps are for work on a source checkout. The public installation flow is described in the [setup guide](setup.md).

## Local build and tests

From the repository root, use Node.js 26, npm 11, Git, and Python 3.11 or later with PyYAML.

```sh
npm ci
npm run build
npm run check:boundaries
npm run check:source
npm run check:literals
python3 scripts/check-source-config.py
python3 scripts/cli-exchange.py check --corpus ../spotultra-corpus
SPOTULTRA_TEST_CORPUS_ROOT="$PWD/../spotultra-corpus" python3 scripts/test/cli-exchange.test.py
node scripts/check-npm-release.mjs
```

The exchange check compares the CLI configuration with the reviewed corpus checkout. When the shared protocol or layout changes, regenerate it with `python3 scripts/cli-exchange.py build --corpus ../spotultra-corpus` and review the resulting `packages/servers/cli/config/shared/exchange.json` diff.

The build compiles the workspaces, bundles the CLI, and links the local `spotultra-mcp` executable. The checks cover package boundaries, source conventions, and configured literal rules. `check-source-config.py` parses the workflow, configuration and data files, and `check-npm-release.mjs` checks the published package's name, version and repository; the Source checks workflow runs both.

From a built checkout, `npx spotultra-mcp onboarding` prints the local setup workflow and `npx spotultra-mcp status` checks readiness.

Run a targeted test after building. For example, the setup tests use temporary directories and a local npm registry that serves fixture packages.

```sh
node --experimental-test-module-mocks --test packages/spotultra-mcp/test/setup-corpus.test.mjs
```

Run the package suites with an explicit corpus path so every test sees the same checkout.

```sh
SPOTULTRA_TEST_CORPUS_ROOT="$PWD/../spotultra-corpus" npm test
```

Set `SPOTULTRA_TEST_CORPUS_ROOT` to the absolute path of your corpus checkout if it is elsewhere. That folder must contain `index.json`. Local tests use fixtures, mocked Microsoft calls, and loopback HTTP listeners. These tests leave browser sign-in, OS credential storage, and live Microsoft endpoints to release verification.

## Test a release package

Install the exact release tarball into an empty npm prefix outside the checkout, with dependency scripts enabled: pass `--ignore-scripts=false --allow-scripts=@azure/msal-node-extensions,keytar` to `npm install`. Run the installed `spotultra-mcp/verify-auth.mjs` with Node and require exit code zero. Linking the checkout’s dependencies into the extracted bundle invalidates this check.

On a clean machine, start outside the source checkout and follow the website installation guide at https://www.spotultra.com/install.md. Verify the installed executable, corpus download, Microsoft browser sign-in, and MCP registration. Confirm `spotultra_status` reports operational after restarting the client. Repeat for each operating system the release will support.

For corpus promotion and Windows failure diagnostics, run the focused `corpus-promote.test.mjs`, `corpus-install.test.mjs`, and `setup-corpus.test.mjs` files after building. They cover bounded transient retries, non-retryable errors, destination preservation, partial setup, safe diagnostics, cleanup failure and retry recovery. Windows-specific native behavior still needs verification on Windows.
