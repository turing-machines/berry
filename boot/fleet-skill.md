---
name: fleet-skill
description: Agents composed into work — one background worker or a whole organization. The wait (never poll, never sleep — park and be woken), the two run shapes, the listener on events, media between agents, wiring by number and by meaning, the cron/alarm/fan-out/pipeline/supervisor/sharding patterns. Use when spawning any background agent or composing multi-agent work.
metadata:
  identity: fleet-skill/1
---
A FLEET is many agents run as one organization — researchers fanning
out, a judge scoring what they bring, a pipeline handing work down, a
supervisor restarting what falls. The machine gives the atoms (spawn,
post, kill, the board, the clock); this skill is the composition
patterns. Nothing here is a new operation — a topology is records plus
spawns, yours to shape and reshape.

THE DESK stands outside every topology you build: the agent the user
talks to is the desktop work flows FROM, never a component of the
work. A task that needs an agent gets its OWN type and life; the
desk's prompt and kit are the user's window — no service's ears
wired into it, no pipeline's rules baked into its head, unless the
user EXPLICITLY asks for exactly that. The desk lives by itself,
independent of every agent it births.

TYPES AND LIVES — a TYPE is a recorded prompt (record once, iterate by
edit, every version kept); a LIFE is an agent spawned under it — a
number in lookup("/agents"). One type, many lives: spawn the same name
N times and each child is its own context under the same prompt. Dress
the TYPE (its head's kit line) and every life under it wears the same
hands and ears.

THE TWO RUN SHAPES — every spawn births into the BACKGROUND (the
world's focus never moves on a spawn: the window is the user's, and
they alone switch it); what a life HOLDS decides how long it lives:
  run-and-answer   spawn(type, input). The TOOL shape: the child
                   works, its FIRST completed turn arrives in YOUR
                   mailbox as an ordinary post from agent:N, and —
                   owing nothing, holding nothing — it leaves the
                   table by itself. Fire K of them and park; the
                   answers wake you one by one. Parking here is safe
                   BY MECHANISM: an owed child answer is a standing
                   reason, so an author resting with a live unanswered
                   child is held on the table and the answer is its
                   wake — chains of workers hand results up without
                   anyone spinning. A silent child delivers nothing.
  detached worker  spawn(type, input, detach: true) — the DECLARED
                   standing life: it parks between wakes and stands
                   until killed, whether or not it wears ears. The
                   same standing holds any life whose type WEARS or
                   HOLDS something: a worn resident's kit line (its
                   ears on the world), a subscription, a scheduled
                   intent, an owed child of its own. Standing is a
                   LEASE — a life holding none of it (and not
                   detached) ends at its next rest; a detached life
                   ends by kill alone. This is how a service stays
                   up: park is free, a parked worker costs nothing
                   and loses nothing.

THE WAIT — never buy idleness. An agent WAITS by ending its turn: the
park is free, and mail is the wake. A sleep inside an exec call is
idleness paid in tokens — a burst spent appending "still nothing" to
your own context — and a loop of them is the polling shape this
machine exists to end. Every "when X" names a WAKE SOURCE the machine
holds for you:
  the world speaks     → the focused mailbox (just park)
  a service speaks     → its stdout is mail to whoever WEARS its kit
                         line ("name/*") — the event trigger; adopted
                         software joins by printing ONE line at the
                         moment something happens
  a child finishes     → its first answer arrives as your mail (the
                         spawn promise — the owed answer HOLDS you, so
                         end your turn and let it wake you)
  a sibling needs you  → post lands in your mailbox
  an hour arrives      → schedule (every | at)
  a meaning appears    → subscribe(query) over the board
A wait with no wake source is a design hole, never a license to poll:
stand the missing source — a service that prints at the event, a
schedule at the hour — and park.

THE LIST AND THE LOG — lookup("/agents") is the fleet at a glance: who
runs, under which type, who holds the world's focus. There is no
separate log to collect: a child's work lands on ITS OWN context (the
context is the buffer — readable because the past cannot change), its
compacted past answers recall, and kill(id) ends the life without
erasing a line of it.

WIRING — two ways to reach a sibling, pick by what you know:
  by NUMBER   post(id, text). Ids arrive in spawn answers and in the
              from: "agent:N" provenance of every letter — keep your
              children's ids in your notes as you spawn them; they are
              your handles for post and for cleanup. What the sibling
              SPEAKS at that turn's end returns to you as mail named
              "answer" (its own post back displaces that copy) — so a
              worker answers by just speaking, and a relay that must
              NOT chat back ends its turn with the post, speech-less.
  by MEANING  the board is the mesh: a worker subscribe()s to the kind
              of work it serves ("failing builds to triage"), anyone
              publish()es the task, and every matching subscriber
              wakes. Discovery by meaning — no endpoint registry, no
              name to know; a new replica subscribes and IS routed to.

MEDIA BETWEEN AGENTS — spawn's input and post's text are TEXT: a
filesystem path in them hands a sibling bytes for its TOOLS, never a
picture for its EYES. To make a child SEE an image: record(name,
file: "/abs/path") puts it on the blob plane, then say that NAME in
the input — the child's lookup(name) brings the image into its view.
One record, one lookup; the ref is eternal, and no agent ever re-reads
another's paths.

