# Maintained data

Reserved for shipped upstream identities, supported capabilities, compatibility definitions, and reference records. Upstreams are limited to Spotultra-authored MCP servers and remote Microsoft MCP servers.

Each dataset must have one documented owner, purpose, and consuming interface. Avoid duplicating records in component implementations or configuration.

`microsoft-upstreams.json` contains 15 endpoint-context definitions derived from the reported Microsoft proofs. Tool schemas and counts are discovered live, not embedded in the catalog. See [catalog provenance](../../../docs/development/upstream-catalog-provenance.md) for evidence qualifications and the [open-decisions list](../../../docs/decisions/open-decisions.md) for remaining choices.

Definitions refer to connection settings owned by configuration. Microsoft connections use Streamable HTTP over HTTPS; shipped authored servers are hosted in the application process and reached through private loopback Streamable HTTP. User-added definitions live outside the installed artifact and remain within the approved server categories.

`published-permissions.json` lists every delegated permission each API in `config/setup/permissions.json` publishes (`oauth2PermissionScopes`: value, consent type, enabled), read on the date it names from the API's service principal in the development tenant with `az ad sp show --id <app_id> --query "oauth2PermissionScopes[].{value:value,type:type,enabled:isEnabled}"`. `test/permissions.test.mjs` fails when `permissions.json` names a permission that is not published, disabled, or listed under the wrong consent class, so setup and sign-in never ask for one that does not exist. Read it again when Microsoft adds permissions, before listing a new one. An entry read on another date than the file's names its own (`read_on`): Azure SQL Database was read on 2026-11-19. The Microsoft Graph entry is the exception: it holds only the three permissions the optional directory lookup names, with the consent type Microsoft's Graph permissions reference gives each (read 2026-11-15), not a reading of the tenant.

User records, credentials, execution results, and other runtime state belong outside tracked reference data. See [data and configuration ownership](../../../docs/architecture/data-and-configuration.md).
