Setup takes the user from an installed Spotultra MCP to a working sign-in. You do the work; the user answers the questions only they can answer, approves the steps that change their machine or their tenant, and signs in.

Read `setup/rules` once before doing any setup part. Then work through the parts below in order, skipping every part whose result is already in place. Each part is a section of this guidance, with its name as the heading. Status tracks three results as pending: `{program} status` lists them under `onboarding.pending`, and the `spotultra_status` tool under `to_do`.

| Pending | Meaning | Start at |
| --- | --- | --- |
| `data` | The `spotultra-data` folder is not ready. | `setup/data-folder` |
| `sign_in` | No tenant and sign-in option are configured. | `setup/azure-cli` |
| `account` | Sign-in is configured but no account is signed in. | `setup/sign-in` |

When nothing is pending, none of these parts is needed. Do not repeat them.

Registration in the user's MCP client (`setup/register-client`) is not tracked, because the product cannot see the client's configuration. If you already reach Spotultra through its MCP tools, registration is done.

Commands are written as `{program} …`. That is the installed program with its absolute path, so it runs from any folder.
