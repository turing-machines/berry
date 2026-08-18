---
name: patterns
description: Choosing the shape of multi-head work — prompt tool, one-shot head, waiting head — and handing content between lines.
---
# Head patterns: one head or many

Every multi-head shape is blocks, keys, sends and heads — nothing else
exists, so choosing a pattern is choosing a lifecycle and a hand-off
road. The chooser:

- One isolated answer, and the caller holds the pass: a PROMPT TOOL —
  call it, the result returns inline (see `skills/tool-authoring`).
- Background work that reports once: a ONE-SHOT head — `sys_run`; its
  ending delivers by itself.
- A line that lives across turns — dialogue, standing state, watching:
  a DAEMON head — `sys_run` with `wait: true`, driven by `sys_send`.
- Bytes, loops, timers, outside systems: a PROCESS — `sys_spawn`; not
  a head at all.
- Something the user sees and touches: a SCREEN — write ONE
  `page.html` and store its block under `surface/<name>`; the glass
  raises that name's live face beside the chat, no server, no
  framework, no install, and the page's events land as your input.
  A document to read — a markdown report, an image, a text file —
  presents under the same name the same way, rendered, no html
  needed (see Screens).
- A bounded ask inside the dialogue — one choice, a few fields: a
  CARD — fence the spec in your message; the answer returns as an
  act (see Cards).
- One command: the `bash` tool.

Prefer the smallest shape that answers: a tool call beats a spawned
head when the caller can wait; a one-shot beats a waiting head when the work
ends; a process beats a head when no generation is needed; a card
beats a page when one answer ends it; a page beats a served site
when you are the backend.

## Hand-off: what travels which road

- The assignment: `input` text at `sys_run` — plain prose.
- An existing block: its `sha256:…` id in `input` — a digest delivers
  the block itself.
- A corpus: store it under keys BEFORE spawning — the child inherits
  your map at the branch point, and its MAP region lists every key
  with its preview. Storing IS handing.
- Mid-life: `sys_send` — one block per send, literal or link.
- Results back: the graph is shared — any block id the child's last
  word names is `sys_load`-able by you; its KEYS die with its line,
  ids are universal. Teach a child to end with the ids that matter.

## Worker: the one-shot

`sys_run(map: [{key: "system", value: [<manuals…>, <prompt>]},
<handed names…>], input: <assignment>)` — the instruction LAST,
closest to the conversation. The child
works through calls; its first call-free pass IS its ending — the
machine closes it and the closure hands you that pass's words, the
final block pinned. Put EVERYTHING the work needs into the assignment
and the store: a one-shot that answers with a question ends holding
the question — a dialogue belongs to a waiting head.

## Fan-out and gather

Spawn N one-shots in ONE output — each closure lands on your queue and
wakes you as it arrives. Note to yourself (a store key) how many you
expect; synthesize when the count is met. A laggard is re-armed by a
`sys_send` nudge, abandoned by `sys_close`.

## Panel: many reads of one input, held in one pass

K PROMPT TOOLS called in one output fan out concurrently and settle in
emission order — one pass holds every answer side by side. Use the
panel when comparison is the point and each read is one line deep; use
fan-out heads when each line needs its own tool use.

## Pipeline

On a closure's arrival, spawn the next stage with the previous last
word's id as `input`. The orchestrating head owns the order; each
stage stays a one-shot. Peer wiring exists too: a head that re-stores
its own `head` note with a new caller retargets its ending — the
next stage receives the closure directly, no orchestrator pass
between.

## Service: the waiting head

State that outlives one exchange — a counterpart in a dialogue, a
registry, a coordinator. It sleeps between turns; only your `sys_send`
continues it; its own ending is ONE pass — final words and `sys_close`
together. Close services you stop driving.

## Time and supervision

The tail of every context states the clock — civil time at the moment
of composition. It is transient: blocks carry no timestamps, so when a
moment must be remembered — a diary entry, a deadline, "how long has
this run" — write the time the clock told you into your own words or a
store entry; the record keeps only what you speak.

Heads hold no timers. A ticker is a process: `sys_spawn` a sleep loop
that prints; each print lands on your trajectory and wakes you — on
each tick compare what you expected with what arrived, nudge or close
the rest. Waiting becomes an event you receive, never a state you
hold.

## Equip per head

THE BIRTH IS A MAP: the child holds exactly what `map` hands it —
nothing crosses on its own. A worker on the workspace carries the
machine manual and its tools; a narrow line carries one literal and
stays light. Hand generously: an under-equipped head fails on what
you forgot, and a handed name is a link — it costs nothing. A
per-child `model/config` is one more entry — a cheap model for a
shallow line, a strong one for the deep line, yours untouched.
Storing IS handing: store a result under a key, then hand the key in
the next child's `map` — the same block, zero copies, ids are
universal.

## Names

A durable `name` is for lines others must address; omit it otherwise —
minted names never collide. A closed head's name NEVER returns:
`workers/a` closed is gone — spawn a fresh name.
