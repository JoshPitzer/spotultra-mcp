# Contributing to SpotUltra MCP

This repository contains the MCP application, its gateway and authentication packages, and the built-in servers. For installing and using SpotUltra, see the [setup guide](docs/setup.md).

## Report an issue

Include the MCP version or source commit, operating system, Node.js version, and MCP client. Describe the command or tool call, the steps to reproduce it, and what you expected to happen. Remove credentials, access tokens, tenant identifiers, and private data from examples and logs.

## Submit a change

1. Find the owning package in the [repository map](AGENTS.md). The [architecture docs](docs/architecture/README.md) explain how the gateway, authentication, upstream clients, and built-in servers fit together.
2. Run the build, relevant checks, and tests for the behavior you changed. The [testing guide](docs/testing.md) gives the commands and explains when a local corpus is needed.
3. Describe the behavior change and list what you verified in the pull request. Docs and the [changelog](CHANGELOG.md) are updated once, when the change is ready to merge into `main` (see [Before you push](#before-you-push)), not for each commit along the way.

Changes to Microsoft operation definitions belong in the [SpotUltra corpus](https://github.com/JoshPitzer/spotultra-corpus).

## Before you push

Complete every item before opening a pull request for `main` or publishing to npm. Merging does not publish a release; publishing follows [release preparation](docs/releasing.md).

1. **Review the diff.** Run `git status` and `git diff --staged`, and stage only the files the change needs. Leave out local notes, dated reports, raw live responses, credentials, tokens, tenant identifiers and local paths.
2. **Run the static checks.** All must pass.

   ```sh
   npm run build
   npm run check:boundaries
   npm run check:source
   npm run check:literals
   python3 scripts/check-source-config.py
   node scripts/check-npm-release.mjs
   ```

3. **Run the tests.** For a code or configuration change, run `npm test` with a sibling `spotultra-corpus` checkout; the [testing guide](docs/testing.md) describes the setup. For a documentation-only change, check the affected links, paths and commands instead.
4. **Update the docs and changelog.** Update the documentation the merged change affects, and add changes users will notice under **Unreleased** in [CHANGELOG.md](CHANGELOG.md). Describe the net result going into `main`, not the intermediate steps, experiments or reverts made during development.
5. **Coordinate the other repositories.** Changes to tool names, request or response shapes, shared file layouts or run behavior need matching work in `spotultra-cli`; operation definitions change in `spotultra-corpus`. The MCP and the corpus ship together: a change that needs both lands in both repositories before either is released. Merge a corpus change the MCP depends on first, then set the `SPOTULTRA_CI_CORPUS_REF` repository variable to that corpus commit, before opening the MCP pull request: its CI reads the variable when it starts.
6. **Maintainer only: switch the evaluation profile back to standard.** If you keep the evaluation template (`_evaluation/_instructions/_scoring/_question-research/_template/`, beside your spotultra-mcp checkout), it must start the standard install, not a worktree build, before any push to `main` or npm publish, so that later evaluation runs test the install users get. From `_template/`, run `python3 -I _tools/switch-mcp.py standard` and confirm that its output reports both the template's and the live `mcp.json` as `standard`.
7. **Push and confirm.** Push the branch once, open the pull request and confirm that its checks passed with `gh pr checks <number>`. They do not run again after the merge. If push protection blocks the push, follow [secret scanning](docs/security-scanning.md); never bypass it for a real credential.
