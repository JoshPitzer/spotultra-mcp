Needed only when status lists `sign_in` as pending. The `authentication.mode` value in status is only the default until the user has chosen here.

Base the question on the results of `setup/entra-app/check-rights`, which ran after the tenant was confirmed. Where this page asks, ask one short yes-or-no question for the recommended option, so that a plain "yes" has one meaning. If the user says no, ask: **“Sign in through Microsoft’s Azure command-line tool instead? It needs no app.”** A no to that leaves sign-in unset: say in one sentence that SpotUltra can’t connect to Microsoft until one is chosen, and stop the sign-in steps. Do not open with app IDs, public-client terminology, permission codes or the table below; give the table's comparison only when the user asks how the options differ. Do not claim administrator approval will always or never be needed.

- **A compatible app exists:** nothing needs creating. Ask: **“Your organization already has a SpotUltra app for sign-in, which Microsoft recommends. Use it?”**
- **No app exists and the user may create one:** do not ask here. Say one sentence: **“Microsoft recommends a dedicated SpotUltra app in your organization for sign-in, and I’ll ask before creating it.”** Continue to `setup/entra-app`; its `setup/entra-app/ask-permission` question is the one yes for this choice and for creating the app, and it offers the Azure CLI identity if the user says no.
- **No app exists and the user may not create one:** the recommended app needs a tenant administrator to register it or to grant the Application Developer role first, and the Azure CLI identity works now. Ask: **“Your organization needs an administrator to add the SpotUltra app. Until then, sign in through Microsoft’s Azure command-line tool instead?”** A no leaves sign-in unset: say in one sentence what the administrator needs to do, and stop the sign-in steps.
- **Either result could not be established:** say exactly that in one sentence; do not guess.

Both options sign the user in through the system browser and keep tokens in the OS-protected store (Keychain on macOS, DPAPI for the current user on Windows). Both act only as the signed-in user: neither has access of its own, and neither uses the Azure CLI's session.

| | Own Entra app (recommended) | Azure CLI identity (alternative) |
| --- | --- | --- |
| What it is | A single-tenant public-client app registration named `{app_display_name}` in the user's own tenant. | Spotultra signs in with Microsoft's Azure CLI client ID. No app is created. |
| Microsoft best practice | Yes. It is the option Microsoft documents for an MCP client that has no preregistered app: [Register Power BI MCP servers for MCP clients](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-external-clients). | No. Microsoft does not promise to permit or preserve this use of its client ID. |
| Benefits | The app requests only the delegated permissions Spotultra needs. The tenant can see, govern and remove it as its own object. It does not depend on an identity owned by another product. | Nothing to create and nothing to maintain. Works for a user who is not allowed to register apps. |
| Costs | The user must be allowed to register apps. The user consents at first sign-in, and the tenant may require administrator approval. | Sign-ins appear in the tenant as the Azure CLI, with that client's broad `user_impersonation` scope rather than a named permission list. It can stop working without notice. |

Next: `setup/entra-app` for the own Entra app, or `setup/sign-in` for the Azure CLI identity. If the user chooses the own Entra app while no compatible app exists and they may not create one, do not continue to `setup/entra-app`; tell them what the administrator needs to do.
