# Open implementation decisions

This is the sole live list of unresolved implementation choices. Accepted architecture is recorded in [0002](0002-single-process-gateway-and-upstreams.md), and concrete first-pass choices in [0003](0003-stdio-first-implementation.md). Verification gaps belong in [limitations](../limitations.md), not in another decision checklist.

| Area | Decision still required |
| --- | --- |
| Support and updates | The process for qualifying future Node.js/SDK/dependency releases and extending platform support beyond the current Node.js 26 development target. |
| Distribution | Artifact construction, public distribution channel and package-name ownership, resource inclusion, updates, and release metadata. |
| Gateway extension | Whether and how to add resources, prompts, tasks, additional interactions, subscriptions, or per-upstream-tool approval controls beyond the current tool broker. |
| Authored servers | Additional named capability scopes beyond `api-operations`; whether and how to reintroduce multi-operation workflows (DAGs); returning Microsoft error bodies to the caller; scope and timing of the deferred production hardening. Package naming and private hosting are recorded in 0004; corpus interpretation in 0005. |
| User-owned inputs | Data/schema migrations, cleanup of data homes created before 0005 (old `manifest.json` and `shipped/`), catalog extension outside the maintained policy, and how the corpus root is distributed and updated. Explicit setup of user and runtime namespaces is established in 0004/0005. |
| Hosted authentication | Azure app setup and secure per-caller authentication, authorization, account selection, and credentials for Microsoft upstream access. |
| Hosted lifecycle | Container-hosted inbound HTTP, caller isolation, Azure Storage adapter and provisioning, bounded caller pools, distributed run ownership and operational controls. Maintained/user/runtime data must use Azure Storage for hosted reads and writes; PostgreSQL is excluded. |
| Licensing | Owner-selected license and distribution terms before publication. |

No row authorizes expanding the current task, running tests or live Microsoft operations, deployment, publication, or commits. Do not silently substitute a proposal for an owner decision.
