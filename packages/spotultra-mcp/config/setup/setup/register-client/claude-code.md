Observed working in November 2026 **[O]**. `<name>`, `<command>` and `<args...>` are the values under `server` in `{program} status`.

1. Check whether an entry already exists:

   ```sh
   claude mcp get <name>
   ```

   If one exists, show it to the user and ask whether to replace it; `claude mcp remove <name>` removes it.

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
