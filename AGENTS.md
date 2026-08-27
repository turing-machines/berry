# AGENTS.md

Guidance for AI coding agents working in this repository.

## What Berry is

Berry is a **language machine**: an agent runtime whose entire memory is
an append-only DAG of immutable, content-addressed blocks. One Model
generation is its native compute pass; a "Computer" (host process) is an
external peripheral reached through a port. A loopback HTTP server
exposes the machine; the clients under `clients/` render it — one
universal Expo UI (`clients/glass`, compiled to web/iOS/Android) plus
platform shells (`clients/desktop`, an Electron host) and bridges
(`clients/attach-host`).

Four primitives — **Block**, **Blob**, **Store**, **Head** — express
everything. There is deliberately *no* core type for agent, tool,
memory, task, workflow, planner or UI; each is an arrangement of the
four (ARCHITECTURE.md §21 proves it).

## Read this first

- **`ARCHITECTURE.md`** is the implementation contract — a numbered law
  list; code renders it. Comments cite laws as `§N.M`. When changing
  behavior, find the governing law first; if a change contradicts a law,
  the law must change (deliberately) — never silently drift.
- **`BLOCK.md` is FROZEN CANON** — the block envelope, identity recipe
  and canonical codec. Never edit it; witnesses pin its digest.
- Before adding anything to the core, walk the §22 admission checklist
  (can existing primitives express it? why isn't it composed content?).
- A principle of this house: a bug fixed by ADDING code is a patch;
  the fix is deriving the invariant and DELETING code. Prose that
  restates an executable fact is drift on a timer — point at the
  executable source instead (this file tries to practice that).

## Layout

| Dir | Role |
|---|---|
| `core/` | Pure domain: block, canonical codec + sha256, graph, store, head, window, message, blob, bundle, tree, sign, usage, fault. Only host import: `node:crypto`. |
| `ports/` | Interface boundaries (record/blob store, model, computer, clock, log, meter, signer). No implementations. |
| `mmi/` | Machine–Model Interface: blocks → model context, event-stream decode, program extraction, teachings. Model-neutral. |
| `machine/` | The orchestrator: scheduling, step, ingress (owns every write), admission, systools, process sessions, recovery — plus `machine/display/` (attach/cast/stream registers, focus) and the live pump. |
| `adapters/` | The only backend layer with a blanket npm grant: file/memory storage, the model dialects (`adapters/model/`: openai, openrouter, anthropic, gemini live, the carrier, the catalog loader), host computer, log, meter, markdown. |
| `catalog/` | Per-provider YAML sheets of per-model facts (§10.22) — the static half of every model card is DATA here, never source. |
| `server/` | Transport only: `http.ts` (loopback door, JSON+SSE+WebSocket), `ws.ts`, `federation.ts` (signed outward door), `server/display/` (cast/attach/stream doors, the WebRTC bridge), `wire.ts` (client contract, zero imports). |
| `indexer/` | "Recall" semantic search — a pure HTTP *client* of the doors, nothing from inside the walls. |
| `composition/` | The one assembly root (`main.ts`): secrets, adapters, authority, randomness, limits, the env knob table live here and only here. |
| `clients/` | `glass` (the one product UI), `desktop` (Electron shell), `attach-host` (browser/app bridge), `packages/{shell-api,protocol,ui}` (the shared product packages). Clients reach the repo only through the packages and `server/wire.ts`. |
| `seed/` | The seed source tree — THE PATH IS THE KEY (§19.5): `prompts/machine.md` → `prompts/machine`, `run/<name>/spec.yaml` → the head spec, `tools/<name>/` → `tools/<name>`, `<name>.tree/` → one file tree. Baked to one §5.6 bundle (`npm run bake`, or in-process at boot); the tip's id is the seed version. |
| `tests/` | `laws/` — one witness file per architectural law; `contracts/` — port conformance suites shared by adapters. |
| `scripts/` | `arch-check.ts` (dependency walls, executable), `dev.sh`, `infra.ts`, `trajectory-audit.ts`, `cloc.sh`. |
| `infra/` | docker-compose for the local embedder (`berry-embed`, port 8600). |
| `workspace/` | Runtime workspace for spawned programs — gitignored, never commit. |
| `.berry/` | Machine state (records, blobs, recall, identity key) — gitignored, never commit or hand-edit. |

## Toolchain

- **Node ≥ 24, ESM, native type stripping** — TypeScript runs directly
  under `node`, no build step, no tsx/ts-node. Consequences:
  - backend imports **must carry the `.ts` extension**;
  - `erasableSyntaxOnly` — no enums, no parameter properties, nothing
    that needs transpilation.
- Strict tsconfig: `strict`, `exactOptionalPropertyTypes`,
  `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, …
- Root npm dependencies are `package.json`'s SSOT — each one is an
  architectural decision, not a convenience; per-layer grants are
  conscious amendments annotated in `scripts/arch-check.ts` (the `ws`,
  `werift` and `opusscript` server grants are proven protocol automata,
  bought, never hand-rolled).
- `clients/*` have their own tsconfigs (glass extends
  `expo/tsconfig.base`); imports there omit extensions and are covered
  by `typecheck:glass` / `typecheck:desktop`, not the root typecheck.
- **After every Glass rendering change, rebuild the desktop renderer before
  finishing.** Run the repository's renderer command (`npm run
  desktop:renderer` in checkouts that expose it, otherwise the desktop
  shell's equivalent). Passing typecheck or tests does not replace this step.

## Commands

```sh
npm run check         # typecheck + glass + desktop + arch + test — run before finishing any work
npm run typecheck     # tsc --noEmit (backend)
npm run typecheck:glass    # tsc -p clients/glass --noEmit
npm run typecheck:desktop  # tsc -p clients/desktop --noEmit
npm run arch          # dependency-wall enforcement (scripts/arch-check.ts)
npm test              # node --test, tests/**/*.test.ts (node:test + node:assert/strict)
npm run dev           # full dev stack: server (4400) + Expo web (8081), loads .env
npm run dev:fresh     # same, wiping .berry/ and workspace/ first
npm run desktop       # the Electron shell's dev run (clients/desktop)
npm run desktop:renderer  # rebuild the Electron renderer after every Glass change (when exposed)
npm start             # server only: node composition/main.ts
npm run audit:trajectory   # scripts/trajectory-audit.ts over a live record
npm run bake -- <src> <out.bundle>   # bake a seed source tree to its §5.6 bundle
```

Tests use **node's built-in runner** — no jest/vitest. New architectural
laws get a witness in `tests/laws/`; new port implementations sign the
shared suites in `tests/contracts/`.

## Dependency walls (enforced by `npm run arch`)

The executable `LAYERS` table in `scripts/arch-check.ts` is the SSOT —
read it there; a summary restated here went stale within a week of the
last layer change. The shape: core is pure; ports state boundaries; mmi
composes over both; machine orchestrates below the adapters; adapters
absorb vendor wire; server is transport over machine; indexer is walled
to itself (an HTTP client of the doors); composition reaches everything;
the client layers reach only their packages and the zero-import
`server/wire.ts` (granted to `clients/glass` and `clients/packages/protocol`).
Also enforced: no value-import cycles; `server/wire.ts` stays
zero-import with its mirrored shapes pinned by
`tests/laws/dependencies.test.ts`; NO server module commits, writes
blobs or mints blocks (symbol-resolved through the type checker) —
`machine/ingress.ts` owns every landing. The walls law is
ARCHITECTURE.md §23.

## Invariants that must survive any change

1. **Append-only.** Blocks are never edited or deleted; a later fact
   supersedes by referencing. Reading is a pure fold and executes
   nothing. `Block.id` is derived by the one constructor and re-verified
   at admission — never caller-supplied.
2. **One canonical codec** (`core/codec.ts`). No second serializer,
   keys sorted by code point, host iteration order never affects an ID.
3. **Head is the write cursor, Window the read aperture** — never
   conflate them.
4. **Ownership (§20).** The mutable-state owners are an exact,
   EXECUTABLE list — `tests/laws/ownership.test.ts` derives and pins it
   (do not trust any prose enumeration, including this file's past
   ones). The witness also refuses module-level `let`/`var` in backend
   layers and ambient `Date.now`/`Math.random` in the pure layers.
   Dependencies are explicit constructor params — no service locators,
   no ambient state.
5. **Composition-only authority.** Secrets, adapters, randomness,
   policy limits and the machine's time sense are supplied in
   `composition/` and nowhere else; every env knob goes through its one
   `MACHINE_KNOBS` table (the §11.3 seal subtracts the same table).
   Core never mints a secret.
6. **Systools are firmware** — defined in `machine/`, never loaded from
   seed; each declares a required capability.
7. **Diagnostics (§18).** One log port; unwired parts are silent; the
   message is a constant and everything variable is a field; every line
   passes the composition redactor.
8. **Retries carry terminals.** An unquenchable retry is a known bug
   class here: every loop states its bound (a patience wall, a retry
   limit, a caller's signal) — see the carrier, the fence, the doors.

## Style

- No semicolons; `export const` arrow functions; `Readonly<{...}>`
  object types; opaque branded ID types with validating constructors.
- Comments explain *why* and cite laws (`§N.M`), sometimes with
  postmortems of real failures. Match this register; don't add comments
  that narrate the code.
- Repository language is English throughout — code, UI strings, canned
  messages, docs.

## Environment

Boot requires `BERRY_MODEL` and one provider key (`OPENROUTER_API_KEY`,
`OPENAI_API_KEY`; `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` mount their
providers alongside). The default provider follows `BERRY_PROVIDER`
when set. The FULL knob list is executable: `MACHINE_KNOBS` in
`composition/main.ts` — every knob composition consumes, and exactly
what the §11.3 program-environment seal subtracts (witnessed by
`tests/laws/program-env.test.ts`). `.env` at the repo root is loaded by
`scripts/dev.sh` (real shell env wins). Never commit `.env` or print
its values.
