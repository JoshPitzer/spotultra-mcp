# SpotUltra MCP

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18408/badge)](https://www.bestpractices.dev/projects/18408)

**One MCP for Power BI, Fabric and OneLake, covering far more than Microsoft's own MCP tools.**

Hand your AI assistant whole jobs across your tenant, and get back the answer instead of a transcript of every step. Ask for "the refresh history of every semantic model in every workspace I can access." SpotUltra works out the steps, finds the workspaces and models, and runs the job on the server. In our test across 69 workspaces, that took 73 requests to Microsoft but only 6 calls from the assistant, and none of the workspace lists entered the conversation.

Your assistant can also do what Microsoft's own MCP tools can't. As of 2 December 2026, about 70% of the Fabric, Power BI and OneLake REST operations in SpotUltra's catalog had no equivalent in those tools. The gaps include refresh history and schedules, gateways, deployment pipelines, report exports, capacity management and tenant audit. SpotUltra reaches every one of those operations, and still uses Microsoft's tools for T-SQL, KQL and model editing.

All of this costs your assistant less to carry. It sees four tools instead of about 120 tool definitions, and you make one registration and one sign-in instead of a server entry for every agent and item. Your password and tokens never reach the AI, and SpotUltra brings every change to you for approval.

SpotUltra MCP is a local MCP server for Codex and Claude Code.

**[Get started at spotultra.com →](https://www.spotultra.com/try-now/)**

Part of the SpotUltra family: **MCP** (this repository) · [CLI](https://github.com/JoshPitzer/spotultra-cli) · [Corpus](https://github.com/JoshPitzer/spotultra-corpus)

## Why SpotUltra

### Far more than Microsoft's MCP tools cover

SpotUltra's own REST operations server reaches every operation in the [SpotUltra corpus](https://github.com/JoshPitzer/spotultra-corpus), including the work Microsoft's hosted MCP tools leave out. As of 2 December 2026, those gaps include:

- refresh history, refresh schedules and data sources
- gateways and connections
- deployment pipelines
- exporting reports to files
- capacity management, Spark, scorecards, and tenant inventory and audit
- most OneLake storage operations
- granting workspace access by email address (Microsoft's tool takes only an object ID)

On that date, only about 4% of the 1,211 live operations had a one-to-one Microsoft MCP tool. Counting Fabric's generic tools that work on any item type, Microsoft's tools reached at most 30%.

For each operation, the corpus records what it does, which inputs it needs, where each input's value comes from and who may call it. That is how your assistant finds the right operation from plain words and fills its inputs without guessing. The corpus also marks operations Microsoft has retired and points to their replacements.

Microsoft's tools do some things the REST API can't, such as T-SQL and KQL queries, detailed model editing and natural-language questions about a model. SpotUltra routes to those as well, and your assistant prefers a Microsoft tool whenever it covers the whole request.

We measured coverage by matching each Microsoft tool to the REST operation that does the same thing. Both sides change over time, so treat these figures as a snapshot of 2 December 2026.

### Whole jobs, not one call at a time

Your assistant describes the outcome once, and SpotUltra:

- works backward from the goal to the lists that supply each input
- looks up the workspaces, items and people you named
- carries values from one step to the next
- runs across every matching record on the server

Intermediate results stay on the server. Your assistant gets back only the fields it asked for and can page through the rest. Long jobs run on the server while your assistant checks in.

Without a planner, your assistant does the job step by step. It lists the workspaces, copies an ID, lists the items in each workspace, calls again for each record and waits on long-running jobs. Every result is added to the conversation, and the assistant reads the whole conversation again before each next step. The longer the job, the more context it uses and the more it costs.

In a test on 2 December 2026, "show me the refresh history of every semantic model in every workspace I can access" covered 69 workspaces. SpotUltra made 73 requests to Microsoft while the assistant made 6 calls, and none of the workspace lists entered the conversation. Done one call at a time, the job would take about 73 calls. The first reply alone, the workspace list from Microsoft's Fabric server, was about 76,000 characters for the assistant to re-read before every later step. Microsoft's hosted MCP tools couldn't read refresh history at all on that date.

For a single call with inputs already known, your assistant calls the operation directly. Planning pays off once a job takes several steps or touches many records.

### Three tools, not about 120

Your assistant sees four tools: `spotultra_status`, `spotultra_search`, `spotultra_call` and `spotultra_query`, which runs SQL, KQL and DAX. Those four stay the same however many servers and items it reaches. A server's tools and instructions enter the conversation only when your assistant looks them up with `spotultra_search`. Each call is checked against the tool's live schema, so your assistant doesn't guess endpoints or argument names.

Compare that with adding Microsoft's servers to your client yourself. An MCP client reads the tool list of every server you add and sends each tool's name, description and full input schema to the model with every request. As of 2 December 2026, this is what your assistant would carry:

| Microsoft server | You add it | Tool definitions |
| --- | --- | ---: |
| Fabric Core | once | 41 |
| Power BI model authoring | once | 19 |
| Fabric IQ | once | 6 |
| Power BI query | once | 4 |
| Eventhouse | once | 4 |
| Microsoft Learn | once | 3 |
| Warehouse | once | 1 |
| **For the whole tenant** | | **78** |
| Operations Agent configuration | for every agent | 16 |
| OneLake | for every item | 15 |
| Activator | for every item | 6 |
| Operations Agent query | for every agent | 5 |
| Ontology | for every ontology | 3 |
| Data Agent | for every agent | 1 |
| **With one of each item** | | **124** |

All of those definitions are in the context before your assistant does anything. It reads them again on every turn of every conversation, even when the task needs none of them. Each item you add brings another copy of its server's tools. Five Operations Agents bring 105 definitions, and every lakehouse you reach through OneLake brings another 15. Some clients can hold definitions back when there are many, but you still add every server, and every item is still another entry.

Microsoft also offers Fabric IQ at a second address, plus per-item Warehouse and Eventhouse servers with the same tools as the tenant-wide ones. Counting those duplicates, the total is 135. We counted the tenant-wide servers' tools live on 2 December 2026. Item servers list their tools only for a specific item, so their counts are the ones SpotUltra observed in November 2026. OneLake's count is from Microsoft Learn. SpotUltra doesn't route to Microsoft's hosted OneLake server; it reaches the same OneLake operations through REST.

### One registration. One sign-in.

- **Register once.** One local server in Codex or Claude Code reaches Microsoft's hosted servers for Fabric, Power BI (querying, model authoring and Fabric IQ discovery), Warehouse and Lakehouse SQL, Eventhouse KQL, Activator, Data Agents, Operations Agents, Ontologies and Microsoft Learn.
- **No setup per item.** Microsoft gives each Activator item, agent and ontology its own server address. Your assistant looks up the workspace and item IDs itself and reaches any of them, with nothing to configure.
- **One sign-in.** By default SpotUltra uses the Azure CLI sign-in on your computer, or you can sign in through an app registration in your own tenant. That covers Fabric, Power BI, OneLake storage and SQL, plus an optional directory lookup. Your assistant client never has to handle Microsoft sign-in itself. Tokens never enter your assistant's context: with the Azure CLI sign-in SpotUltra keeps them in memory, and with your own app they are kept in the macOS Keychain or Windows' protected per-user storage.

### Careful with your tenant

- Before anything changes, a planned job stops with one confirmation that lists every write and its target by name. An ID that does not exist yet is shown by the step that will return it. The job runs only after you agree, and asks again only for a write whose target has to be looked up after an earlier write.
- A single change is prepared as an exact request for you to review, then sent once.
- If a change's outcome is unclear, SpotUltra won't send the same request again unless you explicitly agree to the repeat.
- Large content, such as a report or notebook definition, moves from one operation to the next without passing through the chat.
- Results are saved as files in your data folder.
- Your assistant can do only what your own Microsoft access allows. SpotUltra adds no permissions.


## What you can hand to your assistant

**Ask questions**

- "What were total sales by region last quarter in the Sales model?"
- "Which pages, visuals and filters does the Executive Summary report have?"
- "Query the orders table in our Lakehouse," or "Show last night's error events from our Eventhouse."

**Change things**

- "Add a year-over-year revenue measure to the Sales model."
- "Create a workspace for the Q3 project and give anna@contoso.com Contributor access."
- "Export the Monthly Board report to PDF."

**Hand over whole jobs**

- "Show me the refresh history of every semantic model in every workspace."
- "Create a folder called Archive in the Sales workspace and move every report into it."
- "Refresh every semantic model in the Finance workspace."

## How the SpotUltra family fits together

| | What it does | Get it |
| --- | --- | --- |
| **SpotUltra MCP** | Signs in to Microsoft and runs your assistant's work in Fabric, Power BI and OneLake: discovery, queries, changes, plans and bulk runs. | npm `spotultra-mcp` |
| **[SpotUltra CLI](https://github.com/JoshPitzer/spotultra-cli)** | Builds Power BI semantic models and interactive reports from a business requirement and its source documentation, and deploys them through the MCP. | PyPI `spotultra` |
| **[SpotUltra corpus](https://github.com/JoshPitzer/spotultra-corpus)** | The reference behind both: every REST operation the MCP can find, plan and call, plus the CLI's guides, templates and rules. | npm `spotultra-corpus`, installed by the MCP |

The CLI has no Microsoft sign-in of its own. When it needs your tenant, it uses the MCP, and both work from the same `spotultra-data` folder on your computer.

## Get started

1. Go to [Try SpotUltra](https://www.spotultra.com/try-now/) and copy the installation request.
2. Paste it into Codex or Claude Code.
3. Your assistant checks prerequisites, installs SpotUltra MCP and CLI, and sets up your data folder, and walks you through each choice: which Microsoft account and organization to use, and the browser sign-in. It then checks that the connection works.

**You'll need:**

- Codex or Claude Code on macOS or Windows, allowed to run commands and local MCP servers.
- A Microsoft work or school account with access to Fabric or Power BI. Your organization may need an administrator to approve the sign-in app's permissions, and Power BI's MCP servers need their tenant setting turned on.
- Node.js 26 and npm 11. Your assistant checks for these and, with your approval, installs any that are missing.

**Already installed?** Ask your assistant to call `spotultra_status`. It reports whether SpotUltra is ready and, if not, exactly what's left to do. To update, return to [Try SpotUltra](https://www.spotultra.com/try-now/) and ask your assistant to update your existing installation.

## Your data

SpotUltra keeps its files in one local folder in your home folder: `~/SpotUltra/spotultra-data` on macOS or `%USERPROFILE%\SpotUltra\spotultra-data` on Windows. Tell your assistant if you want it somewhere else. It holds the operations corpus, the results your assistant downloads, files you want to send to Microsoft services, and the CLI's catalog. Requests go to Microsoft services. Tool replies can contain your tenant's data, and your assistant client's own settings decide how its model handles them. The [privacy policy](https://github.com/JoshPitzer/spotultra-mcp/blob/main/PRIVACY.md) has the details.

## Documentation

- [Documentation index](https://github.com/JoshPitzer/spotultra-mcp/blob/main/docs/README.md): setup stages, gateway usage, REST operations and plans, and architecture.
- [Contributing](https://github.com/JoshPitzer/spotultra-mcp/blob/main/CONTRIBUTING.md): developer setup, build and tests.
- [Changelog](https://github.com/JoshPitzer/spotultra-mcp/blob/main/CHANGELOG.md) · [Security policy](https://github.com/JoshPitzer/spotultra-mcp/blob/main/SECURITY.md) · [Privacy policy](https://github.com/JoshPitzer/spotultra-mcp/blob/main/PRIVACY.md)
- [spotultra.com](https://www.spotultra.com/)

## License

Copyright 2026 Joshua Pitzer. Licensed under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). The package includes `LICENSE` and `NOTICE`; third-party dependencies retain their own licenses.
