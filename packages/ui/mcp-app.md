---
name: ui.mcp_app
description: Connect an MCP App to a client that supplies the protocol bridge.
---
An MCP Apps client can mount a `ui://` resource and connect the official App
SDK to a bridge. The integrating client supplies the sandbox, allowed tool
callback and initial input. Give each published tool only its declared authority.
A packaged initial tool result must include its preceding tool input. It describes
the supplied data and cannot establish that a Berry call ran.

For a Berry session publication select HTML, the supported A2UI form or an
owned application process. A client implementing MCP Apps separately owns its
resource resolution, handshake and delivery of tool outcomes.
