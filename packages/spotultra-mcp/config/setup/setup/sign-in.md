Needed when status lists `sign_in` or `account` as pending.

1. Explain: **“Next, Microsoft will open in your browser so you can sign in and review the access SpotUltra requests. Please use the account and organization you selected. Your password stays in Microsoft’s sign-in page. Are you ready for me to open it?”** Retain an explicit ready/open-browser approval already given for this step. The command waits for the user to finish in the browser and gives up after a few minutes. Then run one of:

   ```sh
   {program} auth login --tenant <tenant-id> --client-id <app-id>
   {program} auth login --tenant <tenant-id> --auth-mode microsoft-cli
   ```

   When status already shows the `tenant_id` and, for the own app, the `client_id`, `{program} auth login` alone is enough.

   If the user chose the directory lookup in `setup/entra-app/directory-lookup`, add `--directory-lookup <kinds>` to the own-app command, with the kinds separated by commas, for example `--directory-lookup users,groups`. Spotultra remembers the choice. Leave the option out when the user chose none.

   The login signs in to four resources in turn: `fabric`, `powerbi`, `onelake` and `sql`, and to a fifth, `graph`, only when the directory lookup was chosen. The user normally sees one browser sign-in and one consent prompt, which covers all four; the others follow without a prompt. If Microsoft still needs the user for a later resource, a browser tab opens for the same account without asking the user to choose it again. `browser_requests` in the output lists each browser request and, for a later one, the Microsoft error that made it necessary. A login that signs in to at least one resource saves the tenant, the client ID and the mode to the profile.
2. With the own app, the user sees Microsoft's consent prompt at the first sign-in and approves it. Sign-in asks for the {user_permission_count} delegated permissions by name, none of which needs an administrator, and never for the administrator permission {fabric_admin_names}, even when it is on the app. If the prompt still says administrator approval is required, stop and tell the user; the tenant's consent settings do not let this user consent, and `setup/sign-in-problems` says what to do.
3. With the directory lookup chosen, the sign-in to `graph` may show a second consent prompt, for the {graph_name} permissions of the chosen kinds that a user can approve ({graph_user_names}). It never asks for a permission an administrator must approve; such a kind starts working once a tenant administrator has granted it and the user signs in again. If `graph` comes back with `ready: false`, the login is still complete and everything else works; tell the user the lookup is not enabled yet and why (`microsoft_error`, `microsoft_code`), and that they may continue without it.
4. Read the output. `complete: true` means every required resource is ready. `granted_scopes` lists, per resource, the permissions the signed-in account holds. If it is `false`, or the command fails with `auth_login_failed`, go to `setup/sign-in-problems`.
5. Run `{program} status` and confirm `onboarding.pending` is empty. `directory_lookup` says whether the lookup is enabled and for which kinds; tell the user.
6. If you reach Spotultra through its MCP tools, call `spotultra_status`. When it lists `restart` under `to_do`, the running server still holds the state it started with. Create a fresh verification sub-session to load the updated state using `setup/rules`, collect its result yourself, and keep this setup session open through the optional CLI decision and setup. Use a separate new chat/session, not a subagent.

Next: `setup/register-client` if Spotultra is not yet registered in the user's MCP client, otherwise `setup/cli`.

After sign-in, summarize the result in terms of the selected organization and available capability. Keep resource names, permission codes and raw response fields as supporting diagnostics. If approval is pending, explain who needs to act, what is still available and what will be deferred; do not describe a consent request as already granted.
