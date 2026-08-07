# Notation — the same subsystem, written four ways

One problem, four notations, one shared witness suite that all four must
pass. The problem is deliberately taken from the real machine: **fold a
sequence of cells into an image**, where a later cell shadows an earlier
one, a said absence clears a key, and a bare address is a *grant* that
inherits the value it points at.

```
notation/
  oop.js            classes, private fields, methods on the aggregate
  functional.js     pure functions + pipelines; data is plain and inert
  data-oriented.js  the fold is a TABLE; behaviour is looked up, not written
  closure-objects.js  factory functions returning frozen APIs — JS's own idiom
  errors.js         throw vs Result vs total readers — when each is right
  types-jsdoc.js    typing plain JS with JSDoc, checkable by tsc --checkJs
  notation.test.js  ONE suite, run against all four — the equivalence proof
```

Run `node --test paradigms/notation/notation.test.js` and all four are
checked against the identical expectations. That is the honest way to
compare notations: not by which reads nicer in a blog post, but by what
each costs to write, to change, and to review *for the same behaviour*.

> **Looking for every construct at once, not a comparison?**
> See [`reference/`](reference/) — one big runnable file per style
> (OOP, functional, procedural, data-oriented, async, metaprogramming,
> modules, JSDoc types), each numbered section-by-section, plus a prose
> note on naming, file layout, and the comment law. Those files are the
> encyclopedia; these four are the experiment.

## The comparison

| | OOP | Functional | Data-oriented | Closure objects |
|---|---|---|---|---|
| Where state lives | inside the object | in the argument | in the argument | in the closure |
| Encapsulation | `#private` fields | none needed | none needed | true (unreachable) |
| Adding a new key kind | a method or a branch | a case in a pure fn | **a row in a table** | a branch |
| Testability | needs construction | call the function | call the function | needs construction |
| Serializability | poor (methods, identity) | perfect (plain data) | perfect | poor |
| Discoverability | good (methods on the thing) | medium (find the fn) | **excellent (read the table)** | medium |
| Cost of a wrong guess | high (inheritance, identity) | low | low | medium |

## When each one is right

- **OOP** — when there is a genuine *aggregate* with an invariant to
  protect across many operations, and the object's identity matters. Berry
  uses a class for exactly this: `Tape` guards "the record is append-only
  and the registers move only through my private aliases". That is a real
  invariant, and a class is the cheapest way to make it unrepresentable to
  break.
- **Functional** — for anything that is a *projection* of data. If the
  answer is a pure function of the input, a class around it only adds an
  identity nobody needed. Berry's `image.ts` is all free functions over a
  reader interface, and it is the most reusable file in the machine.
- **Data-oriented** — when the *set of cases* is the thing that changes.
  A table of `{ match, apply }` rows makes the whole behaviour readable in
  one screen, reviewable by a non-author, and extensible without touching
  a control flow. This is what berry's systool declarations already are.
- **Closure objects** — when you need real privacy and no inheritance:
  factory functions returning `Object.freeze({...})`. This is also the
  capability idiom (see 06): the closure IS the authority boundary.

## The rule that beats all four

Match the notation to the *thing*, not to a house style:

| The thing is… | Write it as |
|---|---|
| a projection of data | a pure function |
| an invariant over mutable state | a class with private fields |
| a set of cases that will grow | a table |
| an authority boundary | a closure returning a frozen API |
| a sequence of transformations | a pipeline of small passes (see 09) |

Mixed is correct. A codebase where everything is a class is as wrong as
one where everything is a curried function.

## The comment law worth stealing

Berry's own convention, visible in every core file, and the reason its
modules stay reviewable:

1. Every module opens with **what ONE decision it hides**, in a sentence.
2. Every non-obvious guard carries **the failure that bought it** — the
   concrete incident, not "for safety".
3. A rule the type system can express is **never** a comment.

The second is the unusual one and the most valuable: a comment that cites
its incident cannot rot into folklore, and the next person can decide
whether the reason still holds. See `errors.js` for the same idea applied
to fault text.
