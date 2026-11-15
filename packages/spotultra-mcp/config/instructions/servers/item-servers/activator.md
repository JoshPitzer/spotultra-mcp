`microsoft/activator` works with the rules of one Activator item. `itemId` is the Reflex item's ID.

Tools observed, none annotated:

- Reads: `list_rules`, `get_activations_for_rule`.
- Writes: `create_rule`, `start_rule`, `stop_rule`, `delete_rule`.

- Start with `list_rules`.
- A rule's data source must be KQL (Eventhouse or Azure Data Explorer), and its actions are email or Teams. Starting a rule can send messages to real people; follow `calling/writes` and confirm with the user first.
- The write tools were not exercised when this server was tested. Read their live schema carefully.
