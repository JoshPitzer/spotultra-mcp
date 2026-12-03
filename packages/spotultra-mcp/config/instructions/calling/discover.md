1. List servers. Offline: no sign-in and no network request.

   ```json
   { "mode": "search", "query": "power bi" }
   ```

   Leave out `query` to list them all. Each result gives a `server_id`, a description, its `requirements` and its `required_context`. Follow `next_offset` when present. The `servers` topic already maps common requests to a `server_id`, so skip this search when you know the server.

2. Search one server's tools. Only that server is contacted, as the signed-in user.

   ```json
   { "mode": "search", "server_id": "microsoft/fabric-core", "query": "workspace" }
   ```

   Results are tool summaries with the server's annotations, without input schemas. `query` filters tool names and descriptions; on a server with its own catalog search, the reply's `catalog_search` also holds that search's first page, with `limit` setting its size; leave it out to see every tool. Follow `next_offset` when present.

3. For a server with `required_context`, add `context` to this and every later request on it (`calling/item-context`).

Take tool names only from a search result of this session.

Next: `calling/describe-and-call`.
