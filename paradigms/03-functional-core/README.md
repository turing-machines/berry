# 03 — Functional core, imperative shell

**Berry status: IS.** `core/image.ts` is pure projection over a tape
reader; `core/machine.ts` is the shell that decides *when* to fold and
what to do with the result.

Gary Bernhardt's framing (Boundaries, 2012): put all the **decisions** in
pure functions, and all the **effects** in a thin, dumb shell that does no
deciding. The core has many paths and no dependencies; the shell has many
dependencies and almost no paths.

## Why it is not the same as hexagonal

Hexagonal is about *direction of knowledge* (the core must not name the
platform). FCIS is about *purity* (the core must not perform). You can have
one without the other — a hexagonal core that mutates a cache is still
hexagonal, and still untestable-in-the-large. Stack them: ports keep the
platform out, purity keeps the effects out.

The practical difference shows up in test count. With ports alone you write
integration tests with fakes. With a functional core you write *tables* —
input state, input event, expected next state — and the fakes disappear.

## Tree

```
03-functional-core/
  core.js       pure: decide(state, event) -> [state, effects]; no I/O, no clock
  shell.js      impure: runs effects, feeds results back as events
  core.test.js  a decision table — no mocks anywhere
```

## The shape that makes it work

The core returns **effects as data**, never as calls:

```js
decide(state, event) // → { state, effects: [{ kind: 'write', to, bytes }] }
```

That one move is the whole paradigm. The core says *what should happen*;
the shell performs it and folds the outcome back in as another event. It
gives you, for free:

- exhaustive testing without mocks (assert on the effect list),
- replay (feed the recorded events back through `decide`),
- a natural audit log (the effect list *is* the log),
- the option to run the same core in a simulator (see 11).

## Trade-offs

| Buys | Costs |
|---|---|
| Tests without mocks; decisions are data | One more indirection: effects are described, then run |
| Replay and simulation come free | Streaming/backpressure is awkward as data |
| Easy to reason about concurrency | Tempting to build a mini-interpreter — watch the scope |

## Where berry deviates, deliberately

Berry's systool gestures return their acknowledgement *as a string built
inside the gesture*, interpolating the state they just changed. That is not
pure — and the reason is stated in `docs/aci.md`: an ack is the gesture's
return value, and "extracting every model-facing string would cut through
an organ, not at a joint." Purity is a tool for reviewability, not a
religion; when the pure split would separate a decision from the words that
explain it, the words lose. Worth knowing which of your impurities are
paid for on purpose.
