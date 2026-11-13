# Maintained data

Reserved for shipped upstream identities, supported capabilities, compatibility definitions, and reference records. Upstreams are limited to Spotultra-authored MCP servers and remote Microsoft MCP servers.

Each dataset must have one documented owner, purpose, and consuming interface. Avoid duplicating records in component implementations or configuration.

`microsoft-upstreams.json` contains 15 endpoint-context definitions derived from the reported Microsoft proofs. Tool schemas and counts are discovered live, not embedded in the catalog. See [catalog provenance](../../../docs/development/upstream-catalog-provenance.md) for evidence qualifications and the [open-decisions list](../../../docs/decisions/open-decisions.md) for remaining choices.

Definitions refer to connection settings owned by configuration. Microsoft connections use Streamable HTTP over HTTPS; shipped authored servers are hosted in the application process and reached through private loopback Streamable HTTP. User-added definitions live outside the installed artifact and remain within the approved server categories.

User records, credentials, execution results, and other runtime state belong outside tracked reference data. See [data and configuration ownership](../../../docs/architecture/data-and-configuration.md).
