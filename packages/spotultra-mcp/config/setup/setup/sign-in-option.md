Needed when status lists `sign_in` or `account` as pending and the user has not chosen a sign-in option yet. The `authentication.mode` value in status is only the default until the user has chosen here.

Explain these two options, using plain, every day english, and then ask the user which Microsoft sign in option they want:

1. Use an Azure CLI sign-in (default). SpotUltra uses an Azure CLI sign-in on this computer. It's the default because setup already uses it to find your organization, so there is no app to create. SpotUltra stops working if you sign out of the Azure CLI, and it uses the Azure CLI's broad permissions.
2. Use an Entra app. You create and sign in through a SpotUltra app in your organization. It has its own list of permissions, and your organization can manage or remove it. Someone must be allowed to create the app, and an administrator may need to approve it.

If the user chooses the default, continue to `setup/sign-in`. If they choose the own Entra app, use the results of `setup/entra-app/check-rights`, which ran after the tenant was confirmed, to follow the matching case below. Do not open with app IDs, public-client terminology, permission codes or the table below; give the table only when the user asks about the app. Do not claim administrator approval will always or never be needed.

- **A compatible app exists:** nothing needs creating. Say one sentence: **“Your organization already has a SpotUltra app, so I’ll use it.”** Continue to `setup/entra-app`.
- **No app exists and the user may create one:** do not ask here. Say one sentence: **“I’ll ask before adding the SpotUltra app to your organization.”** Continue to `setup/entra-app`; its `setup/entra-app/ask-permission` question is the one yes for this choice and for creating the app.
- **No app exists and the user may not create one:** the app needs a tenant administrator to register it or to grant the Application Developer role first. Say in one sentence what the administrator needs to do, then ask: **“Use your Azure CLI sign-in instead?”** If the user says no, stop the sign-in steps.
- **Either result could not be established:** say exactly that in one sentence; do not guess.

The own Entra app signs the user in through the system browser and keeps tokens in the OS-protected store (Keychain on macOS, DPAPI for the current user on Windows). It acts only as the signed-in user: it has no access of its own and does not use the Azure CLI's session.

| | Own Entra app |
| --- | --- |
| What it is | A single-tenant public-client app registration named `{app_display_name}` in the user's own tenant. |
| Microsoft best practice | Yes. It is the option Microsoft documents for an MCP client that has no preregistered app: [Register Power BI MCP servers for MCP clients](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-external-clients). |
| Benefits | The app requests only the delegated permissions Spotultra needs. The tenant can see, govern and remove it as its own object. It does not depend on an identity owned by another product. |
| Costs | The user must be allowed to register apps. The user consents at first sign-in, and the tenant may require administrator approval. |

Next: `setup/sign-in` for the default, or `setup/entra-app` for the own Entra app. If the user chooses the own Entra app while no compatible app exists and they may not create one, do not continue to `setup/entra-app`; tell them what the administrator needs to do.
