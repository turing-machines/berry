---
name: ui.mcp_app
description: Package an MCP App using the official SDK and the existing native action bridge.
---
MCP Apps may use `format:"mcp-app"` with a packaged `ui://notes/index.html`
resource of MIME `text/html;profile=mcp-app`. Package the official App SDK and
other assets locally: external network/CDN resources are not granted. After
`App.connect()`, `callServerTool({name:"save",arguments:{...}})` invokes only the
matching declared native UI action. Its input schema must accept that object.
The host negotiates inline display and serverTools only; no ambient chat/context,
sampling, external resources or privileged permissions. Use Berry's retained
Recover action for an uncertain previous call instead of issuing another effect
on reload. Standalone opening does not invent an initiating tool result. To supply explicit
initial data separately from HTML, index a packaged `application/json` resource
with `{resourceUri:"ui://notes/index.html",toolInput:{arguments:{...}},
toolResult:{content:[{type:"text",text:"..."}],structuredContent:{...}}}`.
Both data fields are optional; provided data is delivered after initialization.
This is retained authored data, not proof of a machine Tool execution.
