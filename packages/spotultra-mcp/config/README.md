# Maintained configuration

Reserved for shipped application settings and configuration definitions, including endpoint selection, private hosting settings, operational limits, and defaults.

The application configuration boundary owns loading and validation. Client-facing transport settings remain independent of upstream HTTP connection settings. Shipped defaults are distinct from user-owned settings outside the installed artifact.

Each setting must have one documented owner and purpose. Components must consume its definition rather than embed or duplicate its value.

`runtime.json` owns runtime defaults, operational limits, identity-resource settings, and endpoint policy. JSON schemas validate maintained settings, profiles, catalog records, and the public broker input. Resource paths are declared once in the application manifest. Live unresolved choices belong in the [open-decisions list](../../../docs/decisions/open-decisions.md).

Keep credentials, tokens, user-specific settings, and runtime state outside tracked configuration. See [data and configuration ownership](../../../docs/architecture/data-and-configuration.md).
