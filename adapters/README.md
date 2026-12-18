# Adapters

Adapters connect runtime contracts to external systems. The [host](../host/README.md) selects implementations and credentials. The [runtime](../runtime/README.md) admits calls and records their outcomes.

| Area | Implementation |
| --- | --- |
| Runners | [Markdown, JS/TS, Python & Runner Protocol](runners/) |
| Models | [Vendor protocols](models/), [local model server](models/model-server/README.md), [TEI embeddings](models/tei/README.md) |
| Execution | [Processes](computer/), [interactive terminals](terminal/), [sandboxes](sandbox/) |
| Data | [SQLite and PostgreSQL](storage/), [file operations](files/), [archives](archive/), [workspace](workspace/) |
| Tools and UI | [MCP](mcp/), [AG-UI](ag-ui/protocol.ts), [A2UI](a2ui/) |
| Media and search | [Audio devices](audio/), [realtime audio](realtime-audio/connection.ts), [PDF reading, rendering and editing](pdf/), [web tools](web/), [browser automation](browser/) |

The top-level [packages](../packages/README.md) directory contains distributable packages and assets.
