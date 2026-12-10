1. Search servers and tools. `server` and `tool` are always "like" matches: case-insensitive, any part of the text, ignoring `-`, `_`, spaces and punctuation, so `powerbi_authoring`, `powerbiauthoring` and `PowerBI Authoring` all find `microsoft/powerbi-authoring`.

   ```json
   { "mode": "search", "server": "powerbi", "tool": "semantic model", "detail_level": "full" }
   ```

   - Neither `server` nor `tool`: every server with all of its tools.
   - `server` only: every matching server with all of its tools. A server matches on its id first, then its name.
   - `tool` only: every server holding a matching tool, with only the matching tools. A tool matches on its name first, then its title, then its description.
   - Both: the matching servers, each with its matching tools.

   `detail_level` sets what each result carries. `names` (the default): server ids and tool names. `summary`: each server's name, description, `server_info` (the name and version the server reports), `requirements` and `required_context`, and each tool's title, a shortened description and annotations. `full`: the same with whole descriptions, and each tool's input and output schemas and `schema_sha256`, everything `call` needs.

   Every result comes back in one reply unless you pass `limit` (how many tools) and `offset` (the first tool); a paged reply gives `total` and `next_offset`. Tools are counted, not servers, and a server with no tools or with an error counts as one.

   Searching contacts each matched server as the signed-in user. A server that cannot answer, such as one that needs sign-in, comes back with an `error` and the rest are still listed.

2. A server with `required_context` lists its tools only when `context` holds its `workspaceId` and `itemId` (`calling/item-context`); without them it comes back with a `context_required` error. Add the same `context` to every later call on it.

3. To find a REST operation in the operations corpus, use the `operations` mode (`servers/rest-api`):

   ```json
   { "mode": "operations", "query": "list workspaces", "limit": 10 }
   ```

Take tool names only from a search result of this session.

Next: `calling/describe-and-call`.
