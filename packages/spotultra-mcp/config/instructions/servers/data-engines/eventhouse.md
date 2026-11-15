`microsoft/eventhouse` and `microsoft/eventhouse-item` query Eventhouse KQL databases.

Tools observed on both: `executeQuery`, `getSchema`, `getGeneralKQLExamples`, `getSpecificKQLExamples`.

- The item is the **KQL database**, not the Eventhouse that contains it. On the item-scoped server, `itemId` in `context` is the KQL database's ID.
- On the global server, always pass `maxRecords` to `executeQuery`. The service rejected a call without it even though the schema marks it optional.
- The global server marks its tools read-only; the item-scoped server carries no annotations for the same tool names. That is a difference in labelling, not in what KQL can do.
- `getSchema` returns a relevance-oriented schema with samples, not a complete definition, and may need Copilot eligibility. The two example tools help draft KQL; review what they return before running it.
- The workspace needs an eligible Fabric capacity.
