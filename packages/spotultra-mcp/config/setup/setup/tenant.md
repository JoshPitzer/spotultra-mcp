Needed only when status lists `sign_in` as pending. If status already shows a `tenant_id`, tell the user which tenant is recorded, ask them to confirm it, and go to `setup/entra-app/check-rights`.

Ask which Microsoft work or school account they want if that is not already known: **“Which Microsoft work account should SpotUltra use?”** Then list the discovered organizations by name and ask: **“Which organization should SpotUltra connect to?”** Resolve IDs and technical metadata yourself; show a domain only when two organizations share a name. Call it an organization; say tenant only if the user does. Retain an explicit choice already made for this installation; do not repeatedly ask for it or silently infer it from an existing Azure session.

List the organizations with:

```sh
az rest --method GET --url "https://management.azure.com/tenants?api-version=2020-01-01" --query "value[].{name:displayName, domain:defaultDomain, id:tenantId, category:tenantCategory}" -o json
```

1. Ask which Microsoft work or school account the user wants to use if they have not already chosen one. If the user wants a different account, run `az login --allow-no-subscriptions` and have them sign in with that account. Once they choose, check the Azure CLI session and compare its identity **[O]**:

   ```sh
   az account show --query "{tenantId:tenantId, tenantDefaultDomain:tenantDefaultDomain, tenantDisplayName:tenantDisplayName, userName:user.name, userType:user.type}" -o json
   ```

   When `tenantDisplayName` or `tenantDefaultDomain` is `null`, as it often is for a tenant without an Azure subscription, read them from Microsoft Graph now, before asking the user anything:

   ```sh
   az rest --method GET --url https://graph.microsoft.com/v1.0/organization --query "value[].{id:id, name:displayName, domain:verifiedDomains[?isDefault].name | [0]}" -o json
   ```

   Use the entry whose `id` matches `tenantId`, so you can name the organization. If this read fails, say in one sentence that its name could not be read, and identify it by its tenant ID.

2. **Ask** the organization question from the top of this section. If the CLI is signed in to the chosen account, include its current organization as an option, by name, adding its domain only when two options share a name. Keep any tenant choice the user already explicitly made. An organization name or a domain such as `contoso.com` is enough; the user does not need to know the tenant ID. If they send a Power BI link, its `ctid` value is the tenant ID.
3. If the CLI session is already on the selected tenant, skip this item. If the session existed before setup, **ask** in one short question before switching it, since other work may use that session. Otherwise, say in one sentence that Microsoft sign-in is opening in the browser for the selected organization. Then run the command below and let the user finish in their regular browser **[N]**. `--allow-no-subscriptions` is needed because a Power BI tenant may have no Azure subscription.

   ```sh
   az login --tenant <domain-or-tenant-id> --allow-no-subscriptions
   ```

   On Windows, if the account broker or a subscription prompt keeps `az login` from opening the regular browser sign-in, set `AZURE_CORE_LOGIN_EXPERIENCE_V2=off` and `AZURE_CORE_ENABLE_BROKER_ON_WINDOWS=false` for that one command only, and restore their previous values afterwards.

   Then run item 1 again, including the Graph read when a name or domain is `null`. Keep the sign-in scoped to that tenant.
4. When the user picked an organization from the list you showed, that choice is the confirmation: do not ask again. **Ask** to confirm only when the user named an organization, domain or ID you did not list, or when the verified name differs from what they said; then ask in one short question that names the organization. Require `userType` to be `user` and the username to match the chosen account. Resolve any mismatch with the user before saving the tenant or checking resources.
5. Save the confirmed tenant ID, without signing in:

   ```sh
   {program} tenant set --tenant <tenant-id>
   ```

   It saves `authentication.tenant_id` in the profile, keeps the other settings, and records the tenant in `spotultra-data` for the CLI. Do not edit the profile yourself. When it replaces a different tenant, its reply names the `previous_tenant_id`, and it removes a saved app ID, which belongs to the old tenant's app, and names it as `removed_client_id`. Its `warnings` say when an environment variable overrides the saved tenant or when `spotultra-data` is not ready yet. Tell the user about each of these in one sentence, then follow its `next`. Run `{program} status` and confirm `sign_in.tenant_id` shows it; `auth login` uses the saved tenant without `--tenant` from then on.
6. If the user chooses the own Entra app and setup started an Azure CLI sign-in, `setup/finish` offers to sign out of it. Only if the user asks, say where the Azure CLI keeps its own sign-in: `~/.azure` (`%USERPROFILE%\.azure` on Windows), which is not encrypted on macOS and Linux and is encrypted for the current user on Windows.

Next: `setup/entra-app/check-rights`, now, before the sign-in question. Its read-only checks establish whether the user may register apps and whether a compatible `{app_display_name}` app already exists in the confirmed tenant. Keep those results for `setup/sign-in-option`, which comes after it whatever they are.
