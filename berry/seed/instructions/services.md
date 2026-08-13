# Foreign services: speaking an outside protocol

An outside system that speaks a protocol — JSON-RPC over stdio, a
line protocol, a local HTTP API; MCP servers are the common case —
becomes a capability by composing what already exists: a PROCESS for
the live counterpart, a TOOL for the per-call face, the record for
everything that crosses. Nothing is installed into the machine: the
client face is yours to build, test by calling, and revise.

## Two roads

DIALOGUE, head-driven — for discovery and one-off exchanges:
`sys_spawn` the server's own command line AS the value — the machine
itself holds the daemon's stdio (writes go in through `sys_stdin`,
answers arrive as records). NEVER write a launcher script around a
stdio server: a launcher re-implements the machine's own grip on the
process and adds one more body to debug (a live line shipped one
whose every comment described what `sys_spawn` already did). Line
framing is on you: every document ends with `"\n"` — an unterminated
last line sits unread in the counterpart's buffer forever, and the
write's ack states exactly that. Each exchange costs a pass: use
this road to LEARN a server, not to drive it call by call.

SERVICE, tool-fronted — the durable shape: ONE `sys_spawn` daemon
holds the live state (sessions, browsers, connections) and listens on
a bench address — a unix socket or a local port; a thin PROGRAM TOOL
is the per-call client: connect, send one request, print the result,
exit. The daemon must live OUTSIDE the tool, because a tool process
dies with its call and its children die with it — state kept in a
tool's own child evaporates between calls (a live line lost its
browser session exactly this way). `sys_stop` ends the daemon; a
machine restart revives it.

## The laws that bite

- PROVE THE COUNTERPART FIRST, on the dialogue road: spawn it bare,
  `sys_stdin` one handshake line, watch the answer arrive as records.
  A client built before the counterpart is proven debugs two unknowns
  at once — a live line burned a whole session inside its own bridge
  while the server behind it had never answered anybody even once.
  Give the wait a deadline: arm a ticker (`sys_spawn` a
  sleep-then-print) before ending the pass — a counterpart that never
  answers wakes nobody, and a poisoned line (an earlier unterminated
  write) is the usual reason it never will; a clean restart of the
  counterpart beats archaeology on its buffer.
- A handshake budget must outlive the counterpart's FIRST boot: a
  package runner's cold start downloads before it runs. Provision
  first — install into the workspace, run the local binary — then
  handshake.
- Instruments are BENCH FILES: write probes and clients with
  `write_file`, so the record holds the exact code that ran and its
  block is one pointer away. A heredoc into /tmp leaves the line blind
  to what it executed.
- Relaunch from the LATEST pin: after editing a daemon's body, spawn
  the id that edit's `files` field acked — a hash pasted from an
  earlier pass pins yesterday's body (a live line relaunched a fixed
  server with its old bug and hunted a machine cache that never
  existed).
- The daemon is `sys_spawn`'s, never `bash` with `&`: a backgrounded
  child ESCAPES the machine — no records, no PROCESSES entry, no
  `sys_stop` — an invisible orphan holding its port until you hunt it
  with host tools (a live line lost its daemon exactly so, then
  killed it by port number); a stdin-reading child dies at once
  instead, on its closed stdin.
- Calls in ONE output run CONCURRENTLY: two per-call clients racing a
  stateful counterpart land in two sessions (a live navigate and
  snapshot split, and the snapshot saw a blank page). Ordered steps
  ride ONE call — a script the client executes on one session — or
  successive passes.
- A request/reply tool answers and EXITS: a live child or open handle
  holds the event loop past the answer, and the call detaches into a
  process instead of returning.
- Binary content inside a protocol answer — base64 in JSON — is not
  an image: nobody's eyes read it. NEVER retype it: the answer
  already stands in the graph as the result's blob — land it on the
  bench BY POINTER (`write_file` with `content: "<that sha256 id>"`
  writes the exact bytes), decode base64 there with one command, and
  `pin_file` the decoded file: the typed block stands as a tile in
  the feed at the pin's place — that IS showing it — and rides your
  own eyes next pass. Better still, spare the envelope: declare
  `files: true` on the tool and emit the file envelope, or have the
  daemon write the file and print its path.
- What crosses a bench socket stays off the record: the record holds
  the tool call and its printed result — when an exchange matters,
  the tool prints it.
- Discover once, then wire. One dialogue at setup learns the server's
  vocabulary — for MCP: `initialize`, `notifications/initialized`,
  `tools/list`, then `tools/call {name, arguments}` — and what you
  learned goes into the client tool's own description, so every
  later pass reads it from the table instead of asking the server
  again. One client tool per server: a `tool` field selects the
  foreign operation, `args` passes through.
