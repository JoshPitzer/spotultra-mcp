# Named sign-in scopes: administrator consent is never a condition of signing in

Status: implemented at the owner's direction and verified live: the sign-in (below), and the granted scopes in a refusal report (item 6) in the re-run of case 2 test 5 on build `79bff24d…`. The offline suite passed on build `dist/cli.mjs` sha256 `b5615bae…` on 2026-11-15 (342 tests, 337 pass, 5 skipped, 0 fail). Amends [0003](0003-stdio-first-implementation.md) for the scopes requested at sign-in.

Date: 2026-11-15.

## Problem

An account that is not an administrator, a B2B guest in the development tenant, could not sign in with the user-owned app. Microsoft answered "Need admin approval".

Read-only checks of the tenant showed the cause:

- Sign-in requested `<resource>/.default` for Fabric, Power BI and Azure Storage. `.default` asks for every permission registered on the app for that API.
- The app registers the 30 Power BI Service permissions of type `User`, plus `Tenant.ReadWrite.All`, which is of type `Admin`, and Azure Storage `user_impersonation`. The setup guidance adds the administrator permission only on the user's yes; it had been added here.
- The only consent grant was the owner's own, which includes `Tenant.ReadWrite.All`.
- The tenant's user consent policies (`microsoft-user-default-recommended` and `microsoft-user-default-allow-consent-apps`) let users consent to every delegated permission of any app, except listed Microsoft Graph and Exchange permissions. None of the app's permissions is excluded, and the app does not require user assignment.

So every user without a grant for `Tenant.ReadWrite.All` was asked for it at sign-in, and an account that cannot consent to an administrator permission could not sign in at all.

## Decision

1. **In the own-app mode, sign-in asks for the permissions a user can consent to, by name.** The scopes for each authentication resource are built from the `user` list of the API that `runtime.json` `sign_in_scopes.modes.own-app` names for it in `config/setup/permissions.json`, written as `<audience>/<permission>`. The administrator permissions in that file's `admin` lists are never requested at sign-in, whatever is registered on the app.
2. **One consent prompt.** The first interactive request also asks consent, through MSAL's `extraScopesToConsent`, for the scopes of each other API the sign-in needs (Azure Storage). Fabric and Power BI are one API with two audiences, so it is asked for once.
3. **Granted scopes are reported.** Login output adds `granted_scopes`, per resource, as Microsoft returned them with the token.
4. **Unchanged:** the Microsoft CLI identity mode keeps `.default`. That client is a Microsoft first-party application and was not affected. Application (client-credential) authentication keeps `.default`, which client credentials require. Both still read `authentication.resources` in `runtime.json`.

5. **A later browser request never asks the user to choose the account again.** When a later resource's silent request needs interaction, the browser request for it carries the signed-in account as a login hint and no `prompt`, so Microsoft's existing browser session completes it unless it truly needs the user. Only the first request uses `select_account` (or `consent` when asked). Login output adds `browser_requests`: each resource that went to the browser and, for a later one, the Microsoft error of the silent request before it.

6. **Granted scopes reach refusal reports.** The authentication keeps, in memory, the scopes Microsoft returned with each token, per account and resource. The application passes them to `api-operations` (`OperationCredentialSource.granted`; not in the Microsoft CLI mode, whose tokens carry `user_impersonation` only). A 401 or 403 reply that names the scopes Microsoft documents now adds `granted_scopes` and `not_granted`, and its `scope_hint` says that the refusal is not a missing permission, with Microsoft's own code, when the account holds every documented scope; names what is held and what is not when it holds some; and keeps the permission hint when it holds none or the scopes could not be checked. Amended 2026-11-15 after a 403 `DMTS_PowerBIDataMovementGatewayNotSupportedError` was reported with a misleading permission hint.

## Data ownership

`config/setup/permissions.json` stays the one list of permissions; the setup guidance renders it and sign-in now reads it. `runtime.json` `sign_in_scopes` owns only which API each resource uses, its audience, which consent class is requested at sign-in, and the separator. Every permission in it must be one its API publishes, enabled and in the consent class it is listed under; `test/permissions.test.mjs` checks this against `data/published-permissions.json`. In the development tenant on 2026-11-15 the Power BI Service published 202 delegated permissions and none for tags or domains, although Microsoft's reference pages name `Tag.Read.All` (`GET /v1/tags`) and `Domain.Read.All` (`GET /v1/domains`); asking for them at sign-in fails with `AADSTS650053`, so they are not listed, and those operations cannot be called with a user sign-in there.

## Consequences

- An account that is not an administrator can sign in wherever the tenant's consent settings let users consent to the app's user permissions. Where they do not, Microsoft still asks for approval; that is a tenant setting, which the setup guidance now says, instead of telling the agent to remove the administrator permission from the app.
- An existing app registration and existing consent grants need no change. A registered administrator permission stays on the app and stays granted to whoever has it. Its tokens still carry it, because Microsoft includes every consented scope for the resource in the token.
- An account that has not been granted the administrator permission is refused by the admin APIs. A per-operation report of the missing permission and a way to request it later are not part of this change; they follow with the account tool proposed for sign-in through the MCP.
- Microsoft's documentation does not say whether a B2B guest may consent under a tenant's user consent settings. In the development tenant one could (below); other tenants may differ.

## Verification

2026-11-15, development tenant, build with `dist/cli.mjs` sha256 `206904a34d6e063efaf80b762713ffa8ba623b8b4a57219b3b037fce84a0d925`. After `auth logout`, `auth login` with the tenant and the app's client ID, the owner choosing the B2B guest account that had been refused before, returned `complete: true` with that account, `fabric`, `powerbi` and `onelake` all ready, and `granted_scopes` with no `Tenant.*` entry. No administrator-approval screen was shown.

The owner had to sign in twice during that login. The only code path that opens a second browser window is the fallback for a later resource whose silent request raised an interaction-required error, and that fallback sent `prompt: select_account`, which shows Microsoft's account picker again. Decision 5 removes the picker from the fallback and records the Microsoft error that caused it. Why the silent request needed interaction cannot be read from the code; the next sign-in's `browser_requests` will show it.

2026-11-15, build with `dist/cli.mjs` sha256 `139eb32d86f22d77476bee30715c00ff2de112834c9bd8744a30f20833f574ab`. After `auth logout`, `auth login` for a returning member account with consent already recorded returned `complete: true`, all three resources ready, and one browser request (`fabric`): one browser sign-in. A fresh account, with no consent recorded, has not been tried with this build, so one sign-in and one consent prompt for a new account is unverified, and so is the reason for the earlier second request.

Observed at the same time and left to the account-tool work: with an account already in the shared Keychain cache, `auth login` reused it without opening the browser, also from a separate state home, so signing in as another account needed `auth logout` first; and a running server reported `restart_required: true` after the account changed.

## Alternatives

- **Remove the administrator permission from the app.** Rejected: the owner wants it optional, not absent, and `.default` would pick up any administrator permission added later.
- **Keep `.default` and require an administrator to grant consent for the tenant.** Rejected: it makes administrator consent a condition of signing in.
