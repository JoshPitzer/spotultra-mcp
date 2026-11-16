# Naming people, groups and service principals: an optional directory lookup

Status: implemented at the owner's direction (case 11, parts A and B). Offline tests only. No sign-in to Microsoft Graph has been made with it and no consent was granted; what only a live sign-in can show is listed under "Not verified".

Date: 2026-11-15.

## Problem

A Fabric role assignment identifies a principal by its Microsoft Entra object ID. No Fabric, Power BI or OneLake operation lists users, groups or service principals, and the MCP signed in only to Fabric, Power BI and OneLake. So "give kelly@example.com the Owner role on the connection Sales DB" could not run without the person finding and typing a GUID. Two things were missing: a pointer from an operation that takes only the object ID to the one that takes an email address, and a way to look a principal up.

## Decision

### Part A: the pointer is corpus content

The corpus names, in the first paragraph of "What it does" of each operation that takes only an object ID, the operation on the other plane that takes a user's sign-in name. That paragraph is the `description` search and describe return, so the pointer reaches the client model with no change here. The corpus finds the pairs with a check of its own.

### Part B: the lookup is optional and off until the user chooses it

1. **A fourth sign-in resource, `graph`, marked optional.** `runtime.json` `authentication.resources.graph` carries `optional: true`. An optional resource is part of a sign-in only when the user chose the directory lookup, and only with the own Entra app. A login without it is `complete`. A login in which Microsoft refuses it is also `complete`: it is reported `ready: false` with Microsoft's error, and everything else works.
2. **The choice is recorded in the profile**: `authentication.directory_lookup`, a list of kinds. `auth login --directory-lookup users,groups` sets it; `none` clears it. The kinds and the Microsoft Graph permission of each are in `config/setup/permissions.json` (`graph`, `optional`): `users` `User.ReadBasic.All`, `groups` `GroupMember.Read.All`, `service_principals` `Application.Read.All`. The names and consent types were read from Microsoft's Graph permissions reference on 2026-11-15: the first needs no administrator, the other two do.
3. **Sign-in asks only for what a user can approve** ([0012](0012-named-sign-in-scopes.md) applied to Graph). The `graph` request names the user-consent permissions of the chosen kinds. It never names an administrator permission; Microsoft includes one in the token once a tenant administrator has granted it. When the chosen kinds have no user-consent permission, the request is `https://graph.microsoft.com/.default`. Graph scopes are not added to the first consent prompt, so the Fabric sign-in is unchanged whether or not the lookup is chosen, and an administrator permission registered on the app never blocks a sign-in.
4. **What Microsoft granted is recorded locally.** After a login, the scopes returned for each optional resource are written beside the account selection (`cache.grants_file`), keyed to that account. Status and the planner read that record; neither calls Microsoft. Logout removes it.
5. **`spotultra_status` reports `directory_lookup`**: `enabled`, `kinds` (each kind true only when it was chosen and its permission is in the record), `chosen`, and a sentence saying what to do.
6. **The provider table gains the plane `Graph`** (`microsoft-graph`, `https://graph.microsoft.com`, resource `graph`, `optional: true`). A directory list is not called while its sign-in is not enabled: the call is refused with `directory_lookup_not_enabled` before any token is requested.
7. **The value-source shape gains two keys**, both from the corpus: `lookup` on a `gap` record and on a condition's gap resource (`{ by, sources }`), and `match_filter` on an identity source.
8. **The planner** (`Planner.lookup`, `src/planning/build.ts`) reads the sibling type first. Until it is known, the ID is `awaiting_choice` and is not asked. When the type has a directory list and the lookup of that list's operation is enabled, the question offers `match` on the members the corpus lists, and `value` for a stated ID. An operation of an optional provider is enabled when a scope is recorded for its resource that the operation's evidence card documents; the application hands over only the recorded scopes that belong to the kinds the user chose, so a permission Microsoft granted for a kind the user did not choose enables nothing. Otherwise the gap question is asked as before, and when the reason is that the lookup is not enabled, the question says so and names three ways forward: the object ID as the person states it, the operation that takes an email address, or enabling the lookup in setup. A `match` answer that cannot be looked up is refused with the same text.
9. **A stated object ID is never looked up.** It is used as stated, with or without the lookup, so the route that worked before still works and never depends on Graph.
10. **A name is sent as the directory list's own filter.** A lookup or condition step on a source with `match_filter` binds the filter input to text built from the match pairs only (`userPrincipalName eq 'kelly@example.com'`, a single quote doubled). The runner is unchanged: it reads what the filtered request returns, compares every record by the matching rules, and stops with the candidates when more than one matches. A source with `match_filter` that has no match to send is blocked rather than read to its end.
11. **A set condition on a principal's ID takes a name** when the type condition is stated in the same `where`; that value says which list. Without it the answer is refused with the condition to add.
12. **Setup asks one question** (`setup/entra-app/directory-lookup`), explains it when asked, adds only the permissions of the kinds the user chose, and grants no consent.

## Choices made where the case left them open

- **The permissions**: the three on the case page, confirmed. `Group.ReadBasic.All` is named on Microsoft's "List groups" page but is not in the permissions reference; it was not used.
- **One question, three kinds.** The kinds differ only in who can approve them, which the page says before the user chooses.
- **The Azure CLI identity is not offered the lookup.** No app is created there, and what a Graph token for that client may do was not checked.
- **Text in a filter**: only through `match_filter`, which the corpus gives by ruling to the three directory lists; a set's text conditions are still never sent as filters.
- **Guests**: a user is matched on `displayName`, `userPrincipalName` or `mail`, as the person names it, and a guest by `mail`. Setup says the lookup does not work for an account that is itself a guest.
- **Routing by answer form**: a `value` is the stated ID and a `match` is a lookup. The planner still needs to know whether the lookup is enabled, because the plan must say when it is not.
- **Never the wrong principal**: nothing picks among several matches, a kind with no list falls back to the stated ID, and an input inside a list (`principals[].id`) is not looked up.

## Not verified

Each needs a sign-in to the development tenant, which this work did not make:

- that a `graph` sign-in for `User.ReadBasic.All` shows one consent prompt for it and returns the scope;
- that a token then carries an administrator Graph permission once an administrator has granted it, without being asked for by name;
- that the three Graph lists answer the `$filter` and `$select` requests as the corpus contracts say, and follow `@odata.nextLink`;
- how Graph compares the filter value (case, outer spaces) against the matcher's rule; a filter that returns too little would report no match, never a wrong one;
- the `az ad sp show` and `az ad app permission add` commands for Microsoft Graph in the setup pages, which are marked **[N]**.

## Alternatives

- **Replace the gap with an identity source.** Rejected: a stated ID would then be checked against the Graph list, and a user who declined the lookup could no longer use the ID route at all.
- **Add the Graph permissions to every app.** Rejected: the lookup is the user's choice, and two of the three need an administrator.
- **Read the whole directory and match locally.** Rejected: a directory can hold far more objects than a planned run should read.
