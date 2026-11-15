Needed only when Spotultra MCP is not yet registered in the user's MCP client. If you already reach Spotultra through its MCP tools, it is registered; skip this part.

1. Run `{program} status` and read `server`. It is the entry to register: `name`, `command` and `args`, where `args` starts with the absolute path of the installed program. Use the values exactly as printed. Do not register `npx` as the command; it depends on the folder the client starts in.
2. **Ask** the user which MCP client to register it in, and for permission to add this one entry to that client's configuration. If you are running inside an MCP client yourself, propose that one.
3. Register it: `setup/register-client/claude-code` for Claude Code, `setup/register-client/other-clients` for any other client.
4. If the client reports that it cannot find `node`, replace `command` with the full path printed by `command -v node`.
5. Tell the user to restart the MCP client, or start a new session in it. A session that was already running does not see the new server.
6. After the restart the server offers three tools. Calling `spotultra_status` confirms the registration works; `spotultra_instructions` then explains how to use the servers behind the gateway.

Next: `setup/finish`.
