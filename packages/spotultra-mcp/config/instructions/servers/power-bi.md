Three servers work with Power BI semantic models and reports. Pick by outcome:

| Outcome | Server | Topic |
| --- | --- | --- |
| Run DAX the user or you supply, read a model's schema, read a report's metadata, have Copilot draft DAX | `microsoft/powerbi` | `servers/power-bi/query` |
| Change the model itself in a connected authoring session | `microsoft/powerbi-authoring` | `servers/power-bi/authoring` |
| Find a report or model by a loose description, or get a synthesized answer about one | `microsoft/fabric-iq` | `servers/power-bi/discovery` |

`microsoft/powerbi` and `microsoft/powerbi-authoring` need the tenant setting "Users can use the Power BI Model Context Protocol server endpoint (preview)", which a Fabric administrator enables. If their tools are refused for every model, tell the user about that setting; do not try to change it. `microsoft/fabric-iq` does not depend on it.

The complete definition of a model or report is not on these servers; it comes from `get_item_definition` on `microsoft/fabric-core`, `servers/fabric-core`.

Refreshing a model, its refresh schedule and its refresh history are not on these servers; they are REST operations, `servers/rest-api`.

When rows must be exact and reproducible, run supplied DAX on `microsoft/powerbi`. When the user wants an answer and accepts a model-assisted path, `microsoft/fabric-iq` is the shorter route.
