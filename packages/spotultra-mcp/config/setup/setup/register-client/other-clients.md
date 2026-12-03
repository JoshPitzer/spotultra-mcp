Not yet tried with a client other than Claude Code **[N]**. `<name>`, `<command>` and `<args...>` are the values under `registration` in `{program} selftest`, as `setup/register-client` item 1 runs it.

Add a stdio server entry to the client's MCP configuration in the form that client documents. Most accept:

```json
{
  "mcpServers": {
    "<name>": {
      "command": "<command>",
      "args": ["<args...>"]
    }
  }
}
```

Nothing changes the client's configuration for you; edit only that one entry and keep everything else in the file. If an entry with that name already exists with different values, ask in one short question before replacing it; if it matches, change nothing.
