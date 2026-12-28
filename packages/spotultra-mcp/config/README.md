# Maintained configuration

Reserved for shipped application settings and configuration definitions, including endpoint selection, private hosting settings, operational limits, and defaults.

The application configuration boundary owns loading and validation. Client-facing transport settings remain independent of upstream HTTP connection settings. Shipped defaults are distinct from user-owned settings outside the installed artifact.

Each setting must have one documented owner and purpose. Components must consume its definition rather than embed or duplicate its value.

`runtime.json` owns runtime defaults, operational limits, identity-resource settings, and endpoint policy. JSON schemas validate maintained settings, profiles, catalog records, and the public broker input. Resource paths are declared once in the application manifest.

`instructions/servers/` owns the guidance on SpotUltra's own servers that `spotultra_search` returns; the guidance on the Microsoft servers comes from the corpus. `servers.json` lists the servers and their tools. Each server's folder has an `index.json` naming its tools and their parameters, a `server.md`, and one folder per tool with `tool.md` and a `<parameter>.md` for each parameter. `instructions_files` and `server_directory` in `runtime.json` own the locations and file names.

`setup/` owns the setup guidance printed by `spotultra-mcp onboarding`: without an option it prints the list of sections and the sections named by `first_sections` in `runtime.json` → `onboarding`; `--section <name>` prints one section. Its `index.json` lists the topics by `name` and `description`, validated by `setup.schema.json`; a topic's page is `<name>.md` beside the index and the first page is `index.md`. See [client agent guidance](../../../docs/setup.md).

`tool` and `tools` in `runtime.json` own the definitions of `spotultra_call`, `spotultra_search` and `spotultra_status`, and `onboarding` owns the setup status messages. The shared launcher reads its platform quoting rules from `shared/launcher.json`.

The folders named for a source folder (`cli/`, `composition/`, `configuration/`, `data/`, `hosting/`, `onboarding/`, `server/`, `transports/stdio/`) hold that folder's own values that are not deployment settings, compiled into the build and read through the folder's `config.ts`; `runtime.json` keeps what a deployment may set.

Keep credentials, tokens, user-specific settings, and runtime state outside tracked configuration. See [data and configuration ownership](../../../docs/architecture/data-and-configuration.md).
