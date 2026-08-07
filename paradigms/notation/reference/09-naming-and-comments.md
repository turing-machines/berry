# 09 — Naming, file layout, and the comment law

The part of notation that no linter enforces and every reader depends on.
Nothing here is style preference dressed up as principle: each rule below
has a failure it prevents, and the failure is named.

---

## 1. Naming

### Name by what it hides, never by what it is made of

| Instead of | Write | Because |
|---|---|---|
| `utils/`, `helpers/`, `common/` | `aci/`, `tape.ts`, `budgets.ts` | a name that admits no rule attracts everything |
| `Manager`, `Handler`, `Service`, `Processor` | `Supervisor`, `Composer`, `Resolver`, `Redactor` | the vague suffixes are placeholders someone forgot to replace |
| `data`, `info`, `item`, `obj` | `block`, `cell`, `entry`, `frame` | a domain word carries a law; `data` carries none |
| `flag`, `tmp`, `res` | `covered`, `pending`, `page` | the name should survive being read out loud in a bug report |

The test: **can the name appear in a sentence about the problem?** "The
resolver returned nothing for that address" is a sentence. "The util
returned nothing" is not.

### One concept, one word — everywhere, forever

Pick the word and never use a synonym. If a thing is a `line`, it is never
"a branch" in the docs and "a thread" in a comment. The cost of two words
for one concept is not aesthetic: it is that grep stops working, and two
readers form two mental models that disagree only in the case nobody
tested.

The corollary is that a **rename is a real refactor**, and worth doing when
the word turns out to be wrong. A word that lies costs more every month:
one register in this repo was called `saw` while its actual law was "the
turn ended with the mail answered" — it collided with a perception organ,
read as a noun, and made every comment about it slightly false.

### Length scales with scope

```js
for (const b of blocks)          // one line of life: `b` is fine
const coverageOf = (line) => …   // module-wide: say it fully
export const REDACTION_WINDOW    // cross-module constant: say it completely
```

A three-letter name in a 300-line function is not concise, it is a
riddle. A twelve-word name for a loop variable is not careful, it is
noise.

### Booleans and predicates read as assertions

`isClosed`, `hasLeash`, `canGrant`, `shouldWake` — each reads true or
false in the `if`. Never `status`, `flag`, `check`, or a negative name
(`notReady` makes `!notReady` a puzzle).

### Functions: verb for effects, noun for projections

```js
append(block)      // does something — a verb
coverageOf(line)   // answers something — a noun phrase
resolve(addr)      // a verb that RETURNS: acceptable when the act is a lookup
```

If a "noun" function mutates, the name is lying about the most important
thing a caller needs to know.

### Casing conventions worth keeping

| Kind | Style | Example |
|---|---|---|
| variables, functions | `camelCase` | `foldImage` |
| classes, types | `PascalCase` | `Tape`, `Line` |
| module-level constants | `SCREAMING_SNAKE` | `REDACTION_WINDOW` |
| private fields | `#field` | `#blocks` |
| "internal, do not touch" exports | `_prefix` | `_corrupt` (test seam) |
| files | `kebab-case.js` | `content-addressed.js` |
| directories | plural only for collections | `adapters/`, `tests/`, but `core/` |

---

## 2. File layout

A file has a shape, and readers rely on it:

```
1. the module doc comment       — what ONE decision this file hides
2. imports                       — builtins, then packages, then local
3. types / typedefs              — the vocabulary before its use
4. constants                     — the numbers, named, with units
5. the main export(s)            — the thing the file is FOR
6. helpers, in call order        — read top-down, like a newspaper
7. the runnable/demo tail        — if any
```

Two rules that matter more than the order:

- **The most important thing is at the top.** A reader who stops after
  twenty lines should have learned what the module is.
- **Helpers come after their callers.** Function declarations hoist; that
  is exactly what makes newspaper order possible. Do not force a reader to
  scroll past six helpers to find the point.

