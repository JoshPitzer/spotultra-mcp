Optional, and only for the own Entra app. With the Azure CLI identity the directory lookup is not offered; skip this page.

**Before asking, explain the benefit and then the approval requirements.** Start with: **“This optional feature lets your assistant find people, groups or applications by name when a task needs them, instead of asking you for Microsoft’s internal IDs.”** You can approve user name lookup yourself at sign-in if your tenant allows user consent. If your tenant restricts user consent for this permission, a tenant administrator must approve it. Entra group and service principal name lookups require a tenant administrator to grant consent before they can work.

If those name lookups are unavailable, you can still use Entra groups and service principals in operations that support them by providing their Microsoft Entra object IDs (GUIDs) from the selected tenant. For a service principal, use the object ID shown under Enterprise applications. You can choose user lookup only or skip directory lookup and continue setup.

Use the permission types from `setup/entra-app/check-rights` item 9 to explain which choices require administrator approval.

**Ask** the user one question: "Would you like to enable name lookup for people, groups or applications, or skip it for now?" The user may choose all three kinds, some of them, or none. Nothing is added without a yes, and a kind the user did not name is left out.

Explain the relevant purpose and actual permission scope before consent. Use the detail below to answer questions and support the choice; do not wait for the user to ask why:

- **What it is for.** Some Fabric operations identify a person, a group or an app only by an internal ID, its Microsoft Entra object ID. With the lookup the user can say "kelly@example.com" or "the Finance Analysts group" and Spotultra finds the ID. Without it the user gives the ID for those operations.
- **Where it matters.** Roles on connections and gateways, any role given to a group or a service principal, and selecting role assignments by who holds them.
- **What it lets the app do.** Read the basic profile of users (name, sign-in name, mail address), read groups, and read service principals in the user's directory, through Microsoft Graph. The app acts only as the signed-in user, so it reads only what that user can already read. It cannot change anything in the directory. Spotultra reads only the name, the sign-in name, the mail address and the ID, and only for the name it is asked to find.
- **What it needs.** One permission on Microsoft Graph for each kind: users {graph_users_names}, groups {graph_groups_names}, service principals {graph_service_principals_names}. For each, say whether an administrator must approve it, from the `type` read in `setup/entra-app/check-rights` item 9: `User` means the user approves it themselves at sign-in; `Admin` means a tenant administrator must grant it.
- **If the user says no.** Everything else works. Naming a user by email address still works where Power BI accepts it, such as workspace users. The lookup can be added later.

For a kind whose permission is of type `Admin`, setup adds the permission to the app if the user chooses it. A tenant administrator grants consent separately. The other chosen kinds can work while approval is pending.

Also tell the user that the lookup does not work for an account that is a guest in the tenant: Microsoft does not let a guest list the directory.

Record the user's answer as a list of kinds, written exactly `users`, `groups`, `service_principals`, or `none`. It is used three times:

1. `setup/entra-app/ask-permission` names the permissions of the chosen kinds with the others.
2. `setup/entra-app/create` adds them to the app.
3. `setup/sign-in` passes the list as `--directory-lookup <kinds>`, which Spotultra remembers.

**Adding it later, to an installation that already works.** Ask the same question. Three things are needed, and say so before starting:

- **The app.** It is the app registration whose application (client) ID `spotultra_status` shows as `client_id`. That value is the app's ID, not an object ID and not the tenant ID; find the app by it.
- **The right to change that app.** Adding a permission to an app registration needs the user to be an owner of that app, or to hold a Microsoft Entra role that manages app registrations (Application Administrator, Cloud Application Administrator or Global Administrator). A user without it cannot add the lookup themselves: someone who has the right must add the permissions.
- **Consent.** A permission of type `User` is approved by the user at the sign-in below. One of type `Admin` stays off until a tenant administrator grants consent for it; setup neither grants it nor asks an administrator.

Look up the permission IDs as in `setup/entra-app/check-rights` item 9, get the user's explicit yes as in `setup/entra-app/ask-permission`, and add the permissions of the chosen kinds to the existing app as in `setup/entra-app/create` item 4. Then, with the user ready at the browser, run:

```sh
{program} auth login --directory-lookup <kinds> --resource graph --consent
```

It signs in to Microsoft Graph only and shows the consent prompt for the user permissions chosen. `spotultra_status` then reports under `directory_lookup` which kinds are enabled. To turn the lookup off again, run `{program} auth login --directory-lookup none`; the permissions stay on the app until someone removes them there.

Next: `setup/entra-app/ask-permission`.
