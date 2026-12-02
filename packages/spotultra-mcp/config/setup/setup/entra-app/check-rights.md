Do not ask the user whether they have the rights. Establish it with the Azure CLI, signed in to the confirmed tenant. All of these are read-only.

On Windows PowerShell, pass each `--query` value as one quoted argument. Keep the space before `value` inside each `contains(..., value)` expression so the `az.cmd` shim preserves the argument instead of parsing parentheses as shell syntax.

1. Confirm the CLI is still on the confirmed tenant **[O]**:

   ```sh
   az account show --query "{tenantMatches: tenantId=='<TENANT_ID>', userType: user.type}" -o json
   ```

   Expect `tenantMatches: true` and `userType: "user"`.

2. Read the tenant's policy on app registration **[O]**:

   ```sh
   az rest --method GET --url https://graph.microsoft.com/v1.0/policies/authorizationPolicy --query "{allowedToCreateApps: defaultUserRolePermissions.allowedToCreateApps}" -o json
   ```

   `allowedToCreateApps: true` means member users may register apps.

3. If `allowedToCreateApps` is `false`, read the user's directory roles **[N]**:

   ```sh
   az rest --method GET --url 'https://graph.microsoft.com/v1.0/me/transitiveMemberOf/microsoft.graph.directoryRole?$select=displayName' --query "value[].displayName" -o json
   ```

   The user may still register the app if the list contains Application Developer, Application Administrator, Cloud Application Administrator or Global Administrator.

4. Check that no app with this name exists **[O]**:

   ```sh
   az ad app list --display-name {app_display_name} --query "length(@)" -o tsv
   ```

   If an app exists, compare it with what SpotUltra needs. `{program} app requirements` prints, as JSON, the app settings under `app` and each API's `required` and `optional` delegated permissions with their `consent` class; it reads nothing from Microsoft. Read the app with the query in `setup/entra-app/create` item 6, and its configured permission IDs with `az ad app show --id <APP_ID> --query "requiredResourceAccess" -o json` **[N]**, then match those IDs to names with the lookups in items 5 to 9. Verify its application ID, selected tenant, single-tenant public-client settings, callback, credentials and required permissions against that output. A display-name match alone is insufficient. Reuse one verified compatible app and continue without asking "reuse or stop" or creating a duplicate. Preserve an explicit app selection or instruction not to reuse it. Ask only if multiple compatible apps remain ambiguous or an actual settings/permission change needs approval. Configured permissions do not prove consent; after sign-in, `{program} app consent` reads what Microsoft has granted, as `setup/entra-app/directory-lookup` describes. Reuse does not authorize a tenant change.

5. Look up the {fabric_user_count} user-consented delegated permission IDs on the {fabric_name} API by name **[O]**:

   ```sh
   az ad sp show --id {fabric_api} -o json --query "oauth2PermissionScopes[?contains([{fabric_user_query}], value)].[value, id, type]"
   ```

   Expect {fabric_user_count} rows, all of type `User`, which means the permission itself does not require administrator consent. Use the IDs this returns; do not copy IDs from elsewhere. A row of type `Admin` belongs with item 6.

6. Look up the {fabric_admin_count} administrator-consented permission on the {fabric_name} API **[O]**. It gives the Fabric and Power BI admin APIs:

   ```sh
   az ad sp show --id {fabric_api} -o json --query "oauth2PermissionScopes[?contains([{fabric_admin_query}], value)].[value, id, type]"
   ```

   Expect {fabric_admin_count} row of type `Admin`. Record it for `setup/entra-app/ask-permission`; it is added only if the user says an administrator will consent.

7. Look up the delegated permission on the {storage_name} API **[O]**. Spotultra signs in to OneLake through Azure Storage (`https://storage.azure.com`), so the app needs this one permission as well; without it the OneLake part of the sign-in is refused.

   ```sh
   az ad sp show --id {storage_api} -o json --query "oauth2PermissionScopes[?contains([{storage_user_query}], value)].[value, id, type]"
   ```

   Expect {storage_user_count} row of type `User`.

8. Look up the delegated permission on the {sql_name} API **[O]**. A Fabric warehouse or SQL analytics endpoint accepts only a token for Azure SQL Database (`https://database.windows.net`), so the app needs this one permission to connect to one as the signed-in user; without it the SQL part of the sign-in is refused.

   ```sh
   az ad sp show --id {sql_api} -o json --query "oauth2PermissionScopes[?contains([{sql_user_query}], value)].[value, id, type]"
   ```

   Expect {sql_user_count} row of type `User`.

9. Look up the {graph_count} permissions of the optional directory lookup on the {graph_name} API **[N]**, so that `setup/entra-app/directory-lookup` can say which of them an administrator must approve:

   ```sh
   az ad sp show --id {graph_api} -o json --query "oauth2PermissionScopes[?contains([{graph_query}], value)].[value, id, type]"
   ```

   Expect {graph_count} rows. Microsoft publishes {graph_user_names} as type `User` and {graph_admin_names} as type `Admin`. Read the `type` this tenant returns and use that; `Admin` means a tenant administrator must approve the permission. None of them is added unless the user chooses its kind.

Tell the user the result:

- **Permitted** (item 2 is `true`, or item 3 lists one of the roles): continue with `setup/entra-app/directory-lookup`.
- **Not permitted**: say so and say why. Offer the two ways forward: ask a tenant administrator to register the app or grant the Application Developer role, or return to `setup/sign-in-option` and choose the Azure CLI identity. Do not attempt the creation.
- **Could not be established** (a command failed or returned something unexpected): say exactly that and let the user decide. Do not guess.

Whether a permission itself needs an administrator can be read in advance: it is the `type`. Whether the tenant's consent settings let this user consent to the `User` permissions cannot; it shows only at first sign-in.
