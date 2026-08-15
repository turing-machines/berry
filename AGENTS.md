# AGENTS.md

Guidance for AI coding agents working in this repository.

## What Berry is

Berry is a **language machine**: an agent runtime whose entire memory is
an append-only DAG of immutable, content-addressed blocks. One Model
generation is its native compute pass; a "Computer" (host process) is an
external peripheral reached through a port. A loopback HTTP server
exposes the machine; an Expo app (`app/`) is the UI.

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

## Layout

| Dir | Role |
|---|---|
| `core/` | Pure domain: block, canonical codec + sha256, graph, store, head, window, sign. Only host import: `node:crypto`. |
| `ports/` | Interface boundaries (record/blob store, model, computer, clock, log, meter, signer). No implementations. |
| `mmi/` | Machine–Model Interface: blocks → model context, event-stream decode, program extraction. Model-neutral. |
| `machine/` | The orchestrator: scheduling, step, ingress (owns every write), admission, systools, process sessions, recovery. |
| `adapters/` | The only backend layer allowed npm imports: file/memory storage, OpenAI/OpenRouter model, host computer, log, meter, markdown. |
| `server/` | Transport only: `http.ts` (loopback door, JSON+SSE), `federation.ts` (signed outward door), `wire.ts` (app↔server contract, zero imports). |
| `indexer/` | "Recall" semantic search — a pure HTTP *client* of the doors, nothing from inside the walls. |
| `composition/` | The one assembly root (`main.ts`): secrets, adapters, authority, randomness, limits live here and only here. |
| `app/` | Expo (web/iOS/Android) UI, separate package. Imports nothing from the backend except `server/wire.ts`. |
| `seed/` | Plain-file seed image loaded at boot: identity, prefix instructions, user tools. |
| `tests/` | `laws/` — one witness file per architectural law; `contracts/` — port conformance suites shared by adapters. |
| `scripts/` | `arch-check.ts` (dependency walls, executable), `dev.sh`, `infra.ts`, `trajectory-audit.ts`. |
| `infra/` | docker-compose for the local embedder (`berry-embed`, port 8600). |
| `workspace/` | Runtime bench for spawned programs — gitignored, never commit. |
| `.berry/` | Machine state (records, blobs, recall, identity key) — gitignored, never commit or hand-edit. |

## Toolchain

- **Node ≥ 24, ESM, native type stripping** — TypeScript runs directly
  under `node`, no build step, no tsx/ts-node. Consequences:
  - backend imports **must carry the `.ts` extension**;
  - `erasableSyntaxOnly` — no enums, no parameter properties, nothing
    that needs transpilation.
- Strict tsconfig: `strict`, `exactOptionalPropertyTypes`,
  `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, …
- Root npm deps are just `openai` and `markdown-it`. Adding a dependency
  is an architectural decision, not a convenience.
- `app/` has its own tsconfig (extends `expo/tsconfig.base`) and is
  **not** covered by root typecheck; imports there omit extensions.

## Commands

```sh
npm run check       # typecheck + app typecheck + arch + test — run before finishing any work
npm run typecheck   # tsc --noEmit (backend)
npm run typecheck:app # tsc -p app --noEmit (part of check)
npm run arch        # dependency-wall enforcement (scripts/arch-check.ts)
npm test            # node --test, tests/**/*.test.ts (node:test + node:assert/strict)
npm run dev         # full dev stack: server (4400) + Expo web (8081), loads .env
npm run dev:fresh   # same, wiping .berry/ and workspace/ first
npm start           # server only: node composition/main.ts
```

Tests use **node's built-in runner** — no jest/vitest. New architectural
laws get a witness in `tests/laws/`; new port implementations run the
shared suites in `tests/contracts/`.

## Dependency walls (enforced by `npm run arch`)

The executable table in `scripts/arch-check.ts` is the SSOT. Summary:

| Layer | May import | `node:*` | npm |
|---|---|---|---|
| core | core | `node:crypto` only | no |
| ports | core, ports | none | no |
| mmi | core, ports, mmi | none | no |
| machine | core, ports, mmi, machine | none | no |
| adapters | core, ports, adapters | any | **yes** |
| server | core, ports, machine, server | any | no |
| indexer | indexer only (HTTP client of the doors) | any | no |
| composition | everything | any | no |
| app | app + the single exception `server/wire.ts` | none | yes |
| scripts | everything backend + scripts | any | yes |
| tests | everything, app and scripts included | any | yes |

Also enforced: no value-import cycles (convert to `import type` or break
the edge; dynamic `import()`/`require` count as value edges, computed
specifiers refuse outright); `server/wire.ts` has zero imports and its
mirrored constants/shapes are pinned by `tests/laws/dependencies.test.ts`;
NO server module commits, writes blobs or mints blocks — the check is
symbol-resolved through the type checker, so aliases and helper modules
evade nothing; `machine/ingress.ts` owns every landing. The walls law is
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
   EXECUTABLE list (`tests/laws/ownership.test.ts` derives and pins it):
   six machine classes (Machine, ProcessManager, ProcessSession,
   Observation, Carries, StepView), the adapters' transport state, and
   the indexer's Sidecar. Everything else is immutable values and pure
   functions. Dependencies are explicit constructor params — no service
   locators, no ambient state.
5. **Composition-only authority.** Secrets, adapters, randomness and
   operational limits are supplied in `composition/` and nowhere else.
   Core never mints a secret.
6. **Systools are firmware** — defined in `machine/`, never loaded from
   seed; each declares a required capability.
7. **Diagnostics (§18).** One log port; unwired parts are silent; the
   message is a constant and everything variable is a field; every line
   passes the composition redactor.

## Style

- No semicolons; `export const` arrow functions; `Readonly<{...}>`
  object types; opaque branded ID types with validating constructors.
- Comments explain *why* and cite laws (`§N.M`), sometimes with
  postmortems of real failures. Match this register; don't add comments
  that narrate the code.

## Environment

Boot requires `BERRY_MODEL` and one of `OPENROUTER_API_KEY` /
`OPENAI_API_KEY` (the key selects the model adapter). `.env` at the repo
root is loaded by `scripts/dev.sh` (real shell env wins). Notable knobs:
`BERRY_DIR`, `PORT` (main door, default 4400), `BERRY_FEDERATION_PORT`
(closed if unset), `BERRY_RECALL_PORT` (recall, default 7787, `"off"`
disables), `BERRY_EMBED_URL`, `LOG`/`LOG_FORMAT`,
`EXPO_PUBLIC_BERRY_URL` (app → server, default `http://127.0.0.1:4400`).
Never commit `.env` or print its values.
