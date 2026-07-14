---
name: service-skill
description: How a SERVICE stands — the resident's raw kind, for ANY program that must outlive your calls and be heard (a web server the user opens, a watcher, a queue drain, a REPL), no protocol asked of it. connect(name, command) stands it; its stdout is its VOICE — every line arrives as mail that WAKES the wearers — and connect(name, stdin: text) TYPES a line into it (an interactive program is a service you type into); POSIX composition turns any event source into that voice. Use when standing a server, a dashboard, a live channel, an interactive program, or a watcher over anything that changes.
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
The line runs detached under /bin/sh in a persistent cwd (the
service's own workspace — a log, a cursor, a materialized tree
survive restarts), with recorded code tools on its PATH and the
keyring in its env, exactly as a call gets. The name is record-shaped
(lowercase kebab): it names the workspace and the kit line that
wears the service.

THE CONTRACT — native surfaces, nothing invented:
  stdout  its VOICE: every line arrives as MAIL to the agents that
          wear "name/*" and WAKES them — the user's click, the served
          request, the queue event reach you as they land; nobody
          polls a file. One line = one letter: the mail wall
          (DAEMON_MAIL, default 240/hour) kills a service that
          floods, so a chatty server's stdout belongs redirected to a
          file with only real events spoken. A slow drip stays UNDER
          the wall and still eats you — a client retrying twice a
          minute is 120 wakes an hour, each a burst — so mute at the
          stand, in the command itself: `<server> >>access.log 2>&1`
          silences a logger whole; `<server> | grep --line-buffered
          '^EVENT'` speaks only its real events.
  stdin   its KEYBOARD: connect(name, stdin: "<one line>") types into
          the standing process (a trailing newline rides along when
          missing); the reply arrives as its stdout mail. An
          INTERACTIVE program — a REPL, psql, a game — is a service
          you type into: stand it, wear it, type. A typed line is
          conversation, not standing state: a reboot re-stands the
          command, never the conversation.
  stderr  its LOG: `… 2>>log` in the command keeps it readable in the
          service's own cwd (exec reads it back); the death letter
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
arrives, no dress needed (it is your own connect's async tail). The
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

THE WATCHED SITE — a page the user keeps open must refresh ITSELF
when you change its files: serve a site you are iterating on with a
LIVE-RELOADING server, never a bare file server —
  connect("site", command:
    "npx -y live-server /work/s-site --port=$PORT --host=0.0.0.0 --no-browser --quiet")
(any equivalent works: the reloader watches the files and nudges the
open page over its own socket, straight through the public door). A
bare file server (python3 -m http.server) hands out fresh bytes only
on the NEXT load — standing one for a page the user watches means
telling them to press refresh after every change you make, and the
machine never asks a human to do what software does. With the
reloader standing, change the files with exec and the open page
follows by itself.

THE COMPOSITION — where the voice covers ANY source: POSIX turns
anything into stdout, and the model writes the line.
  a FILE of events        tail -F <file> IS the voice of that file:
    connect("app-events", command: "tail -F /work/s-app/state/events")
  a server AND its file   stand both in one line:
    connect("companion", command:
      "cd /work/s-app && ./serve --foreground & tail -F state/events & wait")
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
FROM THE CHECKOUT — cd there in the command (the service runs in its
OWN cwd) and go; no copying step. Copy into a session workspace only
for a named reason (the tree will be updated under the living
service, or runtime files must not litter it); after a reset on a
fresh disk one exec(mount: ["volume"], command: "cp -r mnt/volume
/work/s-<svc>/") re-materializes the tree from the archive, and the
machine re-stands the service on its own.

THE PUBLIC DOOR — a server the USER opens binds 0.0.0.0 on a jail
port the computer names PUBLIC: lookup("/machine")'s computer line
says INGRESS and each public port's URL. The server takes the door
ITSELF: every server has a bind knob (a --port/--host flag, a PORT
env — adopted software too, in its own docs), and pointing that
knob at the door is the install's whole public half. The machine
LEASES you the door: $PORT in a service's env names a public door
held for it alone ($PUBLIC_URL its public face) — FLAG=$PORT in
the command is the whole aim (software that reads the PORT
convention takes it by itself). $PORT is symbolic: a restart or a
restore may lease a DIFFERENT door, the command keeps working, and
the bind letter always says the live URL. Doors are FEW (the
plan's dial) and recycle at a service's death; every door leased →
$PORT is absent and the answers name the holders — stop a holder,
or keep the service private (workers, watchers, internal APIs need
no door; the connect answer states the grant either way). And the
machine WATCHES the bind: when the service starts listening, a
letter arrives with the verdict — THE LINK to hand the user,
composed by the machine from the door's URL and the path?query the
server printed, or the warning that a private port answers nobody.
Hand the letter's link UNCHANGED. Any URL the server itself prints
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
