# Secret scanning

Use Gitleaks 8.30.1 or a reviewed compatible version. Run the scanner from the repository root with its default rule set extended by `.gitleaks.toml`:

```sh
gitleaks git --log-opts="--all" --redact=100 .
```

The configuration retains the default detectors. Each exception requires both an exact fixture file path and an exact extracted synthetic value, and applies only to the named detector. Values use hexadecimal regex escapes so the configuration does not introduce another token-shaped fixture. There are no directory-wide test exclusions, ignored commits, disabled detectors, or wildcard credential exceptions.

## Reviewed fixtures

| File | Synthetic purpose | Detectors |
| --- | --- | --- |
| `packages/gateway-core/test/diagnostics.test.mjs` | Repeated keyboard-pattern credential, base64 of a sample string, dummy authorization code, and JWT with a literal sample signature; exercise redaction. | `generic-api-key`, `jwt` |
| `packages/servers/cli/test/profiling.test.mjs` | The same repeated keyboard-pattern credential; exercises credential handling. | `generic-api-key` |
| `packages/servers/api-operations/test/credentials.test.mjs` | JWT with a literal sample signature and a JWT header prefix used to construct a deliberately invalid long token; exercise refusal of literal credentials. | `jwt`, `generic-api-key` |
| `packages/spotultra-mcp/test/arguments-invalid.test.mjs` | Explicitly synthetic JWT and Stripe-shaped secret name; exercise refusal of secret-shaped input. | `jwt`, `generic-api-key`, `stripe-access-token` |
| `packages/spotultra-mcp/test/streaming-upload.test.mjs` | Fake SQL token with fake payload and signature; exercises secret handling during streaming. | `generic-api-key` |

These dispositions cover every finding in the repository's reachable history and the corresponding unchanged fixture values in a directory scan. They do not establish that arbitrary fixture content or unreviewed secrets are safe.

Review a new scanner finding before extending the exceptions. Prefer a clearly synthetic fixture, keep its exact value and file constraint together, and document why it cannot authenticate. A different credential in one of these files must remain detectable. Do not copy a real credential into an exception. Follow [SECURITY.md](../SECURITY.md) for private reporting.

GitHub secret scanning and push protection are enabled for this repository. They are separate from Gitleaks and do not read `.gitleaks.toml`, so a reviewed fixture above can still raise a GitHub alert. Confirm the flagged value is that synthetic fixture, then close the alert as used in tests. Treat any other alert as a possible real credential: revoke or rotate it through its issuer before removing it from the repository.