### Where new code goes

Move code when a **rule** forces you to, not when a file gets long. Length
is a symptom; the disease is a second hidden decision. `core/machine.ts`
in this repo is 1248 lines and correct at that size, because it hides
exactly one thing: the reactive law.

---

## 3. The comment law

Three rules. They are the reason a stranger can review this codebase.

### Rule 1 — every module opens with the ONE decision it hides

```js
/**
 * The systool gestures: how each of the machine's own operations acts and
 * what its ack states. This module hides ONE decision — the gesture
 * vocabulary and its ack formats.
 */
```

If it takes two sentences to say what a module hides, it is two modules.
This comment is therefore not documentation — it is a **design assertion
you can fail**.

### Rule 2 — a non-obvious guard carries the failure that bought it

```js
// A CLEARING MUST SAY THE ABSENCE. A call naming neither value nor
// address is a touch, not a write — reading it as a clear amputates
// silently: a model reached for sys_set("tools/edit_file") meaning to
// look at its own hand, the machine took the hand off, the ack said
// "cleared", and the model rewrote whole files for the rest of the
// session never noticing the loss.
```

Compare with what most codebases write: `// safety check`. The difference
is that the first version can be **re-evaluated**. A future reader can ask
"does that failure still apply?" and get an answer. Folklore comments
("careful here", "do not remove") can only be obeyed or ignored — they
cannot be reasoned about, so they never get deleted, and they accumulate
until nobody trusts any of them.

Cite the incident, not the fear.

### Rule 3 — a rule the compiler can express is never a comment

```js
// BAD
// NOTE: never push to this array directly — use append()
blocks = []

// GOOD — the wall is the type; an unlawful write refuses to compile
get blocks() { return this.#blocks }
```

Same for lexical conventions replaced by real checks: an import-direction
comment becomes `scripts/arch.ts`; a "keep these in sync" note becomes one
derived value; a "must be non-empty" note becomes a guard that faults.

### What NOT to comment

- **What the code says.** `// increment i` is noise with a maintenance cost.
- **History.** `// changed 2024-03 by ...` — that is what git is for.
- **Commented-out code.** Delete it; it is in the history, and left in
  place it is a claim that someone might need it back, which nobody can
  ever falsify.
- **TODOs without an owner or a condition.** `// TODO: fix this` outlives
  everyone who could have fixed it. Either write the issue link or write
  the sentence that says why it is acceptable today.

### Comment density

Match the surrounding code. A dense guard in a hot, subtle function earns
six lines of explanation; a three-line projection earns none. The signal
is *surprise*: comment what a competent reader would not predict.

---

## 4. Error and message text

The machine's words are an interface too, and they follow the same law as
names: **state the concept, the world, and the mending act.**

```
nothing named "text/x" — known: text/a, text/b.
sys_in(from: "text/x") brings peripheral bytes in, then a bare sys_ref names them.
└─ concept ──────────┘ └─ world ───────────┘ └─ the mending act ──────────────┘
```

The test of a fault message: **N identical faults in a row means the text
does not teach.** That number is a bug report about the message, not about
the caller.

Two more rules, both bought expensively:

- **Never mask a defect with an empty success.** Worst answer < fault <
  charitable read, in that order. A silent `{}` where a value was expected
  is the most expensive outcome in the list, because nobody sees it.
- **Evidence over placeholders.** `[$TOKEN: 46 chars redacted]` proves a
  live value flowed; a bare `[redacted]` reads as absence and invites
  someone to paste the secret a second time.

---

## 5. Commit messages

Same discipline, one level up: the subject line states the **class** that
changed, not the file that changed.

```
BAD   fix bug in systools.ts
GOOD  a clearing must say the absence: a bare sys_set key no longer amputates the cell
```

The body carries the tape or the incident that bought the change, so that
in a year the reason is still recoverable — the same law as Rule 2, in the
place where it survives longest.
