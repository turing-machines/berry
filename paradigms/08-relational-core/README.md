# 08 — Functional-relational programming (Out of the Tar Pit)

**Berry status: CANDIDATE.** The registers (`heads`, `coverage`, `leash`)
are three hand-maintained `Map`s with hand-written consistency rules. This
paradigm says: make them *relations*, derive everything derivable, and let
the constraints be declarations instead of scattered guards.

## The idea (Moseley & Marks, 2006)

Complexity is the root cause of most software trouble, and most complexity
is **accidental** — not demanded by the problem, but introduced by us,
mostly through *state* and *control flow*. The proposed architecture:

```
essential state    relations. The minimum that cannot be derived.
essential logic    derived relations (views) + integrity constraints + pure functions
accidental         performance choices only: indexes, caches, materialization
feeders/observers  the impure rim that turns input into relational assignment
```

The discipline that carries the whole paper: **if it can be derived, it is
not state.** Anything you can compute from something else must be a view,
not a variable — because two variables that must agree is a bug waiting
for a busy afternoon.

## Tree

```
08-relational-core/
  relations.js    a tiny relational engine: relation, view, constraint, transact
  relations.test.js  witnesses: derivation, constraint refusal, no-derived-state
```

## What it would look like here

Berry's line state, stated relationally:

```
lines(name, birth_site, kind)              essential
blocks(hash, type, by, parent, seq)        essential  (the tape)
heads(name, hash)                          DERIVED — the newest block by `name`
coverage(name, hash)                       essential (a turn's own judgement)
leash(name, pid)                           essential (an OS fact)

stepped(name)   := lines ⋈ cells where key like 'system/%'    DERIVED
alive(name)     := heads(name, _) and not closed(name)        DERIVED
closed(name)    := blocks where type='ref' and payload.name = by
```

Two of the three registers turn out to be **derived**, and `heads` is the
one that is *cached for speed* — which is exactly the paper's "accidental
state and control": legitimate, but declared as an optimization with a
rebuild procedure, not as truth.

That reframing has a concrete payoff: today `.regs` is a sidecar that can
in principle disagree with the tape. Under FRP it *cannot*, because the
rebuild is the definition and the sidecar is a cache with a name.

## The constraint half

Integrity constraints are declarations, checked at transaction boundaries:

- a name is never both a live head and a durable content name,
- a leash exists only for a line with a birth site,
- coverage never points past the line's own tip.

Today each of these lives as a guard inside whichever gesture might break
it (and one of them, as the audit found, lives in only two of three
gestures). As declarations they are checked *once, everywhere*.

## Trade-offs

| Buys | Costs |
|---|---|
| Derived state cannot diverge — it does not exist | A query engine is real work, and it is in your hot path |
| Constraints are one declaration, not N guards | Relational thinking is unfamiliar to most contributors |
| Optimizations are explicit and removable | Over-applied, it turns a tiny core into a database |

## Verdict for berry

Adopt the *discipline*, not the machinery. Concretely: (1) write down which
registers are derived and which are essential, (2) give every cached
register a `rebuild(tape)` that exists in code and is checked by a witness,
(3) move the cross-namespace constraints from three gestures into one
predicate both call. That is most of the value for none of the cost.
