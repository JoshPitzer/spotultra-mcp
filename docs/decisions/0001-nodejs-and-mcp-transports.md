# Node.js and dual MCP transport requirements

Status: user-established requirements.

Date: 2026-11-12.

## Requirements

Use Node.js. The user-facing MCP gateway must accommodate both stdio and Streamable HTTP use cases. Start development on macOS and work toward Windows support later.

One Spotultra installation and one MCP client registration must provide access to the downstream MCP servers configured within Spotultra.

## Foundation consequences

The scaffold separates transport-independent gateway responsibilities, client-facing transport adapters, and downstream MCP client adapters. Both client-facing transports share a server construction boundary. Downstream transport choice is independent of inbound transport choice.

Use Node.js workspace manifests to express package ownership and dependency direction. Keep changeable settings and maintained definitions in configuration and data, and keep architecture explanations in documentation.

## Remaining decisions

Source language, supported runtime version, SDK release, HTTP framework, HTTP state policy, authentication, distribution, and implementation tooling remain unresolved. This record does not assert working transport support or authorize implementation.
