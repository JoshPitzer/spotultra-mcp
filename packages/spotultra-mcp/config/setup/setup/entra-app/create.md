Only after the user's explicit yes from `setup/entra-app/ask-permission`.

1. Create the app **[O]**. The `test` line stops the run if the CLI has switched tenants.

   ```sh
   test "$(az account show --query tenantId -o tsv)" = "<TENANT_ID>" && az ad app create --display-name spotultra-mcp --sign-in-audience AzureADMyOrg --public-client-redirect-uris http://localhost --is-fallback-public-client false --query "{appId:appId, objectId:id}" -o json
   ```

2. Add the {fabric_user_count} Power BI and Fabric permissions **[O]** found in `setup/entra-app/check-rights` item 5, one `<id>=Scope` pair per permission, each typed as its own argument. In zsh a variable holding several pairs is passed as one argument and nothing is added. Do not hide the output.

   ```sh
   az ad app permission add --id <APP_ID> --api {fabric_api} --api-permissions <id1>=Scope <id2>=Scope …
   ```

   Only if the user agreed to it in `setup/entra-app/ask-permission`, add the administrator permission from item 6 the same way, in its own command.

3. Add the Azure Storage permission **[O]**:

   ```sh
   az ad app permission add --id <APP_ID> --api {storage_api} --api-permissions <storage-id>=Scope
   ```

   These commands print a hint to run `az ad app permission grant`. Do not run it.

4. Verify **[O]**:

   ```sh
   az ad app show --id <APP_ID> --query "{appId:appId, signInAudience:signInAudience, publicClientRedirectUris:publicClient.redirectUris, isFallbackPublicClient:isFallbackPublicClient, webRedirects:web.redirectUris, secrets:length(passwordCredentials), certs:length(keyCredentials), permissions:requiredResourceAccess[].{resource:resourceAppId, count:length(resourceAccess)}}" -o json
   ```

   Expect `signInAudience` `AzureADMyOrg`, `publicClientRedirectUris` `["http://localhost"]`, `isFallbackPublicClient` `false`, no web redirects, `secrets` and `certs` both `0`, and two entries under `permissions`, in either order: `{fabric_api}` with `count` {fabric_user_count} (one more if the administrator permission was added) and `{storage_api}` with `count` {storage_user_count}.

5. Tell the user the application (client) ID, that the app now exists in their tenant, and the removal command with the real ID.

Next: `setup/sign-in`.
