Not yet tried with a client other than Claude Code **[N]**. `<name>`, `<command>` and `<args...>` are the values under `server` in `{program} status`.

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

Nothing changes the client's configuration for you; edit only that one entry and keep everything else in the file. Then run `{program} selftest`: it starts the `server` entry the way an MCP client does. Expect `state` `pass`, with exit code 0. On `fail`, report its `stage`, `reason` and `stderr` and follow its `next_step`.
