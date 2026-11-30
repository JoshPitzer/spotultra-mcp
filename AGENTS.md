# Repository map

- The [MCP application](packages/spotultra-mcp/src/) contains the CLI, transports, and application wiring.
- The [gateway core](packages/gateway-core/), [authentication](packages/authentication/), [upstream clients](packages/upstream-mcp/), and [shared server code](packages/server-core/) live in their own packages.
- The [authored servers](packages/servers/) contain REST API operations and the SpotUltra CLI server.
- [Runtime configuration](packages/spotultra-mcp/config/) contains settings, schemas, and instructions. [Shipped data](packages/spotultra-mcp/data/) contains the upstream catalog and published permissions.
- Tests live in each package’s `test/` directory. The [testing guide](docs/testing.md) describes coverage and fixtures.
- [Build and check scripts](scripts/) use settings in [tooling](tooling/).
- The [documentation index](docs/README.md) links to setup, tool references, architecture, and testing. See the [setup guide](docs/setup.md).
