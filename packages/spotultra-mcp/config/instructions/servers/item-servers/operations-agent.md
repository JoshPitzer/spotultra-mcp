One Operations Agent item has two servers. `itemId` is the Operations Agent's ID for both.

`microsoft/operations-agent-query` inspects the agent. Tools observed, none annotated: `get_agent_summary`, `get_agent_state`, `get_monitored_rules`, `get_operation_details`, `query_operations`.

`microsoft/operations-agent-configure` reads and changes its configuration. Sixteen tools were observed, none annotated. Getters include `get_agent_instructions`, `get_agent_knowledge_sources`, `get_agent_actions`, `get_playbook_summary`, `get_playbook_rules`, `get_rule_details` and `get_generate_playbook_status`. The rest set, add or remove configuration, or are `generate_playbook`, `start_agent` and `stop_agent`.

- Use the query server for questions about what the agent is doing. Use the configure server only when the user wants to see or change how it is set up.
- Configuration changes need the Contributor or Admin workspace role. `start_agent` makes the agent act; follow `calling/writes`.
- Updating actions returned a server error when tested. If it fails, report it; do not retry in a loop.
- Results depend on the agent's playbook and knowledge source. A new, unconfigured agent returns little.
