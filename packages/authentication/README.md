# Local authentication

Owns the two sign-in modes, selected-account metadata, silent resource-specific token acquisition, and logout.

The Azure CLI sign-in (`azure-cli`) is the default mode. It gets tokens from the user's `az login` session and keeps them in memory only. `auth login` locks the tenant and account, and a token of any other account is refused.

The user-owned application registration (`own-app`) uses MSAL public-client browser login and does not use the Azure CLI session. Its runtime initializes lazily and persists tokens in OS-protected storage: macOS uses Keychain and Windows uses current-user DPAPI, with no plaintext fallback.

All application identities, resources, storage names, browser launch settings, and time limits are injected from maintained application configuration. This package depends on the core credential contract and never imports application or upstream implementations.

MSAL account and cache operations use one cancellation-aware lane per local authentication instance. Waiters retain individual deadlines, while active uncancellable SDK work retains exclusive cache access until it settles. The configured silent-attempt limit permits a bounded retry for recoverable authentication/cache failures; it does not retry upstream tool calls or launch a browser.

See the [setup guide](../../docs/setup.md) for sign-in.
