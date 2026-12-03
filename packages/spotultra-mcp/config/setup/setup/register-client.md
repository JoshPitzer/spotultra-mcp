Explain the purpose before registration: **“I’m connecting SpotUltra to your assistant so it can find and use SpotUltra in your working chats.”** Keep configuration keys, executable paths and registration readback as supporting evidence. Explain a required reload as loading the newly installed connection, and request a user action only when supported tools cannot complete it. Do not describe a saved registration as proof that a working chat has loaded it.

Needed only when Spotultra MCP is not yet registered in the user's MCP client.

1. Run `{program} status` and read `server`. It is the entry to register: `name`, `command` and `args`, where `args` starts with the absolute path of the installed program. Use the values exactly as printed. Do not replace them with the `spotultra-mcp` command, a package runner or a relative path: those depend on the folder and shell the client starts in, and may start another version.
2. **Ask** the user which MCP client to register it in, and for permission to add this one entry to that client's configuration. If you are running inside an MCP client yourself, propose that one.
3. Register it: `setup/register-client/claude-code` for Claude Code, including Claude Code in the Claude desktop app, `setup/register-client/other-clients` for any other client.
4. If the client reports that it cannot find `node`, use its absolute path. On Windows PowerShell, get it with `(Get-Command node.exe -CommandType Application).Source`. In a POSIX shell, use `command -v node`.
5. Keep the setup session open through the optional CLI decision and setup. Do not call `spotultra_status` or start a verification session here: a client does not load a server added during a chat, and an entry in the client's configuration does not prove a chat loaded its tools. `setup/verify` checks that, last, in a fresh verification session.

Next: `setup/cli`.
