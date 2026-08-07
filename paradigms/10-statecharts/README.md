# 10 — Statecharts (Harel, 1987)

**Berry status: CANDIDATE.** A line's lifecycle — idle / waiting on mail /
stepping / running a sync call / detached / closing behind its mailbox /
closed — is real, and it is currently *implied* by a set of registers and
predicates rather than *drawn*.

## The idea

A flat finite state machine explodes: N independent concerns with M states
each need M^N states. Harel's answer, in three constructs:

1. **Hierarchy (XOR states).** A state may contain a machine. A transition
   drawn on the parent applies to every child — one arrow instead of ten.
2. **Orthogonal regions (AND states).** Independent concerns run in
   parallel *inside* one state, so they multiply in the model rather than
   in your enumeration.
3. **History.** Re-entering a composite state can resume where it was.

Plus guards, entry/exit actions, and — the modern addition — the
statechart as an **actor** that communicates by events (XState's model).

## Tree

```
10-statecharts/
  chart.js       a tiny interpreter: hierarchy, parallel regions, guards, actions
  chart.test.js  witnesses: bubbling, orthogonality, refusal of undrawn transitions
```

## The property that pays for itself

> An event that is not drawn in the current state is a **fault**, not a
> no-op.

That single rule catches the entire class of "it silently did nothing"
bugs, which in an agent system is the most expensive class there is,
because the caller waits forever on something that already decided not to
happen. The miniature implements exactly this: `send()` on an undrawn
event throws with the drawn alternatives named.

## Berry's lifecycle, drawn

```
line
├── unborn
├── live                            (parallel regions)
│   ├── attention:  waiting ──mail──▶ stepping ──drained──▶ waiting
│   ├── work:       idle ──call──▶ syncing ──budget──▶ detached
│   └── obligation: free ──spawn──▶ leashed ──exit──▶ free
└── closing ──mailbox drained──▶ closed
```

Reading it drawn makes two things obvious that are hard to see in code:

- the three regions really are orthogonal (an attention transition never
  needs to know the work region's state) — which is a *design claim*,
  worth stating and testing;
- `closing` is a real state with its own rule ("closes behind its
  mailbox"), not a flag on `closed`.

## Trade-offs

| Buys | Costs |
|---|---|
| No combinatorial explosion of booleans | The chart is a second artifact that must not drift |
| Undrawn transitions become loud faults | Over-modeling: not every object has a lifecycle |
| The lifecycle is reviewable by a non-author | Interpreters are easy to write and hard to make fast |

## Verdict for berry

Do **not** adopt an engine. Adopt the *fault*: make every lifecycle
transition go through one function that refuses an undrawn one and names
the lawful set. That is ~30 lines and buys most of the value; the drawing
can live in `docs/` as prose plus the same table.

The one place a real chart would earn its keep is the **urgency ladder**
(queue / cut / stale / abort), which is already a four-rung table with a
"judged by" column — that is a statechart written in Markdown.
