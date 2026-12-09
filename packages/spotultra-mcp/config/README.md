# Maintained configuration

Reserved for shipped application settings and configuration definitions, including endpoint selection, private hosting settings, operational limits, and defaults.

The application configuration boundary owns loading and validation. Client-facing transport settings remain independent of upstream HTTP connection settings. Shipped defaults are distinct from user-owned settings outside the installed artifact.

Each setting must have one documented owner and purpose. Components must consume its definition rather than embed or duplicate its value.

`runtime.json` owns runtime defaults, operational limits, identity-resource settings, and endpoint policy. JSON schemas validate maintained settings, profiles, catalog records, and the public broker input. Resource paths are declared once in the application manifest.

`instructions/` owns the layered guidance on the upstream servers served by `spotultra_instructions`; `setup/` owns the setup guidance printed by `spotultra-mcp onboarding`: without an option it prints the list of sections and the sections named by `first_sections` in `runtime.json` → `onboarding`; `--section <name>` prints one section. Each has an `index.json` listing its topics by `name` and `description`, validated by `instructions.schema.json`; a topic's page is `<name>.md` beside the index and the first page is `index.md`. The other JSON files in `instructions/` (`app-values.json`, `errors.json`, `pages.json`, `permission-values.json`) are the values of the `src/instructions/` source folder, compiled into the build. The shared launcher reads its platform quoting rules from `shared/launcher.json`. `tools` and `onboarding` in `runtime.json` own the two guidance tools' definitions, labels and status messages, including the instructions tool's `input_schema` and its limit on `topics` (`maxItems`); the allowed values of `topic` are added from `instructions/index.json` when the tool is registered. See [client agent guidance](../../../docs/setup.md).

The folders named for a source folder (`cli/`, `composition/`, `configuration/`, `data/`, `hosting/`, `instructions/`, `onboarding/`, `server/`, `transports/stdio/`) hold that folder's own values that are not deployment settings, compiled into the build and read through the folder's `config.ts`; `runtime.json` keeps what a deployment may set.

Keep credentials, tokens, user-specific settings, and runtime state outside tracked configuration. See [data and configuration ownership](../../../docs/architecture/data-and-configuration.md).
