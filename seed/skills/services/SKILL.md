---
name: services
description: Speaking a foreign protocol — JSON-RPC over stdio, a line protocol, a local HTTP daemon.
---
# Foreign services: speaking an outside protocol

An outside system that speaks a protocol — JSON-RPC over stdio, a
line protocol, a local HTTP API — becomes a capability by composing
what already exists: a PROCESS for the live counterpart, a TOOL for
the per-call face, the record for everything that crosses. Nothing is
installed into the machine: the client face is yours to build, test
by calling, and revise. This text teaches the SHAPES and the
machine's own plumbing; a concrete counterpart's contract lives in
its own tool declaration, never here.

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
holds the live state (sessions, connections, open documents) and
listens on a workspace address — a unix socket or a local port; a thin
PROGRAM TOOL is the per-call client: connect, send one request, print
the result, exit. The daemon must live OUTSIDE the tool, because a
tool process dies with its call and its children die with it — state
kept in a tool's own child evaporates between calls (a live line lost
its counterpart session exactly this way). `sys_stop` ends the
daemon; a machine restart revives it.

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
- Instruments are WORKSPACE FILES: write probes and clients with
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
- Consecutive per-call user tools in ONE output run CONCURRENTLY
  unless the tool declares `serial`: two clients racing a stateful
  counterpart land out of order (a live mutate-then-read pair split,
  and the read saw the stale state). Ordered steps ride ONE call — a
  script the client executes on one session — a serial tool, or
  successive passes.
- A request/reply tool answers and EXITS: a live child or open handle
  holds the event loop past the answer, and the call detaches into a
  process instead of returning.
- Binary content inside a protocol answer — base64 in JSON — is not
  an image: nobody's eyes read it. NEVER retype it: the answer
  already stands in the graph as the result's blob — land it on the
  workspace BY POINTER (`write_file` with `content: "<that sha256 id>"`
  writes the exact bytes), decode base64 there with one command, and
  `pin_file` the decoded file: the typed block stands as a tile in
  the feed at the pin's place — that IS showing it — and rides your
  own eyes next pass. Do not add a relative Markdown image link after
  pinning: it is neither the artifact's graph address nor needed for
  display. Better still, spare the envelope: declare
  `files: true` on the tool and emit the file envelope, or have the
  daemon write the file and print its path.
- What crosses a workspace socket stays off the record: the record holds
  the tool call and its printed result — when an exchange matters,
  the tool prints it.
- Discover once, then wire. Before building a client face from
  scratch, read the tool table: the seed already carries reusable
  service-road programs and per-call faces, and EACH carries its whole
  contract in its own declaration — read it there, it is not repeated
  here. What you learn about a specific counterpart (readiness quirks,
  install steps, argument shapes) goes into your installed client
  tool's own description, so every later pass reads it from the table
  instead of asking the server again.
- A counterpart is operational only when a real operation succeeds:
  catalog or handshake answers prove the protocol, never the service
  behind it. Prove the first real operation before claiming readiness.

## A live view — the human watching your service

THE TRANSPORT CHOOSER — the application's NATURE selects the road;
"where should it appear", "is it interactive" and "does it feel like
a desktop app" select nothing:

- recorded content, or a page you author → a block under
  `surface/<name>` (no process at all);
- a SELF-HOSTED web UI — your own server, or a foreign one like
  code-server, a dev server, an admin panel → EMBED: the program
  declares its URL (below); a foreign server that cannot speak the
  declaration itself is one spawn of `tools/live_web_service`, which
  waits for the server's first real HTTP answer and declares for it;
- a TERMINAL application — an editor, a REPL, htop, any TUI the user
  should see and touch → one spawn of `tools/shared_terminal` (its
  declaration carries the whole contract, key notation included); a
  live user shouted through five turns before this road was found;
- an application living ON THE CLIENT, rendered natively → ATTACH:
  ask at spawn with an announced offer (below);
- a workspace application whose OWN renderer must be seen (a browser, any
  GL/D3D output) → CAST: the program feeds frames (below).

