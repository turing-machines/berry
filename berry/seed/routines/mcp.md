# mcp

Follow these steps to drive an MCP server (Model Context Protocol) as a
running process. An MCP server is a stdio program speaking one JSON-RPC
message per line; the machine gives you the whole road with `spawn`,
`stdin` and `stop` — no MCP support exists or is needed in the machine
itself.

1. Start it. `spawn { program: "<the server's own command line>" }` —
   whatever launches the server on this host (an npx package, a binary,
   a script). The result returns `{ process, command }`; that id (or a name
   you bind to it) addresses every later tool call. If the result instead
   returns an exit, read its stderr — the whole story is in the result.
2. Shake hands, one line per message:
   - `stdin { process, input: "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"berry\",\"version\":\"1\"}}}" }`
   - after the reply: `stdin { process, input: "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}" }`
   - then `stdin { process, input: "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}" }` to learn its tools.
   You may batch several lines in ONE stdin input separated by `\n`.
3. Wait by idling. The server's replies arrive as inputs on the tape
   and wake you; after a stdin ack with nothing further to send, end
   your turn with NO words — never poll, never narrate waiting.
4. Call tools with `tools/call`:
   `{"jsonrpc":"2.0","id":N,"method":"tools/call","params":{"name":"<tool>","arguments":{...}}}` —
   one request per id, ids increasing. An `### Error` reply is the
   server diagnostic; read it and adjust the call, never retry blind.
5. Files the server writes (artifacts, downloads) commit in the shared
   workspace: `load disk/workspace/<file>` shows them to the operator —
   the same tool call refreshes the tree, so a fresh file that reads
   `name_unknown` once loads on the second call. Never hunt the
   filesystem for them.
6. End it. `stop { process }` when the work is done — the `{ exit }`
   input on the tape is the one truth of termination. A server left
   standing survives power cycles as a respawned incarnation; stop what
   you no longer need.
