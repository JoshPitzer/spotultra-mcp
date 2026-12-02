Needed only when the user chose the own Entra app and no app is configured yet (status shows no `client_id`).

Four parts, in this order. Each is its own page:

1. `setup/entra-app/check-rights`: establish with read-only Azure CLI commands whether the user may create the app, and look up the permission IDs.
2. `setup/entra-app/directory-lookup`: retain people lookup as the setup default and ask only about unresolved optional Groups or Applications choices; for an existing app, after sign-in and `{program} app consent`.
3. `setup/entra-app/ask-permission`: tell the user exactly what will be created and get their explicit yes.
4. `setup/entra-app/create`: create the app, add the {user_permission_count} delegated permissions (and the administrator permission, and the directory lookup permissions, only where the user agreed), verify.

Then continue with `setup/sign-in`.
