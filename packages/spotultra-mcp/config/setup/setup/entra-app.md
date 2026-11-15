Needed only when the user chose the own Entra app and no app is configured yet (status shows no `client_id`).

Three parts, in this order. Each is its own page:

1. `setup/entra-app/check-rights`: establish with read-only Azure CLI commands whether the user may create the app, and look up the permission IDs.
2. `setup/entra-app/ask-permission`: tell the user exactly what will be created and get their explicit yes.
3. `setup/entra-app/create`: create the app, add the {user_permission_count} delegated permissions (and the administrator permission only if the user agreed), verify.

Then continue with `setup/sign-in`.
