# 01 — Event sourcing / log-as-truth

**Berry status: IS.** The tape (`core/tape.ts`) is the log; the image
(`core/image.ts`) is a projection folded from it; the registers are a
rebuildable sidecar.

## The idea

State is not stored. State is **derived**: `state = fold(reduce, log)`.
The only durable thing is an ordered, append-only sequence of facts that
already happened. Every query answers from a *projection* — a materialized
view that a mechanical procedure can rebuild from the log at any time.

Two rules make it real, and nothing else does:

1. **Nothing mutates the log.** A correction is a new fact, never an edit.
2. **Every view is rebuildable.** If a view can only be maintained
   incrementally — if there is no `rebuild(log)` in the code — it is not a
   projection, it is a second source of truth, and it will diverge.

## Tree

```
01-event-sourcing/
  log.js           the append-only record + content addressing of entries
  projections.js   pure folds: state from the log, nothing else
  demo.js          a runnable session: append, project, rebuild, prove equal
  log.test.js      witnesses: append-only, rebuild-equals-incremental
```

## Where the design pressure actually is

Not in appending — in **the reader**. Once the log is truth, every feature
is a question about *which walk of the log answers it*:

- newest-first to a floor (a window),
- first-parent only (a trajectory, ignoring merged-in branches),
- everything since a marker (unseen mail).

Berry has exactly three such walks and names them (`trajectory`, `unseen`,
`window`). The discipline that keeps it alive: **one walk per question, and
a second walk answering the same question is a bug in waiting** — the
comment on `unseen()` in `core/image.ts` records what happened when a
second walk grew for the same question.

## Trade-offs

| Buys | Costs |
|---|---|
| Perfect audit: every state has a cause on the record | Every read is a fold — you pay in CPU or in cache |
| Time travel and replay for free | Schema change means *reader* charity, not migration |
| Debugging by re-running history | Deleting is architecturally hard (GDPR, secrets) |
| Concurrency by append, not by lock | Snapshot/compaction becomes a real subsystem |

The deletion problem is the one that bites. Berry's answer is worth
copying: a secret's *value* never lands — only a counting mark does, and
the mark is evidence, never a placeholder (`sys_set("secret/…")`). The rule
generalizes: **decide at the boundary what may never enter the log**,
because after it enters, only projection-time redaction remains.

## If you were starting berry over

Keep this. But steal one thing from Datomic: make the *fact* — not the
block — the unit, so a fold never needs to know block types. Berry's block
payloads are typed (`set`, `ref`, `data`, `user`, `assistant`, `call`,
`result`) and the fold switches on the key prefix. That is a small, honest
amount of accidental complexity; a fact-shaped log would trade it for a
larger indexing layer. Not obviously worth it — noted, not recommended.
