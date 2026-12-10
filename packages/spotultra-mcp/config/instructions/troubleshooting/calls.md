| What you see | Meaning | What to do |
| --- | --- | --- |
| `auth_configuration_required`, `auth_login_required` | Sign-in is missing or needs the user again. | Call `spotultra_status` and do what `to_do` says. |
| `call_sent: false` with `reason` `schema_required` or `schema_changed` | The tool is not read-only, and the call had no `schema_sha256` or the tool's definition changed since you described it. | Nothing was sent. The reply is the current description: check the arguments against it and call once with its `schema_sha256`. |
| `context_required`, `context_invalid` | The server needs `workspaceId` and `itemId`, or was given something else. | `calling/item-context`. |
| Arguments refused before sending | They do not match the described schema. | Fix them from the schema; nothing was sent. |
| A result-too-large refusal | The result exceeds the gateway's limit. | Narrow the request: fewer rows, a filter, fewer fields. |
| `operation_retired` | Microsoft withdrew that REST operation. Nothing was sent. | Tell the user, and use the operation the message names instead (`details.retired.replaced_by`, with `when` saying which applies); if nothing replaces it, say so. |
| `corpus_root_unconfigured`, `corpus_root_missing` | `spotultra/api-operations` has no usable operations corpus: none is installed, or an explicit `--corpus-root` does not exist. | `servers/rest-api`. |
| The server's own error inside an error result | Microsoft refused or failed the request: permissions, a tenant setting, capacity or Copilot eligibility, or a missing item. | Read the message. Check the server's page under `servers` for its known requirements. Tell the user; do not switch servers to get around it. |
| A timeout or an unclear outcome on a write | The change may or may not have happened. | Read the current state before doing anything else. Never repeat the call blindly. |
| A stateful session seems lost on `microsoft/powerbi-authoring` | The gateway's connection to it ended. | Connect again; see `servers/power-bi/authoring`. |

Every server except `microsoft/learn` needs sign-in. If every server refuses, the cause is sign-in or the client needing a restart, which `spotultra_status` reports.
