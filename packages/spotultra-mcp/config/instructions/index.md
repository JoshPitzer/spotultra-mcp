# Spotultra MCP: start here

Spotultra MCP gives an AI agent one secure, signed-in connection to a user's Power BI and Fabric tenant, so it never handles credentials, finds the right Microsoft MCP tool or REST operation on demand instead of guessing endpoints or loading hundreds of tool definitions, and runs each call against the tool's verified current schema.

Behind it are Microsoft's hosted Fabric and Power BI MCP servers, the public Microsoft Learn documentation server (sent no sign-in), and a catalog of Fabric, Power BI and OneLake REST operations. It has three tools:

- `spotultra_status`: is the MCP operational, and if not, what to do. Call it first in a session.
- `spotultra_instructions`: this guidance on the servers behind the gateway. No `topic` returns this page; a `topic` returns that one page.
- `spotultra_gateway`: finds and calls the tools of those servers.

## How to use this guidance

- `topic` accepts only the names in the tool's own list of allowed values; every page also lists its next topics. A product, operation, workspace or item name is never a topic.
- Load only what the request needs, and keep what you loaded for the rest of the session.
- A page ends with its next topics, the related topics worth loading with it, and the way back up. The deepest pages cover one server.

## For any request

1. Call `spotultra_status` once per session. If `operational` is `false`, do what its `to_do` says and nothing else; this guidance does not cover setup.
2. Pick the server: load `servers`, unless you already know which server to use.
3. Find the tool, read its schema and call it: load `calling` the first time.
4. A server bound to one item needs that item's IDs (`calling/item-context`), and any call that creates, changes or deletes needs the user's yes first (`calling/writes`).

Tool names on these pages were observed in November 2026. The live result of a gateway search or describe is always the authority; never call a tool name you have not seen in a live result this session.
