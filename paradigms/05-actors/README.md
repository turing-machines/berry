# 05 — Actors, mailboxes, supervision trees

**Berry status: PARTLY.** Lines are actors: isolated state, contact only
by blocks landing on the line, one turn at a time, addressable by name.
What is missing is the *supervision half* — a parent that decides what
happens when a child dies, and a restart strategy with a name.

## The idea

An actor has: private state nobody else can touch, a mailbox, and an
address. On a message it may (1) change its own state, (2) send messages,
(3) create more actors. That is all. No shared memory, no locks — the
mailbox *is* the synchronization.

Then Erlang's addition, which is the part that matters for reliability:
**let it crash**. Do not defensively guard against every failure inside
the worker; let the worker die, and put the recovery decision in a
**supervisor** — a parent whose only job is a restart strategy.

OTP's three strategies (still the canonical vocabulary):

| Strategy | On a child's death |
|---|---|
| `one-for-one` | restart only that child |
| `one-for-all` | restart every sibling too (they share invariants) |
| `rest-for-one` | restart it and everyone started after it (they depend on it) |

## Tree

```
05-actors/
  actor.js       mailbox + single-consumer loop + address table
  supervisor.js  the three OTP strategies + restart intensity ("give up")
  actor.test.js  witnesses: isolation, ordering, crash-and-restart, escalation
```

## The three properties worth stealing

1. **One message at a time.** An actor's handler is never re-entered
   concurrently, so its state needs no locks. Berry gets this from the
   turn: a line's turns run strictly after everything that line queued.
2. **Restart intensity.** A supervisor that restarts forever hides a
   permanent fault as a busy loop. OTP's answer: *N restarts within T
   seconds, then escalate to my own parent*. Berry has the shape already
   in a different organ — the re-wake backoff doubles while the weather
   lasts and resets on the first clean drain — but not for deaths.
3. **Death is information.** The exit reason travels to the parent. A
   silent death is the single most expensive failure mode in an agent
   system, because the caller waits on a line that will never speak.

## What adopting the missing half would change in berry

Today `sys_spawn` births a line and the spawner may name a `proof` — the
finish check. There is no *restart* concept: a dead line is dead, and
whoever cared must notice and respawn by hand.

A supervision layer would be **userland, not core** — and that is the
right place for it, because "what to do about a death" is policy:

- a supervisor agent holds a cell listing its children and their strategy,
- it subscribes to their exits (deliveries already arrive as mail),
- on an exit it re-spawns from the same address — which works precisely
  because a closed line's name re-binds as its next incarnation.

No new primitive needed. That is the check that the waist was drawn
correctly: a real reliability feature composes out of the existing seven.

## Trade-offs

| Buys | Costs |
|---|---|
| Failure isolation; no locks | Message ordering across actors is a design problem |
| Restart as a first-class concept | State loss on restart must be explicit |
| Natural distribution boundary | Debugging is by trace, not by stack |
