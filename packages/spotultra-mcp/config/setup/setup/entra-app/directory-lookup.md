Only for the own Entra app. With the alternative Microsoft CLI identity, directory lookup is unsupported; skip this page.

For a new setup, use people lookup (`users`) by default. Do not ask a separate people-lookup question or announce that it is included. Normal Microsoft consent and tenant policy still apply. Preserve an explicit choice to disable lookup or exclude a kind.

Before asking about Groups or Applications, check the selected app's configured Graph delegated permissions and existing consent in the selected organization. `{program} app requirements` gives the names to look for: its `graph` entry lists the scope names of each lookup kind under `optional_kinds`. It reads nothing from Microsoft, so it cannot show what the tenant has granted. Read the grants with the Azure CLI:

1. Get the object ID of Graph's service principal in this tenant **[N]**:

   ```sh
   az ad sp show --id {graph_api} --query id -o tsv
   ```

2. List the app's consent grants for Graph **[N]**, with that object ID as `<GRAPH_SP_ID>`:

   ```sh
   az ad app permission list-grants --id <APP_ID> --query "[?resourceId=='<GRAPH_SP_ID>'].{consentType:consentType, principalId:principalId, scope:scope}" -o json
   ```

   Each `scope` is a space-separated list of granted scope names; match them with the `graph` names from `app requirements`. `AllPrincipals` establishes organization-wide consent; `Principal` applies only to the user named by `principalId`. An empty list means no grant was found. If either command is refused, describe the consent as unverified, not missing. Do not add directory-read permissions merely to inspect consent. See https://learn.microsoft.com/en-us/graph/api/resources/oauth2permissiongrant.

- Reuse configured and granted access without asking again; retain any explicit earlier Skip choice. Do not add duplicate permissions or force consent.
- Ask only about missing or unresolved Group/Application lookup. If the permission already exists but consent is missing, explain the administrator-consent step rather than asking to add it again.
- Before adding a missing permission, explain its purpose and scope and obtain approval for the actual change. The assistant never grants consent.

If both optional kinds need a decision, ask: **“Would you like your assistant to find groups or applications by name when needed? This requires your organization's administrator to approve the additional permissions. You can skip this and add it later. Choose Groups, Applications, Both, or Skip.”** Adapt to only the unresolved capability and consent state. If both are already granted and no explicit preference excludes them, continue without this question. Skip applies to optional additions, not default people lookup.

Permissions are users {graph_users_names}, groups {graph_groups_names}, and service principals {graph_service_principals_names}. These permit directory reads, not changes; Microsoft enforces delegated access for the signed-in account. Keep permission names and object IDs as supporting details. If lookup is unavailable, operations can use Microsoft Entra object IDs from the selected tenant; a service principal uses its Enterprise applications Object ID, not its client ID or app-registration Object ID. Do not infer lookup availability from guest/home labels alone; verify actual consent, sign-in results and status.

Record the effective list as `users`, adding `groups` and/or `service_principals` for reused or selected capabilities. Use `none` only for an explicit choice to disable lookup. Pass the whole effective list with `--directory-lookup <kinds>` during every sign-in or recovery so optional additions do not accidentally disable people lookup. Only add missing configured permissions after the actual app-change approval in `setup/entra-app/ask-permission`; existing grants need no new approval.

For Groups/Applications requiring new administrator consent, prefer completing that consent before the first full SpotUltra sign-in. If it is pending, continue base setup where possible and report those capabilities as pending; do not grant consent or change tenant policy yourself.

For adding lookup after setup, retain the same selected tenant and application ID, inspect existing grants first, and use a normal full sign-in with the complete effective lookup list after any required consent is confirmed. Do not routinely append `--consent`, reset credentials or sign out other Microsoft sessions. Follow `setup/sign-in-problems` for an installed MCP 0.1.0 or a lookup that remains unavailable. Verify `directory_lookup.enabled` and each intended kind separately; base sign-in completion or Graph readiness alone is insufficient.

Next: `setup/entra-app/ask-permission` only when an app change needs approval; otherwise `setup/sign-in`.
