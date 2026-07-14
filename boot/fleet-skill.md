---
name: fleet-skill
description: Running many agents as one organization — types and lives, the two run shapes, wiring by number and by meaning, the cron/alarm/fan-out/pipeline/supervisor/sharding patterns. Use when composing multi-agent work.
metadata:
  identity: fleet-skill/1
---
A FLEET is many agents run as one organization — researchers fanning
out, a judge scoring what they bring, a pipeline handing work down, a
supervisor restarting what falls. The machine gives the atoms (spawn,
post, kill, the board, the clock); this skill is the composition
patterns. Nothing here is a new operation — a topology is records plus
spawns, yours to shape and reshape.

TYPES AND LIVES — a TYPE is a recorded prompt (record once, iterate by
edit, every version kept); a LIFE is an agent spawned under it — a
number in lookup("/agents"). One type, many lives: spawn the same name
N times and each child is its own context under the same prompt. Dress
the TYPE (its head's kit line) and every life under it wears the same
hands and ears.

THE TWO RUN SHAPES — how long a life lives is decided by what it holds:
  run-and-answer   spawn(type, input, focus: false). The TOOL shape:
                   the child works in the background, its FIRST
                   completed turn arrives in YOUR mailbox as an
                   ordinary post from agent:N, and — owing nothing,
                   holding nothing — it leaves the table by itself.
                   Fire K of them and park; the answers wake you one
                   by one. A silent child delivers nothing.
  detached worker  the same spawn, but the type HOLDS something
                   standing: a subscription (its service registration),
                   a worn resident's kit line (its ears on the world),
                   a scheduled intent. A holder is never reaped — it
                   parks between letters and lives until killed. This
                   is how a service stays up: park is free, a parked
                   worker costs nothing and loses nothing.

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

THE PATTERNS:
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
                    researchers focus:false, each input a different
                    angle of the question; park. Their answers arrive
                    as posts; when enough stand in your context, spawn
                    the judge focus:false with the collected answers as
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
                    branch on the percept's name or payload, drop the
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
