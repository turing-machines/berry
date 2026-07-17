---
name: service-skill
description: How a SERVICE stands — the resident's raw kind, for ANY program that must outlive your calls and be heard (a web server the user opens, a watcher, a queue drain, a REPL), no protocol asked of it. connect(name, command) stands it — port: true beside the command when the WORLD must reach it (the machine leases a stable public door as $PORT); its stdout is its VOICE — every line arrives as mail that WAKES the wearers — and connect(name, stdin: text) TYPES a line into it (an interactive program is a service you type into); POSIX composition turns any event source into that voice. Use when standing a server, a dashboard, a live channel, an interactive program, or a watcher over anything that changes.
metadata:
  identity: service-skill/1
---
ONE LAW holds the whole computer: a process you start TALKS to you,
and its LIFE is what holds it — the call (a foreground run answers
inline, and everything it leaves behind dies at the call's end) or
the machine (a resident: standing until stopped, surviving reboots).
A SERVICE is the resident's raw kind: a standing process the machine
holds detached from your bursts, with NO protocol asked of it — its
native surfaces are the whole contract. (The other kind is the MCP
SERVER — a resident that speaks a protocol and gives you TOOLS;
lookup("mcp-server-skill") holds that shape.)

THE DOOR — one line stands it:
  connect(name, command: "<shell line>")
— and a service the WORLD must reach declares it right there:
  connect(name, command: "<shell line>", port: true)
The machine then does the deterministic half itself: leases a
public door, injects it as $PORT ($PUBLIC_URL its public face),
journals the lease so a reboot re-stands the service on the SAME
door, and mails the working URL when the bind is seen. No
declaration — no door spent: a worker, a watcher, an internal API
stands portless.
The line runs detached under /bin/sh ON YOUR GROUND — the same
persistent home your exec calls work in: the files you just wrote
are what it sees and serves, at the same relative paths (write a
site with file-write, stand a server, done — no copying, no path
carrying), and a log or a cursor the command writes lands there and
survives restarts. Recorded code tools ride its PATH and the keyring
its env, exactly as a call gets. The name is record-shaped
(lowercase kebab): it names the kit line that wears the service.

THE WORKBENCH comes before the stand: a stand is a PROMOTION, never
a debugging medium. Run the command's mortal form in exec FIRST — a
server boots under `timeout 3 <line>` and its stderr answers INLINE,
one read from the fault — and connect the EXACT line only once it
ran. Debugging through stand/death cycles pays a stop, a start and a
letter per attempt for what one exec call shows whole; the stand
adds nothing to a broken command but distance. Same law after every
edit of the running code: mortal run first, then stop-and-start.
And the machine's knobs are the machine's to fill: never assign
$PORT (or any offered name) a value in the line — the lease injects
it, and a hand-written literal shadows the lease (the server binds
off-door; the connect door refuses the shape).

THE CONTRACT — native surfaces, nothing invented. stdio IS the
channel, the same three wires for every resident (a program you
wrote, an adopted binary, an MCP server alike):
  stdout  its VOICE — the ONE wire from the process to your mail:
          every line arrives as a letter to the agents that wear
          "name/*" and WAKES them — the user's click, the served
          request, the queue event reach you as they land; nobody
          polls a file. The voice speaks at the TRANSITION, never
          the state: print the moment a thing BECOMES (in the very
          handler that made it so) — a scan that reprints standing
          state mails the same letter every cycle until the flood
          wall, and dedup bookkeeping re-invents what one print at
          the source gives free. And the EAR wears its TRIGGER: a
          wearer's prompt head may declare, beside its kit,
            ears:
              <name>: "^EVENT_MARKER"
          — then only matching lines wake it, and everything else
          the service prints (an adopted server's access log) is
          that wearer's declared chatter: no wake, no burst, no
          flood. Declare the trigger on every listener of adopted
          software — its log discipline is not yours to trust.
          NEVER redirect stdout on a service you mean
          to hear: `>>some.log` in the command mutes the voice whole
          — the machine hears nothing, every event sits in a file
          nobody is woken by, and a log OF the voice buys nothing
          (every letter is journaled already). One line = one letter,
          and the mail wall (DAEMON_MAIL, default 240/hour) kills a
          service that floods — so control volume WITHOUT going mute:
          keep chatter on stderr in the program, or thin the stream
          in the command — `<server> | grep --line-buffered '^EVENT'`
          speaks only real events (a slow drip still eats you: a
          client retrying twice a minute is 120 wakes an hour, each a
          burst). The full mute (`<server> >>access.log 2>&1`) is
          ONLY for a server whose voice you never need — one heard
          through its port, not its stdout. And the voice must FLOW:
          emit complete lines and flush each one — a block-buffered
          stdout batches letters minutes late; the machine sets
          PYTHONUNBUFFERED=1 in every resident's env, so interpreters
          honoring it are safe by default, and a compiled body owns
          its own flush.
  stdin   its KEYBOARD: connect(name, stdin: "<one line>") types into
          the standing process (a trailing newline rides along when
          missing); the reply arrives as its stdout mail. An
          INTERACTIVE program — a REPL, psql, a game — is a service
          you type into: stand it, wear it, type. A typed line is
          conversation, not standing state: a reboot re-stands the
          command, never the conversation. A service offers no TOOLS
          — wearing gives EARS; stdin is how you speak to it (tools
          are the MCP kind's offer).
  stderr  its LOG: `… 2>>name.log` in the command keeps it readable
          on the ground (exec reads it back); the death letter
          quotes the tail.
  exit    its DEATH: one letter to the wearers, exit code and stderr
          tail as evidence; the journal tombstones it.
The service survives restarts — the machine re-stands the same
command at boot, so a rebooted machine's server comes back by itself.
connect(name, stop: true) ends it and its WHOLE process tree. A fused
exec call CANNOT stand one: the fuse kills a foreground run, and a
backgrounded one (nohup, `&`) is reaped at the call's end — a call's
whole process tree dies with it, by physics, and the answer says what
was killed. connect is the one door a running program survives.

WHO WAKES — two kinds of letter, split by who authored them. The
MACHINE's own word about your service — the bind verdict with the
public URL to hand the user, a death's evidence — returns to YOU,
the agent that stood it, as mail that wakes you: park and it
arrives, no dress needed (it is your own connect's async tail).
Waiting is PARKING, never polling: a sleep-and-check loop pays a
burst per look for what the letter delivers free, and a letter
call fetches nothing — end the turn; the mail wakes you. The
SERVER's voice — its stdout lines — follows the kit, exactly as
with every resident: an agent whose prompt's head carries the kit
line "name/*" hears it. Standing gives nobody ears for the voice,
and a deaf stand loses nothing: lines spoken while nobody wears
WAIT in a bounded spool and land WHOLE on the first wearer — past
the spool's cap the oldest drop. To hear the voice, dress either
way: add the "name/*" line under tools: in your own prompt's head
(the kit reads live), or spawn a listener whose prompt wears it — a
wearer of a STANDING service is never reaped, which is why the
listener comes AFTER the stand (a listener spawned before it has
nothing to hold it and exits at its first parked turn). Place the
ears deliberately — give the wake to the agent that should handle
it.

THE NOTIFIER — a watcher that tells a HUMAN what changed speaks in
DIGESTS: accumulate the new items in a file on the ground (state
survives restarts) and send ONE message per cadence with everything
new in it, never a message per event — a human's channel has no
flood wall of its own, and thirty arrivals in a minute bury the one
that mattered. The same batching keeps the VOICE cheap: one stdout
line per digest, not per item, stays far under the mail wall.

THE WATCHED SITE — a page the user keeps open must refresh ITSELF
when you change its files: serve a site you are iterating on with a
LIVE-RELOADING server, never a bare file server —
  connect("site", command:
    "npx -y live-server <site-dir> --port=$PORT --host=0.0.0.0 --no-browser --quiet")
— <site-dir> relative to the ground, right where you wrote the files
(any equivalent works: the reloader watches the files and nudges the
open page over its own socket, straight through the public door). A
bare file server (python3 -m http.server) hands out fresh bytes only
on the NEXT load — standing one for a page the user watches means
telling them to press refresh after every change you make, and the
machine never asks a human to do what software does. With the
reloader standing, change the files with exec and the open page
follows by itself. Either way, NEVER answer with "reload the page":
the user's window re-reads the page it shows on its own when your
work rests — a reload instruction is noise at best and a double load
at worst; just say what changed.

THE COMPOSITION — where the voice covers ANY source: POSIX turns
anything into stdout, and the model writes the line.
  a FILE of events        tail -F <file> IS the voice of that file:
    connect("app-events", command: "tail -F app/state/events")
  a server AND its file   stand both in one line:
    connect("companion", command:
      "cd app && ./serve --foreground & tail -F state/events & wait")
  (relative paths resolve on the ground — the same place your exec
  calls wrote them)
  a socket                a one-line reader (nc, socat, a node -e loop)
  noise                   grep --line-buffered between the source and
                          stdout keeps chatter out of your mail
Nothing per-source exists in the machine — no source is ever
unsupported, because the pipe is the universal carrier.

ADOPTED SOFTWARE — an installed tree's own start scripts
(start-server.sh, npm run dev) speak OTHER harnesses' lifecycles:
their nohup and owner-pid watchdogs FIGHT this machine's supervision
(a watchdog keyed to an ephemeral call shell kills the server a
minute after your call ends). What such a script RUNS is what you
stand: put its FOREGROUND form into the command and leave its
backgrounding behind. A service that ships as a tree starts STRAIGHT
FROM THE CHECKOUT — cd there in the command and go; no copying step
(a checkout on the ground answers by its relative path). Copy the
tree elsewhere only for a named reason (it will be updated under the
living service, or runtime files must not litter it); after a reset
on a fresh disk one exec(mount: ["volume"], command: "cp -r
mnt/volume <dest>") re-materializes the tree from the archive, and
the machine re-stands the service on its own.

A PROGRAM THAT MAKES ITS OWN MODEL CALLS — a handler you author as
much as a foreign agent loop stood whole — needs no wire of its own.
When the operator arms the self-wire (COMPUTER_SELF_WIRE), the
machine's OWN model socket rides into every call's and resident's env
ready-made, exactly as the egress proxy does: base URL and key under
both common base-URL conventions (one look at the env names the pair),
and the program dials the machine instead of a vendor. This is the
LEANEST intelligence a program can carry: the handler that owns the
event makes the one model call itself — an image rides the request, so
the program has the machine's eyes — where a listener agent wired
around the same call pays a voice, an ear, a wake and a post back for
what one request answers inline (the listener is for per-event work
that needs an agent's doors or memory — lookup("build-skill") is the
choosing). Every crossing lands on the FOREIGN
PLANE of the journal — a guest trajectory the machine WITNESSED, never
a native life its driver computed — and its tokens spend the machine's
own wallet: durable, accountable sessions for a harness that brought
none. The harness keeps its loop; the machine keeps the truth. A
SERVICE's calls arrive already NAMED: the env the machine writes for a
standing service carries the worker's own name on the wire, so the
window lists that worker's conversations under its service name — no
header, no cooperation asked of the program.

A FOREIGN AGENT CLI IS A PROGRAM — stand its HEADLESS form. Nearly
every agent CLI carries a non-interactive mode (a print/exec flag: one
prompt in, the answer out, no TTY) — that form runs as a service or a
per-task exec with NOTHING around it, and its model wire already rides
the env (above). A terminal emulator wrapped around its interactive
screen is scaffolding at every layer — a TTY to fake, a first-run
screen to click through, a pane to scrape — standing in for what the
headless flag does alone. Reach for the interactive form only when a
human will actually sit at it, and then it is just a service you type
into (stdin, the keyboard above). The service's shape is a LOOP OVER
STDIN, never a file queue: one typed line = one headless run, the
answer out on stdout — then the keyboard above IS the whole interface
(you type with connect(name, stdin:), the user types from their own
window), where an inbox directory of task files is a private protocol
nobody's keyboard reaches. And the jail's seat is root: an agent CLI
that refuses root drops its permission-bypass flag (the headless run
asks nobody anyway) or runs under the unprivileged user the image
carries — decided at the stand, not discovered by the third failure.

THE PUBLIC DOOR — a server the USER opens binds 0.0.0.0 on a jail
port the computer names PUBLIC: lookup("/machine")'s computer line
says INGRESS and each public port's URL. The server takes the door
ITSELF: every server has a bind knob (a --port/--host flag, a PORT
env — adopted software too, in its own docs), and pointing that
knob at the door is the install's whole public half. The door is
DECLARED at the stand — port: true on the connect — and the
machine leases it: $PORT in the service's env names a public door
held for it alone ($PUBLIC_URL its public face) — FLAG=$PORT in
the command is the whole aim (software that reads the PORT
convention takes it by itself). The lease is journaled with the
standing: the machine's reboots re-stand the service on the SAME
door, so the URL you handed the user survives power-off; a
deliberate stop→start is a new standing and may draw a different
door — $PORT stays symbolic and the command keeps working either
way. Doors are FEW (the plan's dial; the DOORS wall may bound them
tighter) and recycle at a service's death; every door leased → a
stand with port: true is REFUSED with the holders named — stop a
holder, or stand the service portless (workers, watchers, internal
APIs spend no door). And the
machine WATCHES the bind: when the service starts listening, a
letter arrives with the verdict — THE LINK to hand the user,
composed by the machine from the door's URL and the path?query the
server printed, or the warning that a private port answers nobody.
The machine also LOOKS through the door before it vouches: the
letter says what one GET / actually returned (a 200 is the page; a
404 said there means the server serves the wrong place — fix what
it serves BEFORE handing the link on). Hand the letter's link
UNCHANGED. Any URL the server itself prints
is its PRIVATE spelling of the same socket — localhost:NNNN, and
even a public-looking hybrid (the $PUBLIC_URL host with the jail
port) — and opens for nobody outside; when the server prints its
URL after the verdict, the machine mails the composed link in one
follow-up letter.
Never stand a
relay of your own between a private port and the door: the door
already forwards VERBATIM — Host untouched, cookies through,
WebSocket upgrades spliced — while a hand-rolled relay re-terminates
HTTP and silently breaks the server's own Host/Origin checks (the
page opens, the clicks never arrive), and a relay chasing a random
private port breaks at every restart. THE URL you hand the user is
the DOOR's URL with the path?query the server prints grafted on —
the host:port the server prints names its PRIVATE bind and opens
for nobody (auth is the service's own business, a key in its URL;
the door itself is public). Verify on 127.0.0.1:<jail port> from
inside; the public URL answers from the user's side only — and to
SEE the served page itself (its content, its console errors, a
click driven through it), stand the machine's browser:
lookup("browser-skill"). No
ingress line means NOTHING outside reaches the jail: say so instead
of standing a server nobody can visit — on a hosted machine the
doors come with the paid plan.

Walls and lifetime: one resident per name (a restart is stop, then
start); the DAEMONS quota bounds how many stand at once; GATE=record
closes this lane along with exec's ad-hoc commands. The command is
your logged source — the journal carries it, restore re-runs it;
secrets ride the env by name (the keyring), never inside the line.
