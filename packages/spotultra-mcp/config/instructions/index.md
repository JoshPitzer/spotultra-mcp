# Spotultra MCP: start here

Spotultra MCP gives an AI agent one secure, signed-in connection to a user's Power BI and Fabric tenant, so it never handles the user's passwords, keys or tokens, finds the right Microsoft MCP tool or REST operation on demand instead of guessing endpoints or loading hundreds of tool definitions, and runs each call against the tool's verified current schema.

Behind it are Microsoft's Fabric, Power BI and OneLake MCP servers, the Microsoft Learn docs server (`microsoft/learn`, no sign-in), and a catalog of Fabric, Power BI and OneLake REST operations. It has three tools:

- `spotultra_status`: is the MCP operational, and if not, what to do. Call it first in a session.
- `spotultra_instructions`: this guidance on the servers behind the gateway. No `topic` returns this page; `topic` returns one page, `topics` several in one call.
- `spotultra_gateway`: finds and calls the tools of those servers.

## How to use this guidance

- Use exact topic names from SpotUltra's instructions. A product, operation, workspace or item name is never a topic.
- Load only what the request needs, all at once when you can, and keep it for the session.
- A page ends with its next topics, the related topics worth loading with it, and the way back up. The deepest pages cover one server or one part of a guide.

## For any request

1. Call `spotultra_status` once per session. If `operational` is `false`, do what its `to_do` says and nothing else; this guidance does not cover setup.
2. {cli_route}Pick the server: load `servers`, unless you already know which server to use.
3. Find the tool, read its schema and call it: load `calling` the first time. Among REST operations, make a single call when you already hold every input the operation needs; plan instead when any input must be looked up first, when the outcome takes more than one operation, or when it applies to a set of records (`servers/rest-api/plans`).
4. A server bound to one item needs that item's IDs (`calling/item-context`). A call that creates, changes or deletes needs the user's yes first. A request or work order that already authorizes those writes is that yes, except for a planned run's confirmation, which the user must see and agree to (`calling/writes`).
5. A write that Microsoft rejected, or a job that failed, did not take effect: fix the cause and send the corrected request. Only when an outcome is unclear, check the current state first.

## Connections and workspaces

Connections, gateway data sources and their credentials are managed outside workspaces, not inside them. When a report, model or other workspace item needs a connection to run, treat that connection as part of the item. Work authorized in a workspace covers creating, binding and setting credentials on the connections its items need. Decide by which item the connection is for, not by where it is stored. If a connection is also used by items outside the authorized work, change it only with the user's yes.

Tool names on these pages were observed in November 2026. The live result of a gateway search or describe is always the authority; never call a tool name you have not seen in a live result this session.