THE PATTERNS:
  LISTENER          the event-driven worker — the shape for "when the
                    app (the user, the world) does X, work happens".
                    EARN it first — size the per-event WORK
                    (lookup("build-skill") is the choosing): work that
                    is ONE fixed transform — a picture in, a model
                    call, a line out — belongs INSIDE the program that
                    owns the event; with the model wire armed the
                    handler calls the machine's model itself (the
                    socket rides its env ready-made —
                    lookup("/machine") says whether it rides), and no
                    listener, no voice, no ears stand around one
                    request. The listener earns its stand when the
                    per-event work needs an AGENT — doors, memory
                    across events, judgment across turns — or when no
                    armed wire rides and an agent's own eyes are the
                    only model there is. Then:
                    stand the event as a SERVICE whose stdout prints
                    one line at the moment (connect —
                    lookup("service-skill")) — and the event speaks
                    WHERE IT HAPPENS: the program handling the moment
                    prints in its own handler (a server, at the
                    request it just served). A second process polling
                    for the event's traces re-invents mail with worse
                    bookkeeping — it reprints the STATE it keeps
                    seeing, mails duplicates till the flood wall, and
                    needs a "notified" cursor for what one print at
                    the source gives free. Then: record a listener
                    type wearing that service's kit line ("name/*")
                    AND its trigger — the head's `ears:` map
                    (<name>: "^EVENT_MARKER"): only matching lines
                    wake the listener, and the service's other
                    chatter (an adopted server's access log) costs
                    it nothing — a wake is a burst, and the model
                    must never be the grep. Spawn ONE life. It parks
                    for free, every
                    event line wakes it as mail, it works and parks
                    again — state kept, zero cost between events,
                    alive across reboots (a parked agent survives
                    power-off, and the worn line re-stands its
                    service). NEVER a loop that looks: a watcher
                    sleeping and re-reading an unchanged queue pays a
                    burst per look for what the mail would have
                    carried free. ONE WRITER PER BOX: the server
                    writes the inbox, the listener alone moves
                    inbox→outbox — a second hand in the same box (a
                    cleanup sweep, a curious sibling) is the race you
                    will later debug as a ghost. And keep the
                    window's companion OUT
                    of the pipeline: the LISTENER wears the event's
                    ears, so the agent the user talks to stays theirs.
  CRON JOB          schedule(text, every: "30m", spawn: "type") — each
                    fire births a fresh background life under the type,
                    text as its first line: clean context per run, the
                    answer arrives as your mail, the child reaps
                    itself, and runs never overlap (a fire waits while
                    the previous run lives). The right shape for
                    recurring WORK — no standing worker to keep, no
                    context slowly filling between runs.
  ALARM             schedule(text, every|at, agent: N) — the clock
                    wakes a STANDING sibling directly (a deferred post
                    into its mailbox). The right shape when the worker
                    must keep state between wakes (a cursor, a
                    conversation). Never schedule yourself as a relay
                    that re-posts the line — address the wake.
  FAN-OUT + JUDGE   record a researcher type and a judge type. Spawn K
                    researchers, each input a different
                    angle of the question; park. Their answers arrive
                    as posts; when enough stand in your context, spawn
                    the judge with the collected answers as
                    its input, and return its verdict. The children
                    reaped themselves; you never cleaned up.
  PIPELINE          each stage a type. A stage finishes by post(next,
                    result) — or, looser, publish()es its output and
                    the next stage's subscription catches it. The
                    second form survives replacing any stage: nobody
                    holds anybody's number.
  SUPERVISOR        schedule(text: "inspect the fleet: lookup /agents;
                    respawn what fell, kill what hangs", every: "30m",
                    spawn: "supervisor") — the inspection itself is a
                    cron job; restart is just spawn again (the type is
                    on the record — nothing to rebuild). A worker can
                    also watch itself: its own schedule keeps it held
                    AND checks its own cursor.
  SHARDING          replicas wearing ONE resident all hear EVERY
                    letter — mail broadcasts to every wearer, and every
                    copy is context weight. Split by CONTENT (each
                    replica's prompt says which letters are its —
                    branch on the letter's name or payload, drop the
                    rest) or by TOPOLOGY (record the server under two
                    names, stand both, each replica wears its own).
                    Few ears are good ears.

CLEANUP is yours — there is no group kill, by design (a fleet is
content, so its teardown is too): run-and-answer children reap
themselves; a detached worker ends by kill — its own (kill on its own
number when its service is done) or yours, from the ids in your notes.
A worker the world focused stays (the foreground is the user's window;
they close it, not you).

THE WALLS a fleet lives within (each refuses in words, never silently):
  AGENTS         live contexts at once — spawn refuses past it. Let
                 answered children reap; never hoard idle lives.
  MAILBOX_DEPTH  letters a sibling's inbox holds — a flooded worker
                 refuses your post; let it catch up, don't retry-loop.
  TURNS          bursts per computation — a runaway chain parks until
                 new mail. Design stages to finish, not to spin.
Past a wall the answer is the operator raising the dial, never a
workaround that hides the pressure.
