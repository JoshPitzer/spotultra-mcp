# Contributing to SpotUltra MCP

This repository contains the MCP application, its gateway and authentication packages, and the built-in servers. For installing and using SpotUltra, see the [setup guide](docs/setup.md).

## Report an issue

Include the MCP version or source commit, operating system, Node.js version, and MCP client. Describe the command or tool call, the steps to reproduce it, and what you expected to happen. Remove credentials, access tokens, tenant identifiers, and private data from examples and logs.

## Submit a change

1. Find the owning package in the [repository map](AGENTS.md). The [architecture docs](docs/architecture/README.md) explain how the gateway, authentication, upstream clients, and built-in servers fit together.
2. Run the build, relevant checks, and tests for the behavior you changed. The [testing guide](docs/testing.md) gives the commands and explains when a local corpus is needed.
3. Describe the behavior change and list what you verified in the pull request. Update the relevant docs and add a note under **Unreleased** in the [changelog](CHANGELOG.md) for changes users will notice.

Changes to Microsoft operation definitions belong in the [SpotUltra corpus](https://github.com/JoshPitzer/spotultra-corpus).
