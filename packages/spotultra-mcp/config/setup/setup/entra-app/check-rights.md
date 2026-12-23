Run this right after the tenant is confirmed and before the sign-in question (`setup/sign-in-option`), whichever option the user later chooses: its results go into that question. Do not ask the user whether they have the rights. Establish it with the Azure CLI, signed in to the confirmed tenant. All of these are read-only.

On Windows, follow `setup/windows`. In PowerShell, `az` is `az.cmd`, which hands its arguments to `cmd.exe`: pass each `--query` value as one quoted argument, exactly as printed here. Keep the space before `value` inside each `contains(..., value)` expression, so the value is quoted and its parentheses are not parsed as shell syntax. `was unexpected at this time` with exit code 255 is such a parsing error, not an answer.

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

4. Check whether an app with this name exists **[N]**:

   ```sh
   az ad app list --display-name {app_display_name} --query "[].appId" -o json
   ```

   An empty list means there is none. If the command fails, whether an app exists is unknown, not none: do not go on to create one; correct the command and run it again. Otherwise check each listed app against what SpotUltra needs with a single read-only command per app **[N]**. `{program} app check --client-id <APP_ID>` prints that command for the app, ready to run; it runs nothing itself:

   ```sh
   az ad app show --id <APP_ID> -o json | {program} app check
   ```

   `{program} app check` compares the app's JSON with the settings and permissions `{program} app requirements` prints, matching the permission IDs the app lists to their names itself; it reads nothing from Microsoft. If the pipe is not available, save the JSON to a file as UTF-8 and pass `--file <path>` instead; in Windows PowerShell 5.1 write it with `Set-Content -Encoding utf8 <path>`, not `>`, which writes UTF-16. `compatible` (exit code 0) means the single-tenant public-client settings, callback, credentials and every required permission are right. `incompatible` (exit code 1) lists each wrong setting under `settings_wrong`, with the expected and found value, and each missing required permission under `required_missing`, with its ID. `optional_present` and `lookup_kinds` show which optional permissions the app already has configured: the administrator permission and the directory lookup kinds. `unexpected` lists permissions SpotUltra does not ask for. A display-name match alone is insufficient: confirm the application ID and that the CLI is on the selected tenant (item 1). Record the application ID of a compatible app for `setup/sign-in-option`. If the user then chooses the own Entra app, reuse that one app without asking "reuse or stop" or creating a duplicate. Preserve an explicit app selection or instruction not to reuse it. Ask only if multiple compatible apps remain ambiguous or an actual settings/permission change needs approval; tell the user about any `unexpected` permission. Configured permissions do not prove consent; after sign-in, `{program} app consent` reads what Microsoft has granted, as `setup/entra-app/directory-lookup` describes. Reuse does not authorize a tenant change.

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

9. Look up the delegated permission on the {kusto_name} API **[O]**. A KQL database accepts a token for Azure Data Explorer (`https://kusto.kusto.windows.net`), so the app needs this one permission to run KQL as the signed-in user; without it the KQL part of the sign-in is refused.

   ```sh
   az ad sp show --id {kusto_api} -o json --query "oauth2PermissionScopes[?contains([{kusto_user_query}], value)].[value, id, type]"
   ```

   Expect {kusto_user_count} row of type `User`.

10. Look up the {graph_count} permissions of the optional directory lookup on the {graph_name} API **[N]**, so that `setup/entra-app/directory-lookup` can say which of them an administrator must approve:

    ```sh
    az ad sp show --id {graph_api} -o json --query "oauth2PermissionScopes[?contains([{graph_query}], value)].[value, id, type]"
    ```

    Expect {graph_count} rows. Microsoft publishes {graph_user_names} as type `User` and {graph_admin_names} as type `Admin`. Read the `type` this tenant returns and use that; `Admin` means a tenant administrator must approve the permission. None of them is added unless the user chooses its kind.

Keep the result for `setup/sign-in-option`, which comes next whatever it is and puts it in the sign-in question:

- **Permitted** (item 2 is `true`, or item 3 lists one of the roles): the user may create the app.
- **Not permitted**: record why. The own Entra app then needs a tenant administrator to register it or to grant the Application Developer role; the Azure CLI identity works without either. Do not attempt the creation.
- **Could not be established** (a command failed or returned something unexpected): record exactly that. Do not guess.

Also record whether item 4 found a compatible app, and its application ID. If it did, the own Entra app needs nothing created.

Whether a permission itself needs an administrator can be read in advance: it is the `type`. Whether the tenant's consent settings let this user consent to the `User` permissions cannot; it shows only at first sign-in.

Next: `setup/sign-in-option`.
