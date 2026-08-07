# Paradigms — a design catalogue for building a language computer from scratch

A working catalogue of the architectural paradigms that fit a machine like
this one: an append-only record, content-addressed blocks, live lines with
mailboxes, a tiny privileged instruction set, and a stochastic processor in
the middle. Each entry is a **runnable Node.js miniature** plus a design
note: where it came from, what it buys, what it costs, and — the part that
matters here — **what berry already is, and where the paradigm is still an
open candidate.**

Nothing here is imported by the machine. This tree is a design workbench:
read it, steal from it, or throw it away. It is deliberately outside every
scanner (`scripts/arch.ts` walks `.ts/.tsx/.mjs`; `tsconfig.json` includes
named trees; `tests/hygiene.ts` scans a fixed list) — plain `.js` under
`paradigms/` is invisible to all three.

## Run it

```sh
node --test "paradigms/**/*.test.js"       # every miniature's witnesses (105 of them)
node paradigms/01-event-sourcing/demo.js   # any demo standalone
node paradigms/04-microkernel/userland.js  # a tool built at runtime from the waist
node paradigms/02-hexagonal/wiring.js      # the same core, in a sealed universe
```

Node 24+, ESM (`"type": "module"` is already set at the repo root). Zero
dependencies — `node:test`, `node:assert/strict`, `node:crypto` only.

## The catalogue

| # | Paradigm | The one idea | Berry today |
|---|---|---|---|
| [01](01-event-sourcing/) | Event sourcing / log-as-truth | State is a fold over an immutable log; every view is a projection | **IS** — the tape |
| [02](02-hexagonal/) | Hexagonal (ports & adapters) | The core names its needs as ports; the platform lives in adapters | **IS** — `core/ports.ts` + `adapters/` |
| [03](03-functional-core/) | Functional core, imperative shell | Pure decisions inside, effects at the rim | **IS** — `image.ts` pure, `machine.ts` the shell |
| [04](04-microkernel/) | Microkernel + narrow waist | A concept lives inside only if moving it out breaks required function | **IS** — the seven systools |
| [05](05-actors/) | Actors + supervision trees | Isolated state, mailbox-only contact, let it crash, a parent decides | **PARTLY** — lines have mailboxes; no restart strategy |
| [06](06-capabilities/) | Object capabilities | Authority is an unforgeable reference; no ambient power | **IS** — grants ("you can only hand what you hold") |
| [07](07-content-addressed/) | Content-addressed code & data | Identity is the hash of content; names are a separate, mutable layer | **IS** — blocks, blobs, `sys_ref` |
| [08](08-relational-core/) | Functional-relational (Out of the Tar Pit) | Essential state as relations, everything else derived | **CANDIDATE** — registers are ad-hoc maps |
| [09](09-nanopass/) | Nanopass pipeline | Many tiny passes, each with its own checked intermediate shape | **CANDIDATE** — the ACI codec is one wide pass |
| [10](10-statecharts/) | Statecharts (Harel) | Hierarchy + parallel regions kill combinatorial state explosion | **CANDIDATE** — line lifecycle is implicit |
| [11](11-deterministic-simulation/) | Deterministic simulation testing | One seed, one clock, one thread — the whole universe replayable | **CANDIDATE** — witnesses are scripted, not simulated |

Cross-cutting:

- [00-method/](00-method/) — how to *choose*: the admission tests, the
  decision table, and the failure modes of picking wrong.
- [notation/](notation/) — the same subsystem written four ways: classical
  OOP, functional/pipeline, data-oriented, and closure-object; plus error
  discipline (`throw` vs `Result`), JSDoc typing without TypeScript, and
  the comment law this repo actually uses.
- [notation/reference/](notation/reference/) — the encyclopedia: one large
  runnable file per style, every construct the language has, numbered and
  self-demonstrating (`01` OOP, `02` functional, `03` procedural, `04`
  data-oriented, `05` async, `06` metaprogramming, `07` modules, `08`
  JSDoc types, `09` naming & comments).
- [trees/](trees/) — seven full project-tree layouts with the rule that
  makes each one hold, and the machine-checkable wall for each.

## How to read this

Three passes, in this order:

1. **00-method** — the questions that select a paradigm. Most architecture
   arguments are people answering different questions with the same words.
2. The **IS** entries (01, 02, 03, 04, 06, 07) — these are not aspiration;
   they are already load-bearing in `core/`. Read them to see the paradigm
   in its pure form, then read the real file the note points at. The gap
   between the miniature and the real file is where the essential
   complexity of this machine actually lives.
3. The **CANDIDATE** entries (08, 09, 10, 11) — each note ends with a
   concrete "what adopting it would change here, and what it would cost".

## The one law across all of them

Every paradigm in this catalogue is a way of deciding **what may know
what**. Event sourcing says derived state may not know how it was derived
twice. Hexagonal says the core may not know the platform. Capabilities say
a callee may not know more than it was handed. Nanopass says a pass may not
know the shape two steps ahead. Statecharts say a state may not know a
transition that is not drawn.

If a proposal does not restrict knowledge, it is a library, not an
architecture.

## Sources

- [Hourglass model / narrow waist](https://en.wikipedia.org/wiki/Hourglass_model) and [The Internet Was Designed With a Narrow Waist](https://www.oilshell.org/blog/2022/02/diagrams.html)
- [Out of the Tar Pit — summary](https://blog.acolyer.org/2015/03/20/out-of-the-tar-pit/)
- [Functional Core, Imperative Shell](https://medium.com/@allousas/building-modern-architectures-functional-core-imperative-shell-revamp-0bb5ae62b589) and [hexagonal vs FCIS](http://martinsson-johan.blogspot.com/2021/01/hexagonal-architecture-vs-functional.html)
- [Endo & Hardened JavaScript (SES) guide](https://github.com/endojs/endo/blob/master/packages/ses/docs/guide.md), [hardenedjs.org](https://hardenedjs.org/)
- [Unison — the big idea](https://www.unison-lang.org/docs/the-big-idea/)
- [Supervision trees](https://docs.ergo.services/basics/supervision-tree), [actor-based concurrency](https://berb.github.io/diploma-thesis/original/054_actors.html)
- [A Nanopass Framework for Commercial Compiler Development (ICFP'13)](https://www.cs.tufts.edu/comp/150FP/archive/icfp13.pdf)
- [XState / statecharts](https://github.com/statelyai/xstate), [statecharts.dev](https://statecharts.dev/resources.html)
- [Deterministic simulation testing primer](https://notes.eatonphil.com/2024-08-20-deterministic-simulation-testing.html), [Antithesis docs](https://antithesis.com/docs/resources/deterministic_simulation_testing/)
- [Property-based testing with fast-check](https://www.innoq.com/en/articles/2023/04/testing-fast-check/)
- [Node.js best practices](https://github.com/goldbergyoni/nodebestpractices), [Node.js testing best practices](https://github.com/goldbergyoni/nodejs-testing-best-practices)
