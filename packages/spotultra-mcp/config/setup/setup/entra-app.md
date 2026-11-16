Needed only when the user chose the own Entra app and no app is configured yet (status shows no `client_id`).

Four parts, in this order. Each is its own page:

1. `setup/entra-app/check-rights`: establish with read-only Azure CLI commands whether the user may create the app, and look up the permission IDs.
2. `setup/entra-app/directory-lookup`: ask whether the user wants the optional lookup of users, groups and service principals by name, and for which kinds.
3. `setup/entra-app/ask-permission`: tell the user exactly what will be created and get their explicit yes.
4. `setup/entra-app/create`: create the app, add the {user_permission_count} delegated permissions (and the administrator permission, and the directory lookup permissions, only where the user agreed), verify.

Then continue with `setup/sign-in`.