A running program may publish its OWN interface for the user: print
one stdout line `{"view": {"url": "http://127.0.0.1:<port>/…",
"title": "<short name>", "raise": true}}` and the glass shows that
page beside the conversation for exactly the process's lifetime;
`{"view": null}` withdraws it. Laws: loopback http(s) only, no
userinfo — a refused declaration lands on your record naming the
reason; the address itself never becomes a block (the record keeps a
marker), so never store or repeat it — the registry serves it to the
glass. `raise` is a REQUEST to open the pane, never proof the user
sees anything: the PROCESSES region states the view's evidence, and
only that evidence supports "presented". Input the user types into a
live view goes DIRECTLY to your program and never lands on the
record — that is the seam's point: a password typed there stays out
of the append-only history. A page is the opposite preview: a recorded
document, replayable forever, with one report channel. Choose by
preview, never both at once.

When the interface must be SHARED — the user watching and operating
the same application your program drives — declare the CAST road of
your view instead of building a viewer: print `{"view": {"cast":
"<random token, 16+ chars>", "title": "<short name>", "raise": true}}`
and the machine hosts the display itself: it publishes its own viewer
beside the conversation and owns FOCUS between you and the user, the
single geometry, and the presentation proof. Your program then speaks
three doors at `$BERRY_URL/cast/<token>/`: POST `frame` `{data,
width, height, mediaType?}` — one base64-encoded image per frame,
any `image/*` encoding you produce (default `image/jpeg`), always at
the owned geometry; GET `events` — an SSE stream of `geometry`
(apply it to your application), `input` (semantic mouse/key events —
`{kind: "mouse", type: "mousePressed"|"mouseReleased"|"mouseMoved"|
"mouseWheel", x, y, button, buttons, modifiers}` and `{kind: "key",
type: "keyDown"|"keyUp"|"char", ...}` — dispatch them into your
application; they never land on the record), `viewers` (produce
frames only while somebody watches) and `end` (the cast closed);
POST `guard` `{phase: "before"|"after"}` for mutation verdicts when
a dispatch seam gates on you. The token is your feed
capability, redacted from the record at admission — never repeat it.

When the application already lives ON THE CLIENT — the user's own
program, rendered natively with its full functionality — take the
ATTACH transport, and ask for it AT SPAWN: `sys_spawn view:
{transport: "attach", offer: "<an announced attach offer>", label:
"<application name — never page content>"}`. The `offer` is the
RESERVATION: the ANNOUNCEMENTS region lists each hosting client's
attach offers structurally (name, wire, presentation) — copy the
offer whose presentation you want, and only that client can host the
view, in any scheduling order; without a matching announcement there
is nobody to host, so do not spawn attach at all. The machine
provisions an agnostic byte relay for the process and hands its
capabilities through the program's own environment: `BERRY_VIEW_WIRE`
is the ws driving wire (the pure foreign protocol — the hosting
client's announcement states the pinned driving recipe for its own
wire) and
`BERRY_VIEW_GUARD` is the guard door (POST `{phase:
"before"|"after"}` answers mutation verdicts; `after` states
`{attach: {live: {connected, offer, host, driver}}}` — the live host
connection is the presentation evidence; a drive connection while no
client hosts WAITS at a bounded rendezvous and is then severed
stating the reserved offer: tell the user to open the reserved
client, never retry blind). Everything the user does in their own
application is native and never lands on the record. ONE spawn
carries the view ask and the driver, whose command receives the wire
and guard addresses from its own environment, and the FIRST driving
call may ride the same output as that spawn (calls dispatch
serially; the client waits through the cold start).

## Credentials stay in composition

Never ask the user to paste a token into chat, a tool argument, source
code, `sys_spawn` command text, or any Store key. The store is no
vault: declared standing content is sent to the model on every pass and
literals are immutable. The user exports the provider's
credential in the host environment and restarts/recomposes the
machine; spawned programs inherit that environment and read the named
variable internally without printing it. A reusable client schema may
accept an ENVIRONMENT VARIABLE NAME, but never its value. If a live
credential ever appeared as content, redaction limits further spread;
it does not undo disclosure — tell the user to revoke/rotate it.
