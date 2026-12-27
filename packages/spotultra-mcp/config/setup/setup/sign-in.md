Needed when status lists `sign_in` or `account` as pending.

First check that SpotUltra's sign-in components load, even when the package was already installed; `status` and `--help` do not show this. Run `node "<package folder>/verify-auth.mjs"`, where `<package folder>` is the folder above the `dist` folder that holds the program in `{program}`. It must exit with code 0. If it fails, stop before sign-in and tell the user: the package was most likely installed without the install scripts of its sign-in dependencies. With their approval, reinstall the same version with those scripts allowed, as the SpotUltra install guide for their system shows with npm's `--allow-scripts`, then run the check again.

1. Open sign-in and choose the sign-in option already approved in this step.

   **Azure CLI sign-in (default).** This uses the Azure CLI sign-in already on this computer and opens no browser. Say one sentence: **“I'm connecting SpotUltra to your Azure CLI sign-in.”** Run:

   ```sh
   {program} auth login --tenant <tenant-id> --auth-mode azure-cli
   ```

   **Own Entra app.** As you run the command, say one sentence: **“Microsoft sign-in is opening in your browser, so please sign in there with the account you chose.”** The command waits for the user to finish in the browser and gives up after a few minutes. Run:

   ```sh
   {program} auth login --tenant <tenant-id> --client-id <app-id>
   ```

   When status already shows the `tenant_id` and, for the own app, the `client_id`, `{program} auth login` alone is enough.

   Pass the effective lookup list explicitly on the own-app command as `--directory-lookup <kinds>`: normally `users`, adding selected or reused `groups` and/or `service_principals`. Preserve an explicit exclusion; use `none` for an explicit disable choice. Spotultra remembers the list. Before the first full sign-in, prefer completing any missing administrator consent for selected Groups/Applications. If it is pending, report only those capabilities as pending and continue base setup where possible. Do not force renewed consent for an existing verified grant.

   The login signs in to five resources in turn: `fabric`, `powerbi`, `onelake`, `sql` and `kusto`, and to a sixth, `graph`, only when the directory lookup was chosen. With the Azure CLI sign-in, no browser opens and there is no consent prompt. With the own Entra app, the user normally sees one browser sign-in and one consent prompt, which covers all five; the others follow without a prompt. If Microsoft still needs the user for a later resource, a browser tab opens for the same account without asking the user to choose it again. `browser_requests` in the output lists each browser request and, for a later one, the Microsoft error that made it necessary. A login that signs in to at least one resource saves the tenant, the client ID and the mode to the profile.
2. With the own app, the user sees Microsoft's consent prompt at the first sign-in and approves it. Sign-in asks for the {user_permission_count} delegated permissions by name, none of which needs an administrator, and never for the administrator permission {fabric_admin_names}, even when it is on the app. If the prompt still says administrator approval is required, stop and tell the user; the tenant's consent settings do not let this user consent, and `setup/sign-in-problems` says what to do.
3. With directory lookup selected, Graph may require a separate browser interaction. People lookup requests the user-consentable permission by name ({graph_user_names}), subject to tenant policy. A lookup list containing only administrator-permission kinds uses Graph `.default` to retrieve permissions already granted; do not use a forced consent prompt as a substitute for administrator approval. After administrator consent, sign in again and verify the returned scopes and each kind. If Graph reports `ready: false`, explain its `microsoft_error` and `microsoft_code`; base sign-in can still be complete while lookup is pending.
4. Read the output. `complete: true` means every required resource is ready. `granted_scopes` lists, per resource, the permissions the signed-in account holds. If it is `false`, or the command fails with `auth_login_failed`, go to `setup/sign-in-problems`.
5. Run `{program} status` and confirm `onboarding.pending` is empty. With the own app, also run `{program} app consent`: it lists, per permission, what Microsoft has granted to the signed-in account, the administrator permission included. `incomplete`, with exit code 1, means a required permission is not granted: go to `setup/sign-in-problems`. `unverified` is not missing; give its `reason`. Only after the first sign-in of an existing app, return to `setup/entra-app/directory-lookup` now to settle the optional lookup kinds; it sends you on from there. After any later sign-in, do not return to it. Check the lookup in both outputs: `granted_scopes.graph` is in the `auth login` output, while `directory_lookup.enabled` and each `directory_lookup.kinds.<kind>` boolean are top-level fields of the `{program} status` output, not of `auth login`. Every intended kind must be `true` in `directory_lookup.kinds` before claiming it works; applications use `service_principals`. `complete: true` and Graph `ready: true` alone are insufficient. Report partial availability accurately without dropping pending choices. `auth login` gets fresh optional-resource tokens from Microsoft rather than reusing an older access token after consent changes. Normal tool operations retain silent caching.
6. Do not call `spotultra_status` or start a verification session here. Keep this setup session open through client registration and the optional CLI; `setup/verify` checks that a fresh session loads the tools and the new sign-in, last.

Next: `setup/register-client` if Spotultra is not yet registered in the user's MCP client, otherwise `setup/cli`.

After sign-in, say in one sentence whether sign-in worked for the selected organization. If approval is pending, say in one sentence who needs to act and what waits for it; do not describe a consent request as already granted. Give resource names, permission codes and raw response fields only if the user asks.
