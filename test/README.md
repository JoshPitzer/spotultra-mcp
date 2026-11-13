# Repository-level verification boundary

Reserved for future integration and installation verification across package boundaries. Individual package checks belong in each package's `test/` directory.

Future coverage must account for equivalent gateway capabilities over both inbound transports, same-process private authored-server HTTP hosting, remote Microsoft HTTPS connections, clean stdio output, caller isolation, cancellation and cleanup, and execution from an installed artifact outside the repository.

Upstream stdio, third-party local runtime installation, and production in-memory links are outside the accepted model.

Executable local regressions currently live in each owning package's `test/` directory. `npm test` builds and runs them together using Node's built-in runner. This root directory remains reserved for future repository-level fixtures and checks. See [testing](../docs/development/testing.md) for current coverage and the live-service boundary.
