# Notation reference — every construct, one big file per style

The files next door (`../oop.js`, `../functional.js`, …) solve **one
problem four ways** — that is the comparison. These files are the opposite:
**one style, every construct, in one file you can scroll**. Written to be
read top-to-bottom once and then grepped forever.

Each file is runnable and prints a demonstration of every section:

```sh
node paradigms/notation/reference/01-oop.js
node paradigms/notation/reference/02-functional.js
node paradigms/notation/reference/03-procedural.js
node paradigms/notation/reference/04-data-oriented.js
node paradigms/notation/reference/05-async.js
node paradigms/notation/reference/06-metaprogramming.js
node paradigms/notation/reference/07-modules.js
node paradigms/notation/reference/08-types-jsdoc.js
```

| File | Style | What you will find |
|---|---|---|
| `01-oop.js` | object-oriented | classes, `#private`, static blocks, accessors, inheritance, mixins, brands, well-known symbols, the classic patterns, error subclasses |
| `02-functional.js` | functional | purity, currying, composition, immutability, `Result`/`Maybe`, transducers, lenses, memoization, trampolines, generator do-notation |
| `03-procedural.js` | procedural / imperative | every loop and jump JS has, guard clauses, manual state machines, buffers, `try/finally`, `using` + `Symbol.dispose` |
| `04-data-oriented.js` | data-oriented | dispatch tables, tagged unions, schema-as-data, SoA vs AoS, normalization + indexes, entity-component |
| `05-async.js` | asynchronous | callbacks → promises → async/await → async generators, `AbortController`, concurrency limits, backpressure, `Promise.withResolvers` |
| `06-metaprogramming.js` | meta | `Symbol`, `Proxy`, `Reflect`, iterator/generator protocols, tagged templates, `WeakMap`/`WeakRef`/`FinalizationRegistry`, membranes |
| `07-modules.js` | modules | ESM in all its forms, import attributes, subpath imports, circular imports and exactly how they break |
| `08-types-jsdoc.js` | typing | the whole JSDoc type language: generics, unions, guards, assertions, overloads, branded types |
| `09-naming-and-comments.md` | prose | naming, file layout, and the comment law that keeps modules reviewable |

## Runtime baseline

Everything here runs on **Node 24 ESM** with no dependencies and no build
step. Verified present in this environment: `Object.groupBy`,
`Promise.withResolvers`, `Array.fromAsync`, iterator helpers,
`Set.prototype.union`, `RegExp.escape`, `Error.isError`,
`Symbol.dispose` + `using`, `AbortSignal.any`, `structuredClone`,
`WeakRef` / `FinalizationRegistry`, `Float16Array`.

Verified **absent**: stage-3 **decorators** (a `@dec` in source is a syntax
error — shown as commented reference in `06`), `Math.sumPrecise`,
`Uint8Array.fromBase64`.

## How to use these

- **Learning a construct:** find the section number, read the block; each
  one is standalone and self-demonstrating.
- **Choosing a notation:** read `../README.md` first — it has the
  thing-to-notation table. These files tell you *how*, not *whether*.
- **Reviewing someone's code:** the section comments state the trap each
  construct carries. Most review comments about style are really about one
  of those traps.
