`microsoft/fabric-iq` discovers reports and semantic models and answers questions about them. No item context. All of its tools were marked read-only.

Tools observed: `DiscoverArtifacts`, `ResolveFabricItem`, `ValueSearch`, `GetReportMetadata`, `GetSemanticModelSchema`, `ExecuteQuery`.

Guidance:

- `DiscoverArtifacts` is fuzzy: it returns candidates for a loose description, not a complete list. For an exact or complete inventory use `list_items` or `search_catalog` on `microsoft/fabric-core`.
- `ResolveFabricItem` turns a name or link into the workspace and item the other tools need. When several candidates remain and the choice changes the answer, ask the user which one they mean; show names, not only IDs.
- `ValueSearch` finds where a value appears in a model, which helps turn the user's words into the right column filter.
- Items need no Fabric or Premium capacity for this server.

`microsoft/fabric-iq-m365` is a separately tested integration endpoint with the same purpose. Prefer `microsoft/fabric-iq`; use the M365 one only when the user asks for it.
