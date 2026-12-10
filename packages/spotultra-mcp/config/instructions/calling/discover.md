1. List servers. Offline: no sign-in and no network request.

   ```json
   { "mode": "search" }
   ```

   Every server is listed in one reply unless you pass `limit` (page size) and `offset` (first result); a paged reply gives `total` and `next_offset`. Each result gives a `server_id`, a description, its `requirements` and its `required_context`. The `servers` topic already maps common requests to a `server_id`, so skip this search when you know the server.

2. Search one server's tools. Only that server is contacted, as the signed-in user.

   ```json
   { "mode": "search", "server_id": "microsoft/fabric-core" }
   ```

   Results are summaries of every tool in one reply, with the server's annotations, without input schemas. `query` does not filter servers or tools: it goes only to a server with its own catalog search (`spotultra/api-operations` searches its operations), whose first page comes back in the reply's `catalog_search`, with `limit` setting its size. Pass `limit` and `offset` to page the tool list; follow `next_offset` when present.

3. For a server with `required_context`, add `context` to this and every later request on it (`calling/item-context`).

Take tool names only from a search result of this session.

Next: `calling/describe-and-call`.
