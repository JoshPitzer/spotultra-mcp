# Documentation

Architecture and implementation explanations belong here. Do not add comments to code.

| Directory | Contents |
| --- | --- |
| [architecture/](architecture/README.md) | TypeScript/Node.js workspace hierarchy, gateway transports, same-process hosting, and resource ownership. |
| [development/](development/README.md) | Contribution conventions and repository hygiene. |
| [decisions/](decisions/README.md) | Technical decisions and their rationale as they are agreed. |
| [limitations.md](limitations.md) | The sole live record of implementation limitations and unverified behavior. |

Keep documentation consistent with the actual implementation and identify unresolved choices explicitly.

The [architecture record](decisions/0002-single-process-gateway-and-upstreams.md) and [first-pass scope](decisions/0003-stdio-first-implementation.md) distinguish accepted architecture from implemented behavior. Maintain live unresolved choices only in [open-decisions.md](decisions/open-decisions.md).
