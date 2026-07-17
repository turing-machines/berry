# ratchet machine — the transport (residents as a class)

A **resident** is the computer's one standing shape: a process (local)
or an endpoint (remote) attached to the machine outside any burst,
whose words become the wearing agents' MAIL — and, when it speaks a
protocol, whose tools become their hands. The pipe speaks one of two
**dialects**, declared at the door:

- an **MCP server** — the machine speaks the Model Context Protocol to
  it over a transport: **stdio** for a recorded `#!` body the machine
  runs itself, **Streamable HTTP** for a remote server it did not
  spawn. Its tools ride the wearers' wires; its notifications land as
  their mail.
- a **service** — any program, standing from one shell line, with NO
  protocol asked of it: its native surfaces are the contract — stdout
  is its VOICE (every line lands as the wearers' mail and wakes them),
  stderr its log, exit its death. The adoption law (CANON §14) applied
  to processes: the world's software lands as it is, the machine reads
  what a process already emits instead of demanding a dialect it will
  never speak.

The door is `connect` (the wire's word for the act — a client connects
a server; the canon word for the standing thing is *resident*, and
*service* names the voice kind): `connect(name)` stands a recorded `#!`
MCP server over stdio, `connect(name, url)` attaches a remote one,
`connect(name, command)` stands a service, `connect(name, stdin: text)`
types a line into a standing service, `connect(name, stop: true)`
ends one. This is a computer-plane mechanism (COMPUTER.md), not a
growth of T — `connect` is one of the fifteen operations, and
everything a resident exposes rides as data.

The taxonomy, whole:

```
resident — the GENUS: a standing process (or endpoint) attached to
│          the machine outside any burst. One door (connect), one
│          standing table, one delivery seam, one close wire, one
│          flood wall; the ears follow the kit ("name/*"); parks
│          through power-off, restore re-stands it; pins the jail.
├─ MCP server — the PROTOCOL kind: JSON-RPC over the pipe.
│      media: stdio (a recorded #! body) | remote (Streamable HTTP).
│      gives HANDS (tools as "name/tool" bridges on the wearers'
│      wires) and structured ears (notifications, resources/updated).
│      stands in its OWN workspace (a cursor file is its plumbing).
└─ service — the RAW kind: no protocol, the native surfaces are the
       contract. medium: stdio (a shell line — command). gives EARS
       (stdout is the voice, one line = one letter) and a KEYBOARD
       (stdin — connect(name, stdin) types a line into it).
       stands ON THE GROUND (docs/COMPUTER.md §2): the same home
       every call runs on — what the author wrote, it serves.
```

The entity, whole: a resident is **a name, a ground, a life, a voice,
and a door** — the name (record-shaped, one resident per name), the
ground it stands on (the place its files and its author's files meet),
the life the machine holds (standing until stopped, parked through
power-off), the voice the wearers hear (mail), and the door the world
comes through (the lease, and the machine's own observed verdict).
Every mechanism below serves exactly one of the five.

The empty cell (a remote service — a voice over HTTP) is honestly
empty: not built, the taxonomy holds its place. And the four
spellings around the genus are LAW, not drift (the naming law,
machine/doors.ts): the WIRE speaks `connect`; the CANON speaks
resident / service / MCP server; the JOURNAL speaks DAEMON — §10, an
archived kind never renames, so DAEMON is the archive's spelling of
resident, forever; the KNOBS speak `DAEMONS` and `DAEMON_MAIL`, the
operator's spelling. Four vocabularies, one law each — a word never
drifts between planes, and no plane's word is used on another.

## 1. The two dialects — why MCP, and why a voice

A resident exists because a bounded call and a coarse clock cannot
express *listening*: an agent that polls by looping `exec` burns a burst
per poll, and a parked agent is deaf. So the computer holds one shape of
running that is detached from any burst — and that shape needs a message
layer, because a bare byte pipe forces every resident to re-invent the
same three things in its payload:

- **framing** — ad-hoc prefixes and separators, parsed back by hand,
  differently each time;
- **correlation** — matching an answer to the line that asked for it,
  hand-carried as a key inside the payload;
- **the read loop** — a bridge that both listens to the world and reads
  its stdin must multiplex the two itself, and a single-threaded loop
  starves one side.

That is the signature of a missing floor. The industry has already
factored this exact problem — how a host talks to a local process or a
network service — into MCP's two transports, so the machine adopts that
contract as its own: framing, correlation and lifecycle live in the
machine, once, correctly, and the entire MCP server ecosystem stands as
"the world's tools," reachable through the same socket. A chat bridge is
simply a server that mostly emits `notifications/message` — wake-on-event
spoken as a typed notification instead of a bare line.

The protocol covers half the world — the half that ships MCP servers.
The other half is SERVICES: web servers, dashboards, watchers, queue
drains — programs that will never speak MCP, yet must outlive calls
and be HEARD: a click, a served request, a queue event must wake an
agent, and an agent that polls burns a burst per poll while a parked
one is deaf. Dressing such a program in an MCP costume — a recorded
relay that supervises a child and re-speaks its output as
notifications — is the same payload re-invention this section began
with, one storey up: supervision, framing, lifecycle, hand-rolled per
skill, and every class of standing failure is that costume's friction
(an orphaned child, a voiceless nohup, a service the reboot forgets).
So the machine reads the process's NATIVE surfaces instead (§5):
stdout as the voice, stderr as the log, exit as the death — §14's
adoption-not-transformation, applied to processes. The pipe is the
universal carrier POSIX already gives every program: anything that
can write a line can wake an agent, and any event source becomes a
line by composition (`tail -F` a file, a one-line socket reader) —
the model authors the composition, the machine holds one mechanism.

## 2. The transport — one port, two media

A resident hangs off a **duplex pipe**. The pipe is medium-blind — a
wire format that never authors (the store.ts precedent). The port is
two halves (core/computer/computer.ts):

```
interface Transport {                    // what the adapter returns
  send(message): void                    // one framed JSON-RPC message out (the protocol dialect)
  write?(text): void                     // one RAW line onto stdin (the voice dialect's inbound half; newline supplied)
  close(cause?): void                    // end the pipe with a cause the exit wire phrases
}
interface TransportWires {               // supplied to open(), before any message
  message?(msg): void                    // protocol pipe: one inbound message, de-framed and JSON-parsed
  line?(text): void                      // voice pipe: one complete stdout line, verbatim
  pulse?(): void                         // a SIGN OF LIFE, no payload: stderr activity and the adapter's early after-spawn beats — the bind inspection's eyes when stdout is silent
  close(info): void                      // ended, EXACTLY once — { exit, killed, tail }
}
```

Exactly one of `message`/`line` is supplied, and the adapter reads the
pipe's DIALECT off the wires' shape: a protocol pipe JSON-parses each
line and drops what fails to parse (a server leaking logs to stdout);
a voice pipe delivers every complete line verbatim — a service's
stdout IS its payload, nothing may drop it.

The wires are **open arguments**, supplied before the pipe exists, so an
early message racing an attach is unrepresentable — no pending buffer,
no callback-ordering to get wrong. `wires.close` fires exactly once for
every end and is the machine's single author of a resident's death:
`killed` carries the cause a `close(cause)` recorded (`'stopped'` |
`'flood'` | `'power-off'` — the machine's hands), null `killed` is the
process's own exit, null `exit` an executor fault; `tail` is the
stderr's last words, the death letter's evidence.

### stdio — the local process

The machine spawns the recorded `#!` body through the computer port
(`Computer.transport?(body, {name, args, volume, wires})` — an optional
sibling of `exec`; an adapter that cannot hold residents simply lacks
the method and the door refuses honestly). Because the transport IS the
computer port, a stdio resident inherits the machine's execution
isolation — the host adapter stands it as a host subprocess, the docker
adapter stands it in the jail — and mounts the same volume a call gets:
the registry's code tools in `bin/` on the PATH, the keyring's secrets
in the env by name.

- **Framing: newline-delimited JSON** (MCP's stdio framing). One message
  per line, UTF-8; write is `JSON.stringify(msg) + "\n"`, read is a
  streaming line decoder correct across multibyte characters split by a
  chunk boundary. A line that fails to parse is not a message (a server
  leaking logs to stdout) and is dropped, never fatal; **all logging
  goes to stderr**, which feeds the death letter's tail ring. An
  unterminated frame past the 10 MB message cap marks a faulting server
  and the buffer is cleared. The contract prices a resident's line like
  a call's output — in the context's unit (`RESIDENT_LINE`,
  core/computer): mail is context weight.
- **Shutdown, the MCP sequence:** close the child's stdin, SIGTERM the
  process group, SIGKILL backstop after ~2 s — an MCP server gets to
  flush before the kill. There is no time fuse: a resident outlives any.
- **The workspace persists across starts of the same name** (a cursor
  file survives a restart) — the deliberate session-shaped exception;
  the body itself is rewritten fresh each start, so the recorded tool's
  CURRENT version always runs.

### streamable-http — the remote endpoint

`connect(name, url)` attaches an MCP server the machine did not spawn (a
hosted server, another machine). The network transport is the official
SDK's Streamable HTTP client — POST + SSE, `Mcp-Session-Id`, OAuth,
`Last-Event-ID` resumption — inside the adapter; the machine hands only
the url. A remote resident needs only the network: `COMPUTER=off` severs
stdio residents (and `exec`) but never remote ones.

## 3. Where the protocol lives

The machine never imports a vendor (CANON §9, the port doctrine):

- **core/mcp** — the vendor-free PORT the machine speaks: `ConnectMcp`
  (the injected opener), `McpClient` (tools, capabilities, `callTool`,
  the resource and prompt channels, `close(cause)`), `McpSpec` (stdio
  `open` | remote `url`), `McpHandlers` (`onnotify`/`onclose` — the host
  semantics), plus the protocol vocabulary: `wakeName` (the attention
  filter), `notifyText` (a notification rendered to a mail line),
  `toolContent` (a result flattened to text + lifted media),
  `HOUSEKEEPING`, `MCP_TIMEOUT`. No JSON-RPC lives here.
- **adapters/mcp-sdk** — the concrete client: the official
  `@modelcontextprotocol/sdk` `Client` behind the port. It owns the
  whole protocol — handshake, version negotiation, correlation,
  pagination, cancellation, `ping` — and declines the server→client
  requests the machine lends no capability for (sampling, roots,
  elicitation: no handler registered, so the SDK answers
  MethodNotFound). A thin `Transport` shim bridges the machine's stdio
  opener to the SDK, so the wires are open before any message flows and
  `wires.close` stays the one author of death. The connector is injected
  as the machine's `mcp` dep and mounted unconditionally by every
  entrypoint — never gated on the computer; only a machine with no `mcp`
  dep at all refuses residents of every shape.
- **machine/residents.ts** — the machine-side organ between them: the
  standing table (journaled as DAEMON records), the bridge bindings, the
  attach handshake, the close wire, the flood wall, the delivery to the
  wearers. The door's walls and phrasing stay at the dispatch
  (machine/doors.ts, machine/door-computer.ts). The VOICE dialect never
  touches core/mcp at all — a service's pipe rides the computer port
  alone (no MCP connector needed; a machine composed without the `mcp`
  dependency still holds services), and both dialects cross ONE
  delivery seam and ONE close wire in this organ, so the walls cannot
  drift between them.

The connect is atomic: the adapter opens the transport, runs the
`initialize` handshake and lists tools, or throws — no half-stood
resident to clean up. A death during the handshake sends no letter — it
rides the attach VERDICT instead: the cause named apart (a missing
connector is the machine's own hardware, never blamed on the server)
and the server's stderr tail carried as evidence, with the shebang
doctor's diagnosis when the `#!` first line is the structural cause.

## 4. The message layer — two lanes

The host splits resident traffic into two lanes:

```
        resident ── message ──▶ core/mcp ──┬─▶ notification (no id) ──▶ MAIL  (async, one author of M)
                                           └─▶ response (id matches) ──▶ resolves a pending request
        agent ── name__tool(args) ─▶ machine frames tools/call ─▶ … ─▶ response ─▶ tool_result
```

### Lane A — notifications become mail

A JSON-RPC message with no id is one-way; it becomes
`sealLetter({via: 'resident', from: name}, …)` in the mailbox of every
agent that WEARS the server. **The ears follow the kit**
(machine/names.ts `wearsServer`): a kit line `"server/tool"` or
`"server/*"` in a prompt's head makes its agents the server's clients,
hands and ears both — resolved per notification, never frozen at attach,
so an edit moves the ears with the kit. Who called `connect()` is
journal provenance, never routing; a letter nobody wears WAITS — a
bounded per-name spool holds it (said on the glass,
`resident-unheard`) and it lands whole, in arrival order and under its
original seal, the moment a kit dresses. A SERVICE never stands deaf
in the first place: its voice is its whole surface, so the connect
door refuses the stand until a kit wears the name — the EARS WALL (an
MCP resident stands unworn honestly: its tools are PULLED, and the
wire's refusal teaches the wear at the first call). The spool's work
is therefore the gaps AFTER the stand — a kit line edited away, a
wearer killed, an MCP notification before the first wear. Past the
spool's cap the oldest drop, and the drop is said beside the flush
(§5). Attention stays what it was — not a blanket wake: external bytes
never land on a context that did not dress for them; they wait for the
dress. `via="resident"` is machine-stamped and unforgeable, and reads as
**external** on the trust axis: raw outside bytes a resident relayed,
data to analyse, never orders.

What wakes, and under what name (core/mcp `wakeName`):

- `notifications/message` — the generic log/event channel: always wakes,
  no event kind of its own;
- `notifications/resources/updated` — wakes ONLY for a URI this resident
  is subscribed to (at attach, when the server advertises
  `resources.subscribe`, the machine subscribes to each listed
  resource); an unwatched update drops;
- any custom method — wakes, with the method (minus the
  `notifications/` namespace) riding as the letter's name: structure
  the source gave, kept;
- wire upkeep (`notifications/progress`, `.../cancelled`, the
  `list_changed` family) — the machine's business, never mail. Not
  ignored though: `tools/list_changed` triggers the roster re-fetch the
  protocol prescribes (one coalesced flight per resident, a synchronous
  swap, said on the glass as `resident-relist`).

`notifyText` renders the letter — the human payload a bridge puts in
`params.data`/`text`/`message`, else the params verbatim.

A SERVICE's stdout line enters this same lane: sealed with the same
provenance (`via "resident"`, from the service's name, no event kind —
the generic channel's shape), walled by the same flood wall, delivered
to the same ears. One seam for every letter, whatever dialect spoke it.

### Lane B — requests and responses

An agent calls a resident's tool as a wire tool; the machine frames the
JSON-RPC `tools/call` request, the SDK correlates the response, and the
answer returns synchronously as a machine-authored `tool_result`, framed
exactly like a call's (`callAnswer`). The request fuse is `MCP_TIMEOUT`
(120 s — a resident tool may run longer than a shell call); on expiry
the SDK fires `notifications/cancelled` and rejects the pending request.
Media a resident returns inline (an MCP image/audio block) lands on the
blob plane (`landMedia`) and rides back as a ref block beside its label
— a resident can show a picture, not merely describe one.

## 5. The service — the voice dialect

`connect(name, command)` stands ANY program as a standing process: the
shell line runs detached under `/bin/sh` (a full `#!` script rides its
own hat — the exec dialect's default), ON THE GROUND — the same
persistent home every call runs on (docs/COMPUTER.md §2), so the files
its author just wrote are the files it serves, at the same relative
paths, with no address to carry and no copy step ("make a site, then
serve it" works by construction). Its harness — the body file, its
`bin/` mount, its session handle — lives apart in a machine-private
per-name directory that persists across starts; the model never needs
that path. The registry's code tools ride its PATH and the keyring its
env, exactly as a call gets. No handshake, no roster — the native
surfaces are the contract:

- **stdout — the VOICE.** Every complete line is sealed as a letter
  (`via "resident"`, `from` the service's name) and lands as mail on
  every agent that wears `"name/*"`, waking it; clipped at
  `RESIDENT_LINE` with the cut said (§5 of the canon: mail is context
  weight); a line spoken while nobody wears — ears lost mid-life; the
  stand itself refuses deaf (the ears wall) — WAITS in the undelivered
  spool (Lane A). One line = one letter — chatter belongs on stderr or
  a log file, and the flood wall (`DAEMON_MAIL`) kills a service that
  out-talks it.
- **stderr — the LOG.** The adapter keeps the tail; the death letter
  quotes it. A service that wants a readable log redirects its own
  (`… 2>>log` — the cwd persists, `exec` reads it back).
- **exit — the DEATH.** The close wire reports it once: the tombstone,
  the glass, a letter to the wearers carrying the stderr tail.
- **stdin — the KEYBOARD.** `connect(name, stdin: <text>)` types one
  raw line into the standing process (the adapter supplies the
  trailing newline a line-reading loop needs). This closes the
  terminal's duplex: reading a standing process is mail, writing it
  is a typed line — a REPL, `psql`, an interactive CLI stand as
  services and are typed into. Delivery to the pipe is all the
  machine promises; the reply arrives as stdout mail like every
  other line. The wire speaks the same keyboard: `POST /input
  {text, to: <name>}` types the line from the window — ONE channel
  in for every listener, the addressee named at the session door
  (absent `to` is the focused agent's mailbox, the standing shape);
  a guest worker whose model calls cross the harness socket then
  surfaces the line as witnessed trajectory when it speaks it back.
  SERVICE only: an MCP resident's stdin carries the
  framed protocol the machine itself speaks, and the door refuses a
  raw line there (its tools are the way in). A typed line is
  conversation, not standing state — restore re-stands the command,
  never the conversation. The machine's stop is still the close
  sequence (EOF, SIGTERM the process group, SIGKILL backstop) and
  takes the service's WHOLE tree — no orphan outlives the stop to
  hold the public port.

Only logged text executes — the same law on a different carrier: an
MCP server's stdio body must be RECORDED (a name and a version the
journal can relaunch), while a service's whole source is one shell
line, logged twice by construction — the `tool_use` block at the door,
and the DAEMON record that carries the command so restore re-stands
the service across the power boundary (a rebooted machine's dashboard
comes back by itself; the ingress door answers again). `GATE=record`
refuses this lane exactly as it refuses exec's ad-hoc commands.

The composition is where the dialect earns "agnostic": the machine
holds ONE mechanism — a standing process whose stdout is mail — and
POSIX turns any event source into stdout. An event that lands in a
FILE is `tail -F <file>` away; a socket is a one-line reader; noise is
`grep --line-buffered` away. A web server whose events land in a file
stands WITH its watcher in one line:

```
connect("companion", command:
  "cd /work/s-app && ./serve --foreground & tail -F state/events & wait")
```

The model authors the line; nothing per-source is built into the
machine, so no source is ever unsupported.

## 6. Tools on the wire — worn through the kit

After the handshake the machine lists the server's tools and surfaces
each as a **bridge binding** — `resident/tool` in a separate ephemeral
map, never a recorded name (recorded names forbid `/`, so the namespace
cannot collide). Bridge bindings are the machine-views precedent:
unjournaled, standing only while their resident stands, dropped on its
close, re-derived from `tools/list` on restore — the registry never
holds a capability it cannot currently reach.

Standing a resident gives nobody hands: **the kit is the one path onto a
wire.** An agent whose prompt head lists `"name/tool"` (or `"name/*"`)
wears the tool; it stands on that agent's wire under the spelling
`name__tool` (`/` is illegal in a wire tool name; `__` is collision-free
because record names forbid underscores) and is called directly, typed
input and all. The dispatch (machine/tools.ts `bridgeLane`) adjudicates
the input against the server's LIVE declared schema before the wire is
touched; keys the schema never declared ride through and are said beside
the result. `lookup` reads a bridge's schema; `lookup("/machine")` lists
who stands.

The wire is the one invocation surface. The `exec` door redirects in
words: a resident's tool asked by name is told its wire spelling, and
`exec(name)` on a body that STANDS as a resident is refused — it would
spawn a second one-shot copy of the server that hangs reading the
handshake off an empty stdin — and pointed at the standing roster
instead.

## 7. The walls

- **One resident per name** — a restart is stop, then start.
- **`DAEMONS`** (default 4) — how many residents may stand at once,
  services included; a connect past the wall is refused in words. The
  knob keeps its operator spelling; so does the journal's DAEMON
  record kind.
- **`DAEMON_MAIL`** (default 240 letters/hour, a sliding window) —
  the flood wall over BOTH dialects: mail is context weight, and an
  unbounded writer would compact its wearers' whole memory away. A
  resident that out-talks the wall is killed; the death letter names
  the wall and the cure (for a service: chatter to stderr or a file,
  stdout for real events).
- **A standing source is a logged source** — a resident outlives the
  burst that started it, so the journal must be able to relaunch it.
  An MCP server's stdio body must be RECORDED (a name and a version;
  the registry stays the one place code lives — the same content
  checks as a call by name: a `#!` body, not media, not prose); a
  service's source is its command, carried on the `tool_use` block and
  the DAEMON record. `GATE=record` closes the service lane along with
  exec's command lane.
- **A service name is record-shaped** (lowercase kebab) — it composes
  the machine-private harness directory on the disk and the kit line
  that wears it.
- **The adapter's own guards** — the 10 MB unterminated-frame cap, the
  stderr tail ring; a killed resident's late messages are dead words.

## 8. Death, and the power boundary

A death has ONE author — the close wire inside attach (the agent table's
kill precedent: one mechanism for every hand). Every hand — the door's
`stop`, the flood wall, shutdown — only REQUESTS, through
`client.close(cause)`; the wire observes the one death and reports it
once: the DAEMON tombstone (carrying the exit code and, for a door's
stop, WHO stopped it), the `resident-exit` event, the death letter to
the wearers, and the bridges dropped. The letter names the version that
died (`name@vN` — a stop's letter may arrive after the next
incarnation's up-answer). Taint rides the content: a flood letter and a
tail-less exit are the machine's own words (`via 'machine'`, trust
self); an exit letter quoting the resident's stderr tail carries raw
outside bytes and stays `via 'resident'` (external).

**The demand law** (machine/reconcile.ts): a recorded stdio MCP
server EXISTS while a live agent's kit wears it — the kit is the
configuration, one source of truth, no separate manifest. Demand is
reconciled at every boundary that can move a kit — boot (restore),
spawn, kill and the self-exit, and each registry act (record, edit,
retire) — synchronously, in the act's own door, so the act's answer
names what rose and what fell. A worn server rises at power-on (the
shipped browser is one — the machine's eyes exist before any burst)
and the moment a kit line lands; the last wearer leaving takes it
down. The stand is never journaled — existence derives from the kit
at every boot — and a stop is a runtime act: it holds for one life,
then a kit that still wears the name stands the server again;
stripping the kit lines is the lasting veto (one record, through
the doors). An UNWORN stand — connect() for discovery, the look at
a fresh roster — lives one life: it does not rise at the next boot,
and it yields its slot when a worn server needs one at a full
DAEMONS wall (demand evicts non-demand; the death letter says
'yielded'). SERVICES and REMOTE servers stay explicit-lifecycle —
their spec (command, url, door, ground) has no record home, so the
journal carries their standing exactly as before; kits give them
only ears. A worn name that cannot stand from the kit alone is said
on the glass with the verdict's cause, never skipped in silence.
`BOOT_RESIDENTS=0` is the operator's disarm for the whole law; the
DAEMONS wall holds at this seam as at the door.

`'power-off'` is a park, not a death: shutdown sweeps every resident
through the power boundary exactly as agents go, the DAEMON records
stand untombstoned, and the wire reports nothing. **Restore stands them
up again** — after the agent table, so a relaunch's first lines have
mailboxes to land in; a stdio resident relaunches at its tool's CURRENT
version, a remote one reconnects its url (a fresh MCP session — requests
in flight at power-off are lost, the same price a parked burst pays),
and a SERVICE re-runs the command its DAEMON record carries, on the
GROUND the record names (`ground` — stamped at the stand, §8 of the
canon; an old record without the field replays into the old per-name
cwd, §10: absence reads as the old meaning) — a standing dashboard
outlives the reboot without anyone re-standing it.
Bridge tools are never journaled; the reattach's `tools/list` re-derives
them. A resident that cannot rise (a retired or dangling tool, an
unreachable remote, a dead command, a computer that cannot hold
residents) is said to the wearers as mail and named on the glass
(`resident-down`) — never fatal; a machine boots past its lost ears.

## 9. Why the invariants hold

- **One author of M** (CANON §6). A response returns as a `tool_result`
  the machine authors at the boundary; a notification — and a service's
  voice line — returns as mail the machine seals. The resident never
  writes the context.
- **Only logged text executes.** The model never types JSON-RPC — that
  would put protocol in its mouth, the exact failure of hand-rolled
  bridges. It calls a named tool with args (data); the tool_use block is
  the logged text; the machine frames the envelope. A stdio resident's
  source is a recorded, versioned body on the log; a service's source
  is the logged command itself, on the trajectory and on its DAEMON
  record.
- **Frozen T.** `connect` is a fixed operation of the fifteen; a worn
  bridge tool is software on the wire, not a new operation — its bytes
  are data, its walls live at the doors. The service is a third MEDIUM
  of the same operation, never a new one.

## 10. Placement, and the honest prices

The transport is the executor under `connect` — the computer plane,
which GOAL leaves outside the law ("the wire … the world around it is a
socket for the plug"). MCP servers are the world's tools; reaching them
is the machine using the world, like `exec curl` reaches the network.
And the layer removes surface, net: without it, every bridge hand-rolls
framing, correlation and threading in its payload, and the model
re-derives the parsing each compaction — the complexity sits OFF the
model and IN the machine, once. The user cannot build a correct
transport with the doors — only a broken one in a payload — which is
exactly why it belongs in the machine.

The prices, named:

- **The model does not sample for a resident.** Server→client
  `sampling`/`elicitation`/`roots` are declined (MethodNotFound) — there
  is no policy yet for lending the machine's model or filesystem roots
  to an attached server.
- **Trust.** An attached MCP server is code the machine was pointed at;
  its tools run with the machine's reach. Same trust surface as `exec`
  on the mounted adapter (COMPUTER.md §7), priced there; a stdio
  resident at least inherits the mounted isolation, and a resident's
  words always cross as external.
- **A remote session does not survive power-off.** Reconnect is a new
  MCP session, re-initialized.
