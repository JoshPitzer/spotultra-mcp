Needed only when status lists `sign_in` as pending. The `authentication.mode` value in status is only the default until the user has chosen here.

**Ask** the user which sign-in option they want. Explain both first, and say plainly which one is Microsoft best practice. Both options sign the user in through the system browser and keep tokens in the OS-protected store (Keychain on macOS). Both act only as the signed-in user: neither has access of its own, and neither uses the Azure CLI's session.

| | Own Entra app (recommended) | Azure CLI identity (alternative) |
| --- | --- | --- |
| What it is | A single-tenant public-client app registration named `spotultra-mcp` in the user's own tenant. | Spotultra signs in with Microsoft's Azure CLI client ID. No app is created. |
| Microsoft best practice | Yes. It is the option Microsoft documents for an MCP client that has no preregistered app: [Register Power BI MCP servers for MCP clients](https://learn.microsoft.com/en-us/power-bi/developer/mcp/remote-mcp-server-external-clients). | No. Microsoft does not promise to permit or preserve this use of its client ID. |
| Benefits | The app requests only the delegated permissions Spotultra needs. The tenant can see, govern and remove it as its own object. It does not depend on an identity owned by another product. | Nothing to create and nothing to maintain. Works for a user who is not allowed to register apps. |
| Costs | The user must be allowed to register apps. The user consents at first sign-in, and the tenant may require administrator approval. | Sign-ins appear in the tenant as the Azure CLI, with that client's broad `user_impersonation` scope rather than a named permission list. It can stop working without notice. |

Next: `setup/entra-app` for the own Entra app, or `setup/sign-in` for the Azure CLI identity.
