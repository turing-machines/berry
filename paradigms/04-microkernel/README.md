# 04 — Microkernel + narrow waist

**Berry status: IS.** Seven systools, an explicit admission test, and
everything else built above them as content on the tape.

Two ideas that answer the same question from opposite ends:

- **Liedtke's µ-kernel criterion**: a concept belongs inside the kernel
  only if moving it outside would *prevent the system's required
  functionality*. Not "it is faster inside". Not "it is convenient".
- **The hourglass / narrow waist**: one small, stable spanning layer sits
  between many technologies below and many applications above. IP, UTF-8,
  JSON, the POSIX syscall table. The waist is narrow *on purpose*, because
  everything above and below depends on its stability.

Together they give the two rules of a frozen core: **admission is a test
that can reject**, and **the waist is counted**.

## Tree

```
04-microkernel/
  kernel.js     the state nobody above may touch + the counted primitive set
  syscalls.js   the waist: 5 primitives, each with its admission answer
  userland.js   everything else — built FROM the waist, at runtime, as data
  kernel.test.js the admission witness + the "userland can build a tool" proof
```

## The admission test, written down

Berry's version (from `docs/concept.md`):

> Operations no model can perform for itself: their effects are on the
> tape, the refs, the image, or the initiation of steps. […] a systool is
> justified only if **no model could implement it**.

Notice that it is *falsifiable*. For every candidate you can ask: could a
sufficiently clever agent, holding only the existing primitives plus a
shell, implement this? If yes — it goes above the waist. Search is the
canonical example: it is *not* a primitive here, because a model plus a
peripheral can build it (and does, in `indexer/` + a seed instrument).

## Counting the waist

A waist you cannot count is not a waist. The miniature states its count in
the module doc and pins it with a witness:

```js
assert.equal(Object.keys(SYSCALLS).length, 5, 'the waist is counted — a sixth needs an admission answer')
```

This is not ceremony. It converts "should this be a primitive?" from a
taste argument into a review event: the test fails, and someone must write
the sentence that admits the new one.

Berry does the same for the *dependency* waist too — `core/systools.ts`
declares its `Sys` type with a comment reading "COUNTED: fourteen members.
Every addition must name the gesture that cannot act without it."

## Trade-offs

| Buys | Costs |
|---|---|
| A core you can freeze and build on | Every convenience becomes a userland construction |
| Security/analysis over a small surface | Performance: crossing the waist has a price |
| Extensions can never break the kernel | Fusion pressure: two primitives that always co-occur |

**The fusion exception, stated honestly.** Sometimes two primitives must be
one because splitting them opens a race or loses provenance — berry's
`sys_spawn` fuses ingest + name + equip + route because assembling them by
timing lost the grant (four births in a row born "with no tools"). The
rule that keeps this from becoming an excuse: *fusion is lawful exactly
where decomposition opens a race or loses provenance, and the tape that
proved it must be cited at the fusion.*

## The shape to copy

```
kernel      the only mutable state; primitives; no policy
   ↑
waist       N counted operations, each with an admission answer
   ↑
userland    everything else — and it is DATA, not code, so it can be
            revised at runtime without touching the kernel
```

The last line is the one people skip. If your "plugins" are npm packages,
extension requires a deploy. If they are data the kernel interprets,
extension is a write — and *creation becomes installation*.
