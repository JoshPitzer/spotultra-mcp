# SpotUltra MCP

SpotUltra MCP connects an AI assistant to Microsoft Fabric and Power BI through a local MCP client.

The public setup guide will be available on [spotultra.com](https://www.spotultra.com/) at release.

## Implementation

The application owns composition, configuration loading, the shared gateway server factory, CLI authentication commands, and the stdio entry point. Hosted Streamable HTTP remains deferred.

`src/hosting/` implements authenticated private loopback Streamable HTTP hosting for authored server factories imported during composition. The gateway and shipped authored servers share one application process per instance. Authored capability code remains in the separate [server workspaces](../servers/README.md).

Shipped application inputs live in [config/](config/README.md) and [data/](data/README.md). User-owned inputs remain outside the installed artifact.

The bundled executable is `dist/cli.mjs`; from the repository root it runs as `npx spotultra-mcp` after the build. It registers one progressive broker and two read-only guidance tools, and does not connect to upstreams until a request selects one. The package includes its maintained runtime configuration, schemas, and 15-record Microsoft catalog.

The initial `api-operations` package is composed through its public factory with the corpus root: `--corpus-root`, `SPOTULTRA_CORPUS_ROOT` or profile `corpus_root`, or else the corpus that setup installs into `spotultra-data/_operations` from the corpus git repository. Explicit `setup --data-home <path>` (or `SPOTULTRA_DATA_HOME`) creates the missing parts of the user-chosen `spotultra-data` directory (`user/servers/<id>` and `downloads/`), leaves existing folders and files unchanged, and records its real path in the state home; there is no default location. An unreadable record leaves the data directory unconfigured with one stderr warning. Composition passes `api-operations` its user root and downloads root only when `spotultra-data` is configured and present. Authored server configuration is compiled into the bundle. See the [setup guide](../../docs/setup.md).

See [workspace boundaries](../../docs/architecture/node-workspace.md), [MCP transport boundaries](../../docs/architecture/mcp-transports.md), and [data and configuration](../../docs/architecture/data-and-configuration.md).
