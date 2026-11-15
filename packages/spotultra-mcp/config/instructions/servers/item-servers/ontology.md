`microsoft/ontology` inspects and queries one Ontology item. `itemId` is the Ontology's ID.

Tools observed, none annotated: `list_ontology_entities`, `list_ontology_rules`, `ask_ontology`.

- Start with `list_ontology_entities` and `list_ontology_rules` to learn what the ontology holds.
- `ask_ontology` is a natural-language agent. It was not exercised when this server was tested; treat its answers as model-assisted.
- It needs the tenant's preview settings for ontologies and an eligible capacity, and needed `Item.ReadWrite.All` and `Item.Execute.All` with the user's own Entra app.
