# Trees — seven project layouts, and the rule that holds each one

A directory tree is not a style choice. It is a **claim about what may
depend on what**, and it is worth exactly as much as the check that
enforces it. Each layout below comes with (a) the rule, (b) the machine
check that makes the rule real, and (c) the failure mode when it is left
unenforced.

The order is roughly "smallest defensible" to "largest defensible". Pick
the smallest one that still expresses your real constraint.

---

## 1. Flat + one wall (the honest small project)

```
project/
  package.json
  main.js              the composition root — the ONLY file that wires
  core.js              decisions; imports nothing from node:
  ports.js             the contracts the core needs, as JSDoc typedefs
  adapters/
    fs.js  http.js  clock.js
  test/
    core.test.js       no mocks: the core takes fakes as arguments
```

**Rule:** `core.js` imports no `node:` module and no adapter.
**Check:** one grep in a test — `assert(!/from 'node:/.test(src))`. See
`paradigms/02-hexagonal/core.test.js` for the real thing.
**Fails when:** the core grows past one file and nobody notices that
`core/util.js` quietly imports `fs`.

Do not skip this layout because it looks unimpressive. Most projects that
"needed" a layered structure needed *one wall* and got twelve folders.

---

## 2. Hexagonal (ports & adapters)

```
project/
  domain/          entities and invariants; zero imports outward
  application/     use cases: orchestrates the domain, speaks only ports
  ports/           the contracts (in/driving and out/driven)
  adapters/
    in/   http.js cli.js queue.js
    out/  postgres.js s3.js smtp.js
  composition/     the single root that binds adapters to ports
```

**Rule:** dependencies point inward only; `domain` imports nothing.
**Check:** an import-direction linter (`dependency-cruiser`, or 40 lines of
your own like `scripts/arch.ts`).
**Fails when:** an adapter starts making decisions ("retry three times,
then mark the order failed") and the domain becomes a data holder.

---

## 3. Tiered by import rule — **berry's actual layout**

```
berry/
  core/                    the machine; no platform imports at all
    aci/                   the codec between tape-state and model dialogue
    block.ts tape.ts ports.ts budgets.ts      substrate
    image.ts                                   semantics (pure projections)
    machine.ts systools.ts spawn.ts runs.ts    mechanics
  adapters/                every platform half, one file per port
  app/                     a separate client (its own tree entirely)
  tests/                   witnesses named after the class each kills
  docs/                    the constitution: concept, block, aci, registry
  seed/                    the machine's birth files — DATA, not code
  scripts/arch.ts          THE WALL
```

**Rule:** four tiers inside `core/`, imports point downward only —
`mechanics → aci → semantics → substrate` — and `core` never imports
`adapters`.
**Check:** `npm run arch` walks every file, extracts every import edge, and
fails on an upward one. It reports "89 files, 539 edges" — a number that
makes an accidental new edge visible in review.
**Why tiers beat folders-by-role:** the tier is defined by *what may know
what*, so the check is mechanical. "Services" and "controllers" have no
such rule, which is why those trees rot.

---

## 4. Feature-sliced (vertical)

```
project/
  features/
    billing/     ui.js  model.js  api.js  billing.test.js
    search/      ui.js  model.js  api.js  search.test.js
  shared/        kernel-ish: used by many features, owned by none
  app/           composition + routing
```

**Rule:** a feature may import `shared`, never a sibling feature.
**Check:** a linter rule on cross-feature imports (this is the one people
actually enforce, because violations are frequent and obvious).
**Fails when:** `shared/` becomes a junk drawer. The cure is a rule for
`shared` too: something moves there only on its **third** consumer.

Best when teams map to features and the domain has weak coupling. Worst
when everything genuinely shares one model — then you get the same model
copied three ways.

---

## 5. Microkernel + plugins

```
project/
  kernel/
    state.js  syscalls.js       the counted waist
  plugins/                       one directory per extension
    search/  manifest.json  index.js
  host/       loader, sandbox, capability grants
  contracts/  the plugin API (versioned, and frozen on purpose)
```

**Rule:** a plugin reaches the kernel only through the waist, and receives
only the capabilities its manifest requests.
**Check:** the loader hands a plugin an object built from its manifest —
so "unauthorized" is not a check, it is an absent method (see
`paradigms/06-capabilities/`).
**Fails when:** the waist grows for convenience. Count the primitives and
assert on the count; see `paradigms/04-microkernel/kernel.test.js`.

**Berry's variant is stronger:** plugins are not directories at all, they
are *cells on the tape* — data the machine interprets. Extension is a
write, not a deploy, and "creation is installation".

---

## 6. Monorepo workspaces

```
repo/
  package.json          { "workspaces": ["packages/*"] }
  packages/
    core/     package.json (no deps on siblings)
    adapters/ package.json (depends on core)
    cli/      package.json (depends on core, adapters)
    app/      package.json (its own toolchain entirely)
  tools/      shared build/lint config
```

**Rule:** the dependency graph between packages is acyclic and declared in
each `package.json`.
**Check:** npm/pnpm refuses cycles; `npm ls` is the audit.
**Fails when:** you split into packages *before* the boundaries are real,
and every change becomes a coordinated four-package release.

Adopt when a package genuinely has a different **clock** — its own release
cadence, its own consumers, or its own toolchain. Berry's `app/` is exactly
this: a separate tree with its own `node_modules` and its own build,
because a mobile client's toolchain has nothing to say to the machine.

---

## 7. Deep module + satellites (Ousterhout)

```
project/
  machine.js           1200 lines, ONE decision hidden, ~8 public methods
  machine.test.js
  support/
    parsing.js  budgets.js  format.js
```

**Rule:** the interface stays small while the implementation grows. Split
only when a *second* decision has condensed inside — never at a line count.
**Check:** review, honestly — but the reviewable signal is the export
count. A file whose exports grow with its lines is not deep, it is a
namespace.
**Fails when:** "one file, 3000 lines" becomes a badge instead of a
measurement. The test: can a newcomer state what the module *hides* in one
sentence? If it takes two, it is two modules.

This is the layout most under-used by people who have read about the other
six. `core/machine.ts` in this repo is 1248 lines and correct at that size,
because it hides exactly one thing: the reactive law.

---

## Choosing, in one table

| Your real constraint | Layout |
|---|---|
| "I want to be able to test without I/O" | 1 or 2 |
| "The platform will change under me" | 2 |
| "I need a reviewable rule about who knows what" | **3** |
| "Teams own areas and step on each other" | 4 |
| "Third parties (or a model) extend this at runtime" | 5 |
| "Parts have different release clocks" | 6 |
| "One hard thing, and it is genuinely one thing" | 7 |

## The three rules that outlive every layout

1. **A directory is a claim; a check makes it a fact.** If no script fails
   on a wrong import, you have a suggestion.
2. **Name by what it hides, never by what it is made of.** `aci/` (the
   codec) beats `utils/`, `helpers/`, `services/` — every time.
3. **Move code when a rule forces you to, not when a file gets long.**
   Length is a symptom; the disease is a second hidden decision.
