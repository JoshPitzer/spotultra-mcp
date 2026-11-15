Needed only when status lists `sign_in` as pending. If status already shows a `tenant_id`, tell the user which tenant is recorded, ask them to confirm it, and go to `setup/sign-in-option`.

1. Check whether the Azure CLI is already signed in, and to which tenant **[O]**:

   ```sh
   az account show --query "{tenantId:tenantId, tenantDefaultDomain:tenantDefaultDomain, tenantDisplayName:tenantDisplayName, userType:user.type}" -o json
   ```

2. **Ask** the user which Power BI tenant they want to work in. If the CLI is signed in, offer that tenant by display name and domain so they can simply confirm it. An organization name or a domain such as `contoso.com` is enough; the user does not need to know the tenant ID. If they send a Power BI link, its `ctid` value is the tenant ID.
3. If the CLI is not signed in, or is signed in to a different tenant, **ask** the user before starting a sign-in, then run the command below and let the user finish in the browser **[N]**. `--allow-no-subscriptions` is needed because a Power BI tenant may have no Azure subscription.

   ```sh
   az login --tenant <domain-or-tenant-id> --allow-no-subscriptions
   ```

   Then run the `az account show` command again.
4. Show the user the tenant's display name, default domain and tenant ID from the output, and **ask** them to confirm this is the tenant they mean. Require `userType` to be `user`. If it is the wrong tenant, return to item 2.
5. Record the confirmed tenant ID in the profile as `authentication.tenant_id`. `{program} status` shows the file path as `install.profile`. Create the file if it does not exist; if it exists, change only that key and keep everything else. The file is JSON:

   ```json
   {
     "authentication": {
       "tenant_id": "<tenant-id>"
     }
   }
   ```

   Run `{program} status` and confirm `sign_in.tenant_id` shows it; a tenant recorded this way is picked up without `--tenant` from then on.
6. Tell the user that the Azure CLI keeps its own sign-in in `~/.azure`, which is not encrypted on macOS and Linux, and that you will offer `az logout` at the end if you started that sign-in.

Next: `setup/sign-in-option`.
