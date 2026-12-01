# SpotUltra MCP documentation

| Guide | What it covers |
| --- | --- |
| [Setup](setup.md) | Installation from npm, Microsoft sign-in, and MCP client registration. |
| [Gateway usage](gateway-usage.md) | Discovering and calling tools through SpotUltra. |
| [API operations](api-operations.md) | REST operation discovery, planning, and execution. |
| [Architecture](architecture/README.md) | Packages, transports, and configuration. |
| [Build and test](testing.md) | Commands and verification for contributors. |

Release installation guide sources are in [install/](install/install.md); copy these portable owner files into the release package directory before regenerating manifest guide hashes and the installer bundle. Public Gist revisions are assigned only during publication.

Regenerate a local-only bundle with `python3 scripts/prepare-local-release.py --packages-dir <release-directory> --archive <built-MCP-tarball>` after committing and building. This does not publish artifacts or upgrade the installed MCP.

[Release preparation](releasing.md) describes public beta identities, source/corpus coordination, review-before-publication controls and registry setup.
