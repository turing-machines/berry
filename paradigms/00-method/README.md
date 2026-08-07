# 00 — Method: how to choose a paradigm

Most architecture disagreements are two people answering different
questions with the same vocabulary. This note fixes the questions first.

## The five questions that actually select a paradigm

1. **What is the truth?** A log, a table, a graph, or the current values of
   some objects? Everything else follows from this. If the truth is a log,
   event sourcing is not a choice — it is a description of what you have.
2. **What may change under you?** The things that change on a *different
   clock* than your core (providers, wire formats, disks, model families)
   must sit behind ports. Parnas' rule: a module hides one decision *likely
   to change*.
3. **Who is allowed to know what?** Authority and knowledge are the same
   question. If a callee can reach ambient power, no amount of layering
   makes the system analyzable.
4. **What is the unit of failure?** A function that throws, a process that
   crashes, a line that dies. Supervision only makes sense once this is a
   named entity with an owner.
5. **What must be reproducible?** If a bug must be replayable from a seed,
   determinism stops being a testing tactic and becomes an architectural
   constraint on the whole core (one clock, no ambient randomness, no
   unordered iteration at decision points).

## The admission test (the one that keeps a core small)

Liedtke's µ-kernel criterion, generalized:

> A concept is tolerated inside the core **only if moving it outside would
> prevent the system's required functionality.**

Berry states its own, stricter variant in `docs/concept.md`:

> A systool is justified only if **no model could implement it**.

Both are the same shape: an admission test that can *reject*. An
architecture whose admission test cannot reject anything is decoration.

Write your admission test down before the first module. If you cannot state
one sentence that would exclude a plausible feature, you do not have an
architecture yet — you have a preference.

## The decision table

| If the question is… | The paradigm that answers it | The one that does not |
|---|---|---|
| "Where does state come from?" | 01 event sourcing | hexagonal (it is silent on state) |
| "How do I swap Postgres for a file?" | 02 hexagonal | event sourcing (orthogonal) |
| "Why is this function untestable?" | 03 functional core | microkernel (wrong scale) |
| "What belongs in the kernel?" | 04 microkernel / narrow waist | statecharts |
| "How does the system survive a crash?" | 05 actors + supervision | functional core |
| "How do I stop a plugin reading my secrets?" | 06 capabilities | layering of any kind |
| "How do I refer to a thing that never changes?" | 07 content addressing | naming conventions |
| "Why does every feature touch every file?" | 08 relational core | more layers |
| "Why is this transformer unreviewable?" | 09 nanopass | OOP refactoring |
| "Why does this lifecycle have 40 booleans?" | 10 statecharts | more unit tests |
| "Why can't I reproduce this bug?" | 11 deterministic simulation | more logging |

## Composition: they are not alternatives

The common mistake is treating this list as a menu of one. In practice the
strong systems stack them, and each stacks *orthogonally*:

```
              content addressing (07)   ← identity of everything below
                        │
  event sourcing (01) ──┼── the truth is an append-only log
                        │
  functional core (03) ─┴── fold/projections are pure functions of the log
                        │
  hexagonal (02) ───────┴── the log's storage, clocks, wires are ports
                        │
  microkernel (04) ─────┴── only ops nothing above could implement stay in
                        │
  capabilities (06) ────┴── every op is reached through a handed reference
                        │
  actors (05) ──────────┴── the live entities that issue ops have mailboxes
                        │
  statecharts (10) ─────┴── each actor's lifecycle is a drawn chart
                        │
  nanopass (09) ────────┴── the codec at the rim is a chain of small passes
                        │
  DST (11) ─────────────┴── the whole stack runs on one seed, replayable
```

Berry is exactly this stack, minus 08/09/10/11.

## The failure modes

- **Paradigm as branding.** Renaming folders to `domain/`, `application/`,
  `infrastructure/` without a *checkable* import rule buys nothing. The
  test: can a script fail the build on a wrong edge? (`scripts/arch.ts` is
  what that looks like.)
- **Speculative generality (Fowler).** An abstraction before the third
  concrete use. The rule of three is not a style preference; it is a bet
  about which axis of change is real, and before three uses you are
  guessing.
- **The wrong abstraction.** Duplication is far cheaper than the wrong
  abstraction (Metz). Two things that *look* alike are not one thing.
- **Convention where the compiler could speak.** If a rule can be a type or
  a wall, it must not be a comment. Berry's registers are `readonly` to
  every holder for exactly this reason.
- **Layer without a secret.** If you cannot say in one sentence what a
  module *hides*, it is a namespace, not a module.

## The check that makes any of this real

Every paradigm here is enforceable. Pick the enforcement before the
structure:

| Paradigm | Its wall |
|---|---|
| hexagonal / layering | an import-direction linter that fails CI |
| functional core | the core imports nothing from `node:` |
| microkernel | a counted, named list of primitives + an admission test in the docs |
| capabilities | no module-level singletons; everything arrives as an argument |
| content addressing | the address is *computed*, never assigned |
| event sourcing | every view is rebuildable from the log by a function that exists in code |
| statecharts | unreachable/undrawn transitions are a runtime fault |
| DST | the test harness owns time, randomness, and scheduling |
