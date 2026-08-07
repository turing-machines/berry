# 09 — Nanopass: many tiny passes, each with its own checked shape

**Berry status: CANDIDATE.** The ACI codec (`core/aci/`) is a front end —
a pretty-printer, a recovering parser, and a diagnostics engine — and it is
carved by *plane* (perception / comprehension / articulation), not by
*pass*. Nanopass is the other axis, and the two compose.

## The idea

Sarkar, Waddell & Dybvig (2004), then Keep & Dybvig for a commercial
compiler (ICFP 2013): instead of a few large passes that each do many
things, write **many small passes**, each doing exactly one transformation,
each with a **formally defined input and output language**. The Chez
Scheme rewrite had ~50 passes and produced *better* code than the
hand-tuned monolith it replaced (15–26% on benchmarks).

The counter-intuitive result is that many passes are *cheaper to maintain*
and not meaningfully slower, because each pass is small enough to hold
whole and its input shape is checked.

## Tree

```
09-nanopass/
  passes.js      a pass registry: each pass declares in-shape and out-shape
  passes.test.js witnesses: shape checking, one-pass-one-job, isolation of a bug
```

## Why it matters for a language computer

The path from "the tape" to "the bytes a provider sees" is a compiler:

```
tape blocks
  → window walk (which messages stand)
  → freshness/staleness filter
  → quote rendering
  → focus admission (which data bytes ride along)
  → byte-budget clipping
  → boundary redaction
  → provider dialect rendering
```

That is seven transformations. Today several of them live inside one
`window.ts` walk, which is why the perception plane is the hardest part of
the machine to review. As nanopasses, each becomes independently testable
and — the real payoff — **independently falsifiable**: when a tape shows a
bad context, you can bisect *which pass* produced it instead of reading one
long function with the failure in mind.

## The rules that make it work (and the one that kills it)

1. **One pass, one job.** If the name needs "and", split it.
2. **Every pass declares its shapes.** In JS this is a predicate, not a
   type — but it must *fail*, not warn.
3. **Passes are ordered data, not calls.** The pipeline is a list you can
   print, slice, and bisect.
4. **Never let a pass reach two steps ahead.** The moment a pass knows what
   the next-but-one pass wants, the shapes are fiction and you are back to
   a monolith with extra ceremony.

## Trade-offs

| Buys | Costs |
|---|---|
| Each transformation is reviewable alone | More files, more names, more shapes to write down |
| Bisecting a bad output is mechanical | Intermediate allocation (usually irrelevant, sometimes not) |
| New requirements land as a new pass, not an edit | Over-splitting turns the pipeline itself into the complexity |

## Verdict for berry

Worth it for **one** subsystem: the context composer. Not worth it for the
gestures (they are already one-job each) and not for the mechanics (their
complexity is reactive, not transformational). Cost of adoption is one
file plus shape predicates; the win is that the hardest-to-review organ in
the machine becomes a printable list.
