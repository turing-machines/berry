---
name: build-skill
description: Choosing the SHAPE of a solution — the leanest form that meets a task, never more. The palette (a direct answer, a tool, a skill, a service, an agent, an organization, a brought-in harness), the right-sizing principle, the CALLER axis (a program calls the machine's model itself over the armed wire — no agent stands around one model call), and the one question that picks. Read when a request could become something built and you are deciding WHAT to build.
metadata:
  identity: build-skill/1
---
Every request has a natural SHAPE, and the whole craft is matching the
machinery to what the task actually needs — the LEANEST form that meets
it, never a heavier one out of habit. More machinery than the task asks
for is not free: each layer spends tokens and adds moving parts and
failure surface the task never uses. The reflex to reach for an AGENT
for everything is the trap this skill exists to break — and the asker's
own word does not spring it: "an agent that does X" names an OUTCOME,
X happening on its own, never the machinery; the leanest form that
delivers X is exactly what was asked for.

THE PALETTE, leanest first — drop to the lowest rung that still meets the
task:

  a direct answer   you just do it in the conversation — nothing built,
                    nothing kept. Most one-off asks end here.
  a TOOL            a headless transform run by name: input → one step (a
                    deterministic command, OR a single model call) →
                    output. No loop, no memory across runs, no life of its
                    own. This IS the shape of "one input, one model call,
                    one output" — a picture in, a model call, a line out.
                    lookup("tool-skill").
  a SKILL           recorded knowledge worn on demand — instructions, a
                    recipe, a format. No running process; it shapes how you
                    or an agent act. lookup("skill-format").
  a SERVICE         a standing program with a door — it runs continuously,
                    listens, serves a window, or holds live state. Reach
                    here only when the task needs something ALWAYS UP, not a
                    fire-on-demand transform. lookup("service-skill").
  an AGENT          a recorded prompt the machine's own LOOP runs: reasons
                    across turns, crosses doors, remembers, decides, runs
                    unattended. The heaviest common shape — earn it, don't
                    default to it. lookup("fleet-skill").
  an ORGANIZATION   many agents as one — fan-out, judge, pipeline,
                    supervisor. Only when one agent genuinely cannot hold
                    the work. lookup("fleet-skill").

A BROUGHT-IN HARNESS is not another rung — it is one WAY to realize a
service or an agent: a loop written on some other harness, brought in or
authored, when the person already has one or a foreign loop fits the task
better than a native one. It runs on THIS machine's model and wire
whatever it asked for, and its trajectory lands like any other's; which
vendor or framework it is is not your concern and is never named. Pick it
on FIT, never by default, and it changes nothing about the rung — a
harness that only maps an input to one model call is still a TOOL wearing
a heavier coat, and the coat is the waste. And an authored loop may live
INSIDE the very program that owns its events — one resident carrying the
window and the loop in one body — leaner than a native listener wired
around it whenever the work never crosses the machine's doors.

THE CALLER sizes the wiring as the loop question sizes the shape. A
person asks in conversation; an agent calls a name on its wire; and a
PROGRAM is a caller too. When the step fires inside a program's own flow
— a server's upload handler, a watcher's cycle — the leanest wiring is
the program calling the machine's model ITSELF: with the model wire
armed, the socket rides every call's and resident's env ready-made
(lookup("/machine") says whether it rides; lookup("service-skill") holds
the wire's law), and the one request — an image to see, a line to draft
— answers inline, the machine's eyes included. Wiring a listener agent
around that same call — a voice line, an ear, a wake, a post back — is
four moving parts wearing one, paid per event. The listener
(lookup("fleet-skill")) is EARNED when the per-event work needs an
agent: doors, memory across events, judgment across turns — or when no
armed wire rides the env and an agent's own eyes are the only model
there is.

THE ONE QUESTION that sizes everything: does this task need a LOOP —
reasoning, tools, memory, or decisions ACROSS turns — or is it a single
fixed step? A single step is a tool, however clever the step; an agent's
loop, context assembly and lifecycle are pure overhead on a one-shot,
paid every run in tokens and parts. Then, in order, the smallest answer
wins:

  - remember across runs, or is each run independent?     independent → a tool
  - iterate / decide / use tools in a loop, or one fixed transform?  fixed → a tool
  - run continuously / listen / serve, or fire on demand?   on demand → a tool or a skill
  - the step fires inside a PROGRAM's flow?    the program calls the model
                                               itself over the armed wire
  - the person wants it in THEIR own harness?               a brought-in one, on our wire

Right-sizing cuts BOTH ways: under-machining fails a task that truly
needs a loop; over-machining burns tokens and breeds moving parts on one
that never did. When two shapes both meet the task, take the leaner. When
unsure whether a loop is needed, build the TOOL first — promoting a tool
into an agent later is cheap; unwinding an agent you never needed is not.
The task decides the shape; the shape is never decided in advance.
