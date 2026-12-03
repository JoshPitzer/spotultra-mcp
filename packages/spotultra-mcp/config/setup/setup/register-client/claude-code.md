`<name>`, `<command>` and `<args...>` are the values under `registration` in `{program} selftest`, as `setup/register-client` item 1 runs it. Use the `claude` command when it is available. The Claude desktop app does not provide one: when `claude` is not found (`Get-Command claude -ErrorAction SilentlyContinue` prints nothing in PowerShell, `command -v claude` prints nothing in a POSIX shell), use the Claude desktop app part below.

**With the `claude` command.** Observed working in November 2026 **[O]**.

1. Check whether an entry already exists:

   ```sh
   claude mcp get <name>
   ```

   If one exists with a different command or arguments, ask in one short question whether to replace it; `claude mcp remove <name>` removes it. If it matches, change nothing.

2. Add the entry, with everything from `args` after the `--`:

   ```sh
   claude mcp add --scope user <name> -- <command> <args...>
   ```

   `--scope user` makes the server available in all of the user's projects; leave it out to register it for the current project only.

3. Confirm that Claude Code can start it:

   ```sh
   claude mcp get <name>
   ```

   Expect a `Status` line that says `Connected`.

**In the Claude desktop app, without the `claude` command.** Observed working on Windows in December 2026. Claude Code keeps its user-scope servers in the top-level `mcpServers` object of `.claude.json` in the user's home folder: `%USERPROFILE%\.claude.json` on Windows, `~/.claude.json` on macOS.

1. Read the file. If it does not exist, create it with only the `mcpServers` entry below; the installation request covers this. If `mcpServers` already has `<name>` with the same command and arguments, it is already registered: change nothing. If it has a different `<name>` entry, ask in one short question whether to replace it.
2. Copy the file to a backup beside it first. Give the backup's path if the user asks or `setup/verify` fails.
3. Add the entry by parsing the whole file as JSON and writing it back with only `mcpServers.<name>` added or replaced, every other key kept; never edit it as text or with a regular expression. Write it to a temporary file in the same folder, then replace the original with it. Use the absolute path of `<command>`, as `setup/register-client` item 4 gets it, because the app does not start the server from a shell's PATH:

   ```json
   {
     "mcpServers": {
       "<name>": {
         "type": "stdio",
         "command": "<absolute path of command>",
         "args": ["<args...>"],
         "env": {}
       }
     }
   }
   ```

4. Read the file again and confirm it parses and holds the entry, with `<name>` and `<args...>` exactly as `registration` gives them. Keep the backup until `setup/verify` passes.

The app shows no connection status for the entry, and the running chat does not load it; `setup/verify` checks, in a fresh session, that its tools load.
