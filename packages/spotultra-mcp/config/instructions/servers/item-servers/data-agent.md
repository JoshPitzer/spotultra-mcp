`microsoft/data-agent` asks questions of one published Fabric Data Agent. `itemId` is the Data Agent's ID.

One tool was observed, marked read-only. Its name is derived from the agent's own name (for example `DataAgent_<agent name>`), so always take it from a live search. Its required input was `userQuestion`.

- Pass the user's question unchanged. The agent answers from its own configured data sources; the answer is model-assisted, so say that when exact figures matter.
- The Data Agent must be published and have at least one data source. It needs an eligible paid capacity and the tenant's Copilot settings; it worked on paid F2 capacity and not on trial capacity.
- In an item listing the type is `DataAgent`, or `AISkill` for older ones.
