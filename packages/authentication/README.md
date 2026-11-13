# Local authentication

Owns explicit MSAL public-client browser login, selected-account metadata, silent resource-specific token acquisition, logout, and OS-protected token persistence.

The runtime initializes lazily. macOS uses Keychain and Windows uses current-user DPAPI, with no plaintext fallback. User-owned application registration is the recommended mode; the Microsoft CLI client identity is a separate configured alternative, not reuse of an Azure CLI session.

All application identities, resources, storage names, browser launch settings, and time limits are injected from maintained application configuration. This package depends on the core credential contract and never imports application or upstream implementations.

MSAL account and cache operations use one cancellation-aware lane per local authentication instance. Waiters retain individual deadlines, while active uncancellable SDK work retains exclusive cache access until it settles. The configured silent-attempt limit permits a bounded retry for recoverable authentication/cache failures; it does not retry upstream tool calls or launch a browser.

See [local setup](../../docs/development/local-setup.md) and [limitations](../../docs/limitations.md) for unverified behavior and interactive login lifetime constraints.
