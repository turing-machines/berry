# MCP implementation boundary

Keep this directory provider-agnostic. Do not add vendor components, endpoints,
presets, OAuth scopes or vendor-name branches here. Put each concrete integration
in its own component directory and reuse the existing protocol owners.

Follow the [implementation boundary](README.md#implementation-boundary). Do not
reintroduce removed vendor modules as forwarding exports or compatibility aliases.
