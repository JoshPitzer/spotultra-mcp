Needed when status lists `sign_in` or `account` as pending.

1. Tell the user a browser window will open for the Spotultra sign-in and **ask** whether they are at the computer and ready. The command waits for the user to finish in the browser and gives up after a few minutes. Then run one of:

   ```sh
   {program} auth login --tenant <tenant-id> --client-id <app-id>
   {program} auth login --tenant <tenant-id> --auth-mode microsoft-cli
   ```

   When status already shows the `tenant_id` and, for the own app, the `client_id`, `{program} auth login` alone is enough.

   The login signs in to three resources in turn: `fabric`, `powerbi` and `onelake`. The user normally sees one browser sign-in and one consent prompt, which covers all three; the others follow without a prompt. If Microsoft still needs the user for a later resource, a browser tab opens for the same account without asking the user to choose it again. `browser_requests` in the output lists each browser request and, for a later one, the Microsoft error that made it necessary. A login that signs in to at least one resource saves the tenant, the client ID and the mode to the profile.
2. With the own app, the user sees Microsoft's consent prompt at the first sign-in and approves it. Sign-in asks for the {user_permission_count} delegated permissions by name, none of which needs an administrator, and never for the administrator permission {fabric_admin_names}, even when it is on the app. If the prompt still says administrator approval is required, stop and tell the user; the tenant's consent settings do not let this user consent, and `setup/sign-in-problems` says what to do.
3. Read the output. `complete: true` means every resource is ready. `granted_scopes` lists, per resource, the permissions the signed-in account holds. If it is `false`, or the command fails with `auth_login_failed`, go to `setup/sign-in-problems`.
4. Run `{program} status` and confirm `onboarding.pending` is empty.
5. If you reach Spotultra through its MCP tools, call `spotultra_status`. When it lists `restart` under `to_do`, tell the user to restart the MCP client or start a new session, because the running server still holds the state it started with.

Next: `setup/register-client` if Spotultra is not yet registered in the user's MCP client, otherwise `setup/finish`.
