Needed only when status lists `sign_in` as pending. If status already shows a `tenant_id`, tell the user which tenant is recorded, ask them to confirm it, and go to `setup/entra-app/check-rights`.

Explain the purpose in ordinary language before the account/organization choice: **“SpotUltra will connect to the Fabric and Power BI resources in the organization you choose, using your Microsoft permissions.”** Ask which Microsoft work or school account they want if that is not already known, then show discovered organization names and ask which organization to connect to. Explain once that Microsoft calls its directory a tenant. Resolve IDs and technical metadata yourself, showing them as supporting details when needed to distinguish organizations. Retain an explicit choice already made for this installation; do not repeatedly ask for it or silently infer it from an existing Azure session.

1. Ask which Microsoft work or school account the user wants to use if they have not already chosen one. Once they choose, check the Azure CLI session and compare its identity **[O]**:

   ```sh
   az account show --query "{tenantId:tenantId, tenantDefaultDomain:tenantDefaultDomain, tenantDisplayName:tenantDisplayName, userName:user.name, userType:user.type}" -o json
   ```

   When `tenantDisplayName` or `tenantDefaultDomain` is `null`, as it often is for a tenant without an Azure subscription, read them from Microsoft Graph now, before asking the user anything:

   ```sh
   az rest --method GET --url https://graph.microsoft.com/v1.0/organization --query "value[].{id:id, name:displayName, domain:verifiedDomains[?isDefault].name | [0]}" -o json
   ```

   Use the entry whose `id` matches `tenantId`, so the user sees the organization's name, default domain and ID together. If this read fails, show the tenant ID and say the name could not be read.

2. **Ask** the user which Power BI tenant they want to work in. If the CLI is signed in to the chosen account, show its current tenant as an option, by name and domain when item 1 found them. Keep any tenant choice the user already explicitly made. An organization name or a domain such as `contoso.com` is enough; the user does not need to know the tenant ID. If they send a Power BI link, its `ctid` value is the tenant ID.
3. If the CLI session does not match the selected account and tenant, **ask** before starting a sign-in, then run the command below for the selected tenant and let the user finish in their regular browser **[N]**. `--allow-no-subscriptions` is needed because a Power BI tenant may have no Azure subscription.

   ```sh
   az login --tenant <domain-or-tenant-id> --allow-no-subscriptions
   ```

   On Windows, if the account broker or a subscription prompt keeps `az login` from opening the regular browser sign-in, set `AZURE_CORE_LOGIN_EXPERIENCE_V2=off` and `AZURE_CORE_ENABLE_BROKER_ON_WINDOWS=false` for that one command only, and restore their previous values afterwards.

   Then run item 1 again, including the Graph read when a name or domain is `null`. Keep the sign-in scoped to that tenant.
4. Show the user the tenant ID and any display name and default domain you verified, and **ask** them to confirm this is the tenant they mean. Require `userType` to be `user` and the username to match the chosen account. Resolve any mismatch with the user before saving the tenant or checking resources.
5. Save the confirmed tenant ID, without signing in:

   ```sh
   {program} tenant set --tenant <tenant-id>
   ```

   It saves `authentication.tenant_id` in the profile, keeps the other settings, and records the tenant in `spotultra-data` for the CLI. Do not edit the profile yourself. When it replaces a different tenant, its reply names the `previous_tenant_id`, and it removes a saved app ID, which belongs to the old tenant's app, and names it as `removed_client_id`. Its `warnings` say when an environment variable overrides the saved tenant or when `spotultra-data` is not ready yet. Tell the user about each of these, then follow its `next`. Run `{program} status` and confirm `sign_in.tenant_id` shows it; `auth login` uses the saved tenant without `--tenant` from then on.
6. Tell the user that the Azure CLI keeps its own sign-in in `~/.azure` (`%USERPROFILE%\.azure` on Windows), which is not encrypted on macOS and Linux and is encrypted for the current user on Windows, and that you will offer `az logout` at the end if you started that sign-in.

Next: `setup/entra-app/check-rights`, now, before the sign-in question. Its read-only checks establish whether the user may register apps and whether a compatible `{app_display_name}` app already exists in the confirmed tenant. Keep those results for `setup/sign-in-option`, which comes after it whatever they are.
