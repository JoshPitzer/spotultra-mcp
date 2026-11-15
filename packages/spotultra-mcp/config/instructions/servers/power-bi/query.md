`microsoft/powerbi` reads and queries semantic models and reports. No item context: each tool takes the model or report in its arguments, in the form its described schema states. Get a model's or report's workspace and ID from `list_items` on `microsoft/fabric-core`, or from `servers/power-bi/discovery` when the user gave only a loose description.

| Tool observed | Outcome |
| --- | --- |
| `GetSemanticModelSchema` | An analysis-oriented schema of one model, with author instructions and verified answers. Read it before writing DAX. |
| `ExecuteQuery` | Runs one to four supplied DAX queries, with a row limit. Deterministic; no Copilot needed. |
| `GenerateQuery` | Power BI Copilot drafts DAX from a business question and the schema. Needs an eligible paid capacity; it was refused on trial capacity. |
| `GetReportMetadata` | Pages, visuals, filters and the model behind a report. |

Guidance:

- The usual chain is `GetSemanticModelSchema`, then DAX you write or `GenerateQuery` drafts, then `ExecuteQuery`.
- Generated DAX is a draft, not data. Review it, and show it to the user when the result matters, before executing it.
- Set the row limit deliberately and say so when a result was limited.
- If the user needs the authoritative model definition rather than an analysis view, use `get_item_definition` on `microsoft/fabric-core`.
