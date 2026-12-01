# SpotUltra MCP changelog

This changelog records user-visible changes by published npm version.

## Unreleased

- Prepare public beta 0.1.0 with user-facing README copy, registry publishing metadata, security-reporting guidance and manually initiated publishing workflows. This version has not been published.

- MCP 0.0.3 reports corpus filesystem failures with sanitized stage, operation, error code and local paths, retries transient Windows promotion failures with bounded delays, and exposes overall setup completion separately from data readiness. Windows installation guidance validates Python candidates, checks pipx PATH and separates installation from persistent execution approval.

- MCP 0.0.2 ships an installed-package check for native authentication dependencies. The setup and upgrade instructions cover the install scripts required for Keychain access on macOS.

- The initial rebuilt distribution was assigned version 0.0.1 rather than reusing 0.0.0, so package identity distinguishes that release.

The first public npm release is pending.

- Installation guidance resolves supplied package locations and current-user paths on each machine, asks for storage and identity choices without developer defaults, and keeps test history out of the installation procedure.

- Setup walks through one decision at a time in visible chat, executes the chosen step before asking later questions, and avoids hidden question forms or “pending prompts” status-only responses.

- The setup session names itself SpotUltra Setup Assistant and deletes the verification sub-sessions it created after collecting results and completing their dependencies.

- Codex CLI setup offers persistent approval of the exact installed SpotUltra executable outside the shell sandbox, without a custom profile or repeated filesystem/network grants. Other sandboxed clients request the chosen data root as one directory.

- Setup coordinates verification in a fresh separate sub-session, collects its results automatically, and distinguishes it from a subagent. Manual chat creation and result relaying are a fallback only when the host lacks the required capability.

- Set up a local MCP client and sign in to Microsoft Fabric and Power BI through the browser.
- Discover and call Microsoft MCP tools through the SpotUltra gateway.
- Install the API reference corpus during setup. Use it to find REST operations and review plans for multi-step tasks.
- Register the optional local CLI so MCP advertises its supported work only when a selected installation is present.
