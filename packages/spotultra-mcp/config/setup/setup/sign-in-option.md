Needed only when status lists `sign_in` as pending. The `authentication.mode` value in status is only the default until the user has chosen here.

Start with the purpose: **“SpotUltra needs a connection to Microsoft so your working assistant can use the Fabric and Power BI resources you authorize. The recommended option creates a dedicated connection in your organization, which your organization can see, control and remove. I’ll prepare it for you; you complete Microsoft sign-in, and an administrator may need to approve it.”** Explain an app registration as Microsoft's record of that connection. Avoid presenting app IDs, public-client terminology or permission codes as the opening decision. Then explain both supported choices and their actual approval requirements before asking which to use. Do not claim administrator approval will always or never be needed.

Base the question on the results of `setup/entra-app/check-rights`, which ran after the tenant was confirmed, and say in it whether a compatible `{app_display_name}` app already exists and whether the user may create one:

- **A compatible app exists:** the own Entra app needs nothing created; say the recommended option uses that app.
- **No app exists and the user may create one:** the own Entra app is created during setup, as the table describes.
- **No app exists and the user may not create one:** say so and why. The own Entra app then needs a tenant administrator to register it or to grant the Application Developer role first; the Azure CLI identity works now.
- **Either result could not be established:** say exactly that; do not guess.

**Ask** the user which sign-in option they want. Explain both first, and say plainly which one is Microsoft best practice. Both options sign the user in through the system browser and keep tokens in the OS-protected store (Keychain on macOS, DPAPI for the current user on Windows). Both act only as the signed-in user: neither has access of its own, and neither uses the Azure CLI's session.

| | Own Entra app (recommended) | Azure CLI identity (alternative) |
| --- | --- | --- |
| What it is | A single-tenant public-client app registration named `{app_display_name}` in the user's own tenant. | Spotultra signs in with Microsoft's Azure CLI client ID. No app is created. |
| Microsoft best practice | Yes. It is the option Microsoft documents for an MCP client that has no preregistered app: [Register Power BI MCP servers for MCP clients](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-external-clients). | No. Microsoft does not promise to permit or preserve this use of its client ID. |
| Benefits | The app requests only the delegated permissions Spotultra needs. The tenant can see, govern and remove it as its own object. It does not depend on an identity owned by another product. | Nothing to create and nothing to maintain. Works for a user who is not allowed to register apps. |
| Costs | The user must be allowed to register apps. The user consents at first sign-in, and the tenant may require administrator approval. | Sign-ins appear in the tenant as the Azure CLI, with that client's broad `user_impersonation` scope rather than a named permission list. It can stop working without notice. |

Next: `setup/entra-app` for the own Entra app, or `setup/sign-in` for the Azure CLI identity. If the user chooses the own Entra app while no compatible app exists and they may not create one, do not continue to `setup/entra-app`; tell them what the administrator needs to do.
