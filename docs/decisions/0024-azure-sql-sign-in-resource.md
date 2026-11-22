# An Azure SQL Database sign-in resource

Status: implemented at the owner's direction; built, offline tests pass in the full suite; the `sql` resource was signed in to and its token used live on 2026-11-20 through the SQL token fill ([0025](0025-sql-token-fill.md), "Live use").

Date: 2026-11-19.

## Problem

A Fabric warehouse or SQL analytics endpoint accepts only a token whose audience is Azure SQL Database (`https://database.windows.net`). Setting OAuth2 credentials on the data source a paginated report creates for a warehouse needs such a token in the request. Sign-in covered Fabric, Power BI, Azure Storage and, optionally, Microsoft Graph, so Spotultra could not obtain one, and the server refuses a token the client supplies. In two runs outside Spotultra a script obtained the token with the Azure CLI, whose Microsoft client is already authorized for that API.

## Decision

1. **One more permission on the own app.** `config/setup/permissions.json` lists Azure SQL Database (`022907d3-0f1b-48f7-badc-1ba6abab6d66`) with the delegated permission `user_impersonation`. Microsoft publishes it for user consent (`data/published-permissions.json`, read 2026-11-19), so [0012](0012-named-sign-in-scopes.md) holds: sign-in still never needs an administrator.
2. **One more required sign-in resource, `sql`.** `runtime.json` gives it the audience `https://database.windows.net` and the `sql` permissions in the own-app mode, and `.default` for the Microsoft CLI identity. The first interactive request asks consent for it with the others, as for Azure Storage.
3. **Setup adds it.** The setup guidance looks the permission up, names it when asking the user, adds it to the app, expects it in the verification, and says what to do for an app registered before this decision.

## Scope

This record adds the permission and the sign-in only. Filling the token into a request is decided in [0025](0025-sql-token-fill.md): the server fills it, at send time, only into fields the corpus declares, and the client never handles it.

## Alternatives considered

- **An optional resource, like `graph`.** Rejected: the optional path is tied to the directory lookup's kinds, and a user can consent to this permission, so it costs no extra prompt at first sign-in.
- **Letting the client pass a token it obtained itself.** Rejected: the client must not handle the user's tokens.

## Consequences

- An app registered earlier lacks the permission. Its login returns `complete: false` with `sql` not ready until the permission is added and the user consents (`auth login --resource sql --consent`); the other resources keep working.
- Login acquires one more token.
