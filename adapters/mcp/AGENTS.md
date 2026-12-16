# MCP adapter

Keep this adapter provider-agnostic. The host selects accounts, credentials and transports. The [client](client.ts) owns protocol negotiation and requests. Each provider’s own adapter owns its endpoints and scopes. See the [runtime boundary](../../runtime/README.md#runtime-host-adapters-and-packages).
