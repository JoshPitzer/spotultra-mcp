Needed only when the user chose the own Entra app and no app is configured yet (status shows no `client_id`).

Four parts, each its own page. The first already ran right after the tenant was confirmed; the other three run here, in this order:

1. `setup/entra-app/check-rights`: establish with read-only Azure CLI commands whether the user may create the app and whether a compatible app already exists, and look up the permission IDs. Use the results it gave before `setup/sign-in-option`; run it again only if the tenant or the Azure CLI session has changed since.
2. `setup/entra-app/directory-lookup`: retain people lookup as the setup default and ask only about unresolved optional Groups or Applications choices; for an existing app, after sign-in and `{program} app consent`.
3. `setup/entra-app/ask-permission`: tell the user exactly what will be created and get their explicit yes.
4. `setup/entra-app/create`: create the app, add the {user_permission_count} delegated permissions and the directory lookup permissions of the effective list (people lookup by default; the administrator permission and Groups or Applications lookup only where the user agreed), verify.

Then continue with `setup/sign-in`.
