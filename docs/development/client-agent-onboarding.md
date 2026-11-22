# Client agent guidance: status, upstream instructions and setup

The client LLM agent meets the product through three tools and one command. The design goal is that an agent learns in one call whether Spotultra MCP is operational, is never pushed into setup when it is, and reads guidance in small layers instead of one long text.

## The three tools

| Tool | Purpose |
| --- | --- |
| `spotultra_status` | Says whether the MCP is operational right now and, if not, exactly what must be done. Called first in a session. |
| `spotultra_instructions` | Guidance on the upstream MCP servers behind the gateway, in layers: a short first page with no arguments, then one named `topic`, or several named in `topics` and returned in one call. It does not cover setup. |
| `spotultra_gateway` | The progressive broker for Microsoft and Spotultra tools. Unchanged. |

The server's `initialize` instructions are short and fixed. They tell the agent to call `spotultra_status` first, not to run or offer setup when it reports operational, and to load only the topics a request needs, several in one call. They no longer change with setup state, so a finished installation never opens with a setup notice.

## Status

`spotultra_status` returns a concise object:

| Field | Meaning |
| --- | --- |
| `operational` | `true` when nothing is pending and no restart is needed. |
| `message` | One sentence: operational and do not run setup, or what is missing. |
| `to_do` | Present only when not operational. One entry per item: `pending` (`data`, `sign_in`, `account` or `restart`), `need`, and `action`, a sentence that states what to do with the exact command. |
| `restart_required` | Setup or sign-in changed after this server process started. |
| `account`, `tenant_id`, `client_id`, `sign_in_option` | The selected account and the configured sign-in, when known. `sign_in_option` is omitted until the user has chosen one. |
| `data_state`, `downloads` | The `spotultra-data` state and the downloads folder. |
| `corpus_root` | The corpus root in use, or `null`. |
| `corpus` | The operations corpus: `state` (`ready`, `missing`, `plans_unavailable`, `invalid` or `git_unavailable`; `plans_unavailable` means the operations work one at a time and plans do not, because this build cannot read the corpus's value sources, and `invalid` means the corpus cannot be read at all; for both, `next_step` says what works, names `corpus check` and `corpus update`, and says what it means when the last check found nothing newer), `root`, `source`, for an installed corpus `repository`, `ref`, `commit_short`, `commit_date`, `local_changes` and `update` (`last_checked`, `available_commit`, `update_available`, `check_due`, all from the last `corpus check`, read locally), plus `value_sources` and `next_step`. `next_step` says when to run `corpus check` and, when the last check found an update, to tell the user and run `corpus update` once they agree. A missing corpus or an available update does not make the MCP non-operational; only the REST operations server needs the corpus. |
| `program` | The installed program with its absolute path, usable from any folder. |

The tool reloads configuration from disk on every call, so it reflects setup and sign-in done after the server started; it compares that with the state the server started with to decide `restart_required`. It reads local files only and does not check token validity.

`npx spotultra-mcp status` on the command line keeps the detailed report: `onboarding`, `install`, `server` (the entry to register in an MCP client), `sign_in`, `data` and `authentication`.

## Layered instructions on the upstream servers

An agent that can call `spotultra_instructions` is already using an installed and registered MCP, so the tool does not explain setup. It explains the servers behind the gateway: which one fits a request, what its tools do and need, and how to search, describe and call them.

The pages live in [config/instructions/](../../packages/spotultra-mcp/config/instructions/) in the application package. [index.json](../../packages/spotultra-mcp/config/instructions/index.json) lists every topic with its `name` and one-line `description`, the terms MCP uses for tools, and optionally the `related` topics worth loading with it; a topic's page is the file `<name>.md` beside the index, and the first page is `index.md`; it is validated against `instructions.schema.json` at load. A topic's parent is the part of its name before the last `/`, and every parent must exist. Change guidance there and nowhere else.

| Layer | Example | Holds |
| --- | --- | --- |
| First page | no topic | The three tools, how to use the guidance, and the steps for any request. Kept short. |
| Topic | `servers`, `calling`, `troubleshooting` | `servers` maps what the user wants to a `server_id` and a topic. |
| Subtopic | `servers/power-bi`, `servers/data-engines`, `servers/item-servers`, `calling/writes` | A group of related servers and how to choose among them, or one part of calling. |
| Leaf | `servers/power-bi/query`, `servers/data-engines/eventhouse`, `servers/item-servers/activator`, `servers/cli` | One server: observed tools, requirements, order of use, pitfalls. |
| Guide entry | `servers/rest-api/plans` | A short entry page to planning with the REST operations server. Its 12 leaf topics are not servers but parts of the planning guide. |
| Guide leaf | `servers/rest-api/plans/answers`, `principals`, `sets`, `sets/values`, `sets/dates-and-missing`, `sets/child-lists`, `sets/nested`, `copy-content`, `files`, `stages`, `run`, `run/outcomes` (each under `servers/rest-api/plans/`) | One part of the planning guide, loaded only when a plan or run response shows the field that calls for it. |

Each returned page ends with its next topics and its related topics, both taken from the index with their descriptions, and a pointer one level up. Descriptions state what a topic is for in the user's terms, and topic names say what a page is for rather than repeating a Microsoft product name. A first test with eight subagents on 2026-11-13 found the REST topic's description caused every wrong turn; it and six others were rewritten, and three topics renamed. `topics` takes up to `maxItems` names (set in the tool's `input_schema`), which the advertised schema does not repeat as an enum; they are the values `topic` lists. `topic` and `topics` can be given together: the pages come `topic` first, then `topics` in the order given, with repeated names kept once, as one text in which each page is exactly what a single-topic call returns, joined by a blank line and each starting with its `# <topic>` heading. Loading several leaves therefore costs one round trip; an agent's run time follows its number of model requests more than its context size. An unknown `topic` is refused by input validation, because the advertised schema lists the allowed values for `topic`; that holds also when it stands beside valid `topics`. An unknown name in `topics` refuses the whole call with `instruction_topic_unknown`: the message names the first unknown name, `details.topics` lists the top-level topics, and, when more than one topic was requested, `details.unknown` lists every unknown name. Agents are told never to invent topic names. Tool names on the pages are observations from November 2026 taken from the reference proofs, and the pages tell the agent that a live search or describe is the authority. Server identifiers and requirements must stay consistent with the shipped catalog in `data/microsoft-upstreams.json`.

Labels and messages for both tools are owned by `tools` and `onboarding` in [runtime.json](../../packages/spotultra-mcp/config/runtime.json).

## Setup guidance

Setup is not part of the instructions tool. The setup pages live in [config/setup/](../../packages/spotultra-mcp/config/setup/) with their own index, and are printed in order by the `onboarding` command. When the MCP is not operational, each `to_do` entry of `spotultra_status` states the action: the exact `setup` command for the data folder, `auth login` for a missing account, a restart, or, when sign-in was never set up, to run `onboarding` and follow it from a named section. `{program}` in pages and actions is replaced with the installed program's absolute launch command, because `npx spotultra-mcp` resolves only from the install folder.

## Before the server is registered

A fresh install has no MCP tools yet. `npx spotultra-mcp onboarding` prints the setup guidance, and `npx spotultra-mcp help` points to it. `npx spotultra-mcp onboarding <section>` prints one section only, for example `setup/entra-app/directory-lookup`, which is what the status message for an optional step names; an unknown section is refused with the list of sections.

## What setup covers

The `spotultra-data` folder, the Azure CLI, the Power BI tenant, the choice between the user's own Entra app and the Azure CLI identity, the app registration with its 14 delegated permissions, sign-in, and registration in the MCP client. Status tracks the data folder and sign-in; registration is not tracked, because the application cannot see a client's configuration. The optional `setup/cli` section, after registration and before `setup/finish`, asks whether to install the Spotultra CLI and, on a yes, installs it from its folder, writes the CLI's `~/.spotultra/settings.yaml` with the data folder's location and runs `spotultra catalog init`; the same steps add the CLI to an installation that already works. Status reports `cli` as optional and never lists it under `to_do` ([0026](../decisions/0026-cli-server.md)).

## Boundaries

- The application still does not run the Azure CLI, provision app registrations or grant consent. The agent does those steps, with the user's permission where the pages say to ask.
- The tenant ID is recorded in the profile (`authentication.tenant_id`) by the agent; there is no command for it yet.
- Verification gaps are listed in [limitations](../limitations.md).
