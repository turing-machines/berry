# 02 — Hexagonal architecture (ports & adapters)

**Berry status: IS.** `core/ports.ts` declares the waist; `adapters/`
holds every platform half; `wiring.ts` is the single composition root.

Alistair Cockburn's framing: the application core is a hexagon with
**ports** on its edges — one per *kind of conversation* it needs to have
with the outside — and **adapters** plug into those ports. The core never
names a technology.

## The rule that makes it real

> The core imports nothing from the platform. Not `node:fs`, not the
> provider SDK, not `Date.now()`.

That is a one-line lint, and without it the pattern is folder cosmetics.
Berry enforces the direction with `scripts/arch.ts` (an upward import fails
the build) — copy that idea before copying the folders.

## Tree

```
02-hexagonal/
  ports.js      the waist: what the core NEEDS, stated as plain contracts
  core.js       the application — imports ports only (as JSDoc types)
  adapters.js   memory + fs + fake clock: the platform halves
  wiring.js     the ONE composition root; nothing else constructs adapters
  core.test.js  the payoff: the core tested with no platform at all
```

## Ports are named by conversation, not by technology

The most common mistake is a port per library (`PostgresPort`,
`RedisPort`). A port is named for what the core *needs to say*:

| Bad (technology) | Good (conversation) |
|---|---|
| `S3Port` | `BlobStore` — bytes in, bytes out, by address |
| `OpenAIPort` | `Model` — a context in, a step out |
| `CronPort` | `Defer` — run this later; cancel it |
| `PostgresPort` | `TapeStore` — append a block, read the log |

Berry's real ports read exactly this way: `Model`, `Peripheral`,
`BlobStore`, `SecretStore`, `Redactor`, `Defer`. Every one is a *sentence
the core wants to speak*, and each has two or more implementations — which
is the honest test that the port is at a real seam and not a wrapper.

## Ports vs. dependency injection frameworks

You do not need a container in JavaScript. Constructor injection with plain
objects is enough, and it keeps the dependency graph *readable in one
file* — which is the actual goal. A DI container replaces a readable graph
with a runtime registry, and in exchange you get… a runtime registry.

Effect-TS's `Layer` is the serious counter-argument: it makes requirements
*type-level* (`Effect<A, E, R>` — the `R` is "what this needs"), so a
missing dependency is a compile error rather than a wiring bug. Worth it if
your graph is deep and your error handling is already effectful; overkill
if one file wires twelve objects.

## Trade-offs

| Buys | Costs |
|---|---|
| Core testable with no I/O at all | Indirection: one more hop to read |
| Platform swaps are local | Tempting to invent ports for one implementation |
| The seam names your real risks | A port per class is speculative generality |

## The smell that means you got it wrong

An adapter that contains business logic. If `adapters/openrouter.ts`
decides *what* to do with a mangled completion, the decision has leaked
out of the core. (Berry deliberately keeps one class of knowledge in the
driver — per-family wire dialects, `GLITCH`/`TUNING` — and states why in
`docs/aci.md`: it is knowledge *about the adapter's own world*, which is
exactly what an adapter is allowed to hold.)
