# 11 — Deterministic simulation testing (DST)

**Berry status: CANDIDATE.** The witness suites are *scripted* — a fixed
model script, a fixed sequence of events. That catches the bug you already
understood. DST catches the one you did not.

## The idea

FoundationDB's technique, now carried by TigerBeetle, WarpStream,
Antithesis and others: run the **entire system inside a simulator** that
owns time, randomness, scheduling, and I/O. Feed it entropy from a single
seed, so the run looks random but replays exactly. Then inject faults —
delays, reorderings, crashes, partial writes — and check invariants after
every step.

Two properties do all the work:

1. **Reproducibility.** A failure is a seed. You re-run the seed and get
   the identical failure, every time, with a debugger attached.
2. **Time dilation.** Simulated time moves as fast as the CPU allows.
   TigerBeetle reports ~3.3 seconds of simulation ≈ 39 minutes of
   real-world testing.

The architectural consequence is the one that matters here: **determinism
is not a testing tactic, it is a constraint on the core.** A single-threaded
core, no ambient clock, no ambient randomness, no unordered iteration at
decision points — the same discipline that a functional core (03) and
ports (02) already impose. That is why DST is last in this catalogue: it
is the payoff for the other three, not an independent choice.

## Tree

```
11-deterministic-simulation/
  sim.js       seeded RNG, virtual clock, cooperative scheduler, fault injection
  sim.test.js  witnesses: same seed = same history; an invariant found by search
```

## The four things the simulator must own

| Owned | Why |
|---|---|
| **Randomness** | a seeded PRNG; `Math.random()` anywhere in the core kills replay |
| **Time** | a virtual clock that jumps to the next scheduled event, no sleeping |
| **Scheduling** | a single-threaded, deterministically ordered task queue |
| **I/O and faults** | every port is a fake that can be told to be slow, fail, or reorder |

The fifth, often forgotten: **iteration order**. `Map`/`Set` in JS preserve
insertion order (safe); plain object key order is *mostly* insertion order
but not for integer-like keys (unsafe). Any decision taken while walking a
collection must walk a deterministic one.

## The invariant checker is the point

A simulator without invariants is a fuzzer that only finds crashes. The
value comes from checking, after every step, the properties that must
always hold. For berry those would read:

- a line with a leash has a birth site on the tape,
- coverage never points past its line's own tip,
- a closed line receives no further blocks,
- every spawned run is either live, exited-and-delivered, or on the record
  as killed — never simply gone,
- the total of "mail delivered" equals "mail landed" minus "mail unread".

Each is one line of code in a simulator and unwritable in a scripted test,
because a scripted test already knows what happened.

## What adopting it would cost here

Berry already has the hard half: ports for the clock, the peripheral, the
model, blob storage, and `defer`. What is missing:

1. a seeded RNG passed as a port (nothing in the core may reach `Math.random`),
2. a virtual clock adapter and a `defer` adapter driven by it,
3. a fault-injecting peripheral (delay, fail, truncate, reorder),
4. an invariant list checked after each step,
5. a seed printed on every failure.

Estimate: one adapter file, one harness, and the invariant list — small,
because the architecture already forbids the things that would make it
impossible. That is the real message of DST: *you cannot bolt it on, and if
your architecture is right you barely have to.*

## Trade-offs

| Buys | Costs |
|---|---|
| Reproducible failures from a seed | The core must be single-threaded and pure at decision points |
| Rare interleavings found in seconds | Real-world faults you did not model stay invisible |
| Confidence that scales with CPU | Simulation drift: fakes must stay faithful to the real adapters |
