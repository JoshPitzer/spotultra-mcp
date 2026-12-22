Only after the user's explicit yes from `setup/entra-app/ask-permission`.

1. Create the app **[O]**. The tenant comparison stops the run if the CLI has switched tenants. In a POSIX shell:

   ```sh
   test "$(az account show --query tenantId -o tsv)" = "<TENANT_ID>" && az ad app create --display-name {app_display_name} --sign-in-audience {app_sign_in_audience} --public-client-redirect-uris {app_public_client_redirect_uris} --is-fallback-public-client {app_is_fallback_public_client} --query "{appId:appId, objectId:id}" -o json
   ```

   In Windows PowerShell 5.1, which has no `test` or `&&` **[N]**:

   ```powershell
   if ((az account show --query tenantId -o tsv) -eq '<TENANT_ID>') { az ad app create --display-name {app_display_name} --sign-in-audience {app_sign_in_audience} --public-client-redirect-uris {app_public_client_redirect_uris} --is-fallback-public-client {app_is_fallback_public_client} --query "{appId:appId, objectId:id}" -o json }
   ```

2. Add the {fabric_user_count} Power BI and Fabric permissions **[O]** found in `setup/entra-app/check-rights` item 5, one `<id>=Scope` pair per permission, each typed as its own argument. In zsh or PowerShell a variable holding several pairs in one string is passed as one argument and nothing is added. Do not hide the output.

   ```sh
   az ad app permission add --id <APP_ID> --api {fabric_api} --api-permissions <id1>=Scope <id2>=Scope …
   ```

   Only if the user agreed to it in `setup/entra-app/ask-permission`, add the administrator permission from item 6 the same way, in its own command.

3. Add the Azure Storage permission **[O]**:

   ```sh
   az ad app permission add --id <APP_ID> --api {storage_api} --api-permissions <storage-id>=Scope
   ```

4. Add the {sql_name} permission **[O]** found in `setup/entra-app/check-rights` item 8:

   ```sh
   az ad app permission add --id <APP_ID> --api {sql_api} --api-permissions <sql-id>=Scope
   ```

5. Add the {kusto_name} permission **[O]** found in `setup/entra-app/check-rights` item 9:

   ```sh
   az ad app permission add --id <APP_ID> --api {kusto_api} --api-permissions <kusto-id>=Scope
   ```

6. Add the {graph_name} permission of each kind in the effective lookup list **[N]**: people lookup (`users`) by default, plus `groups` or `service_principals` only if the user chose them. Use the IDs found in `setup/entra-app/check-rights` item 10, and no other. Skip this item only when the user turned lookup off:

   ```sh
   az ad app permission add --id <APP_ID> --api {graph_api} --api-permissions <id1>=Scope <id2>=Scope …
   ```

   These commands print a hint to run `az ad app permission grant`. Do not run it.

7. Verify **[O]**:

   ```sh
   az ad app show --id <APP_ID> --query "{appId:appId, signInAudience:signInAudience, publicClientRedirectUris:publicClient.redirectUris, isFallbackPublicClient:isFallbackPublicClient, webRedirects:web.redirectUris, secrets:length(passwordCredentials), certs:length(keyCredentials), permissions:requiredResourceAccess[].{resource:resourceAppId, count:length(resourceAccess)}}" -o json
   ```

   The expected values are the ones `{program} app requirements` prints under `app`. Expect `signInAudience` `{app_sign_in_audience}`, `publicClientRedirectUris` `{app_public_client_redirect_uris_json}`, `isFallbackPublicClient` `{app_is_fallback_public_client}`, `webRedirects` `{app_web_redirect_uris_json}`, `secrets` `{app_password_credentials}` and `certs` `{app_key_credentials}`, and these entries under `permissions`, in any order: `{fabric_api}` with `count` {fabric_user_count} (one more if the administrator permission was added), `{storage_api}` with `count` {storage_user_count}, `{sql_api}` with `count` {sql_user_count} and `{kusto_api}` with `count` {kusto_user_count}; and a fifth, `{graph_api}`, with `count` equal to the number of kinds in the effective lookup list, unless the user turned lookup off. An entry for `{graph_api}` when the user turned lookup off is a mistake: tell the user.

8. Say in one sentence that the app now exists in their organization. Keep the application (client) ID and the removal command with the real ID; give them if the user asks.

Next: `setup/sign-in`.
