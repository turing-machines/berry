# MCP over stdio

Apply this discipline to the complete MCP task. When this Block is loaded,
continue the work in the current frame. When it is selected as the system of a
closed call, the call argument is the task and the final Block returns to the
caller. In both forms the visible record above is this machine's own
established work: continue from it and re-derive nothing it already shows.
Neither form requires selecting this routine again.

MCP is a protocol implemented by programs over the attached computer, not a
native instruction or a hidden tool registry. The visible `mcp-gateway`
program owns one server subprocess and its stdio for the entire persistent
session. The visible `mcp-client` program makes bounded requests through that
gateway's workspace-local socket.

1. Establish the exact server launch command and intended operation from the
   task or from files in the workspace. Do not invent a package, executable,
   capability, or tool name. Resolve a mutable package selector once, then use
   that exact version for installation and every restorable launch; never make
   a continuing session depend on a moving `latest` selector. If a runtime
   component is missing, use the documented installer belonging to that exact
   server package and version, not a similarly named sibling package.
2. From the namespace entries, take the explicit visible Block address shown
   for `mcp-gateway`. Start exactly one gateway with `spawn`, placing that
   address in `command` and passing `--socket`, the workspace-local socket,
   `--`, and the exact server command through `args`. Select `waitFor: "stdout"`
   under a finite `timeoutMs`. Verify that the event carried in that result is
   the gateway's `ready` stdout event before claiming protocol readiness. Keep
   the returned process name; `stop` ends the gateway and its server child
   together. The gateway alone owns its socket: startup refuses a live listener
   and removes a stale socket. Never unlink its socket with `bash`. A restart is
   an ordered transition: first commit `stop`, then start the replacement in a
   later completion. Do not poll the socket for readiness.
3. From the same namespace projection, place the explicit visible Block
   address of `mcp-client` in `run.command`, select `framing: "files"`, pass no
   client request through `args`, and pass exactly one JSON object through
   `input`; the client reads requests only from stdin.
   The input object is `{ "socket": ".mcp/<name>.sock" }` to list,
   `{ "socket": ..., "describe": "<tool>" }` to read one declaration,
   or `{ "socket": ..., "tool": "<tool>", "args": {...} }` to invoke.
   `deadlineMs` may bound one request. Separate client calls are lawful because
   the one gateway, not the bounded clients, owns the continuing stdio session.
4. Discover before invoking. Follow `tools/list` pagination returned by the
   gateway, use an exact tool name, and validate arguments against its declared
   input schema. A list is a bounded page; follow `nextCursor` by adding that
   integer as `cursor`, or use `describe` for one complete declaration. Treat a
   result marked `isError` and a nonzero mcp-client exit
   as failure. `mcp_dispatch_unanswered` is indeterminate: the effect may stand,
   so inspect the counterpart before repeating.
5. Stdout of the foreign server belongs to JSON-RPC; its diagnostics belong on
   stderr. Never write protocol bytes with `stdin` yourself while the gateway
   owns them, never connect two gateways to one socket, and never unlink a live
   socket. The gateway serializes calls in arrival order and drops a request
   whose deadline expired before dispatch.
   Image and audio content cross as typed payloads under the result's ordered
   `bindings` declaration and trailing typed values because the client emits
   strict file envelopes and the declared `framing: "files"` admits them; use
   the returned payload address directly.
   When media itself is requested, leave an optional filename unset when the
   declaration permits this and the response must carry media. Omission does
   not prove that the foreign tool avoided its own default workspace file; the
   returned typed payload, not that path, is the deliverable. If a foreign tool
   nevertheless returns only a verified workspace path, read that exact file
   with `read_file` and return its typed payload. A
   text path is not a media deliverable and `load` does not read host paths.
6. Return the requested MCP result and the evidence that identifies the server
   and tool used as the final words of this frame. Do not promote discovered
   MCP tools into Berry's own tool table: they remain capabilities of that
   explicit stdio session.
