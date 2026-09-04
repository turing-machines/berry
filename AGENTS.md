# AGENTS.md

Guidance for coding agents working in `berry/`, the Berry language machine.

## Contract

Read `berry/ARCHITECTURE.md` before changing behavior. It is the implementation
contract; code and behavioral witnesses render its laws. If behavior changes,
change the governing law deliberately in the same patch. There is no separate
frozen canon.

Berry has two irreducible halves: append-only graph Memory and Processor
execution over it. Memory contains immutable, content-addressed Blocks and
Blobs. A computation's complete register state is `head`, `base`, `tag`, and
optional `frame`; it is derived from the standing graph. Machine owns
lifecycle, World is the outside door, and clients render public projections.

Before adding a type or operation, ask whether it is a finite composition of
the standing algebra. The operational vocabulary is intentionally small:

- Memory: `append/get`
- Graph: `closure`
- closed-graph exchange: `export/import`
- external I/O: `read/write`
- model view: `load/compile`

Do not preserve legacy aliases for those operations. A tool invocation carries
`args`; operator `input` is a distinct world event and must not be renamed or
conflated with call arguments.

## Repository map

| Path | Responsibility |
|---|---|
| `berry/memory/` | Address, canonical codec, Block/Blob, Memory, Graph, Bundle, Payload, Tree, Sequence. |
| `berry/processor/` | Context compile, resolver, dispatcher, fork/join loop, process registers and instruction semantics. |
| `berry/machine.ts` | Processor composition and lifecycle. |
| `berry/world/` | Tools, filesystem and Computer ports, process sessions, and the World door. |
| `berry/model/` | Model port and catalog. |
| `berry/adapters/` | Concrete storage, provider, filesystem, Computer, logging, and network adapters. |
| `berry/composition/` | Authority and policy assembly. |
| `berry/server/` | HTTP/WebSocket transport and zero-import public wire shapes. |
| `berry/indexer/` | Disposable recall projection over public machine doors. |
| `berry/clients/app/` | Universal Expo/React Native Glass UI. |
| `berry/clients/desktop/` | Electron desktop shell. |
| `berry/seed/` | Optional source namespace read into a Bundle on first start. |
| `berry/spec/` | Independent cross-language address and canonical-codec contract. |
| `berry/tests/` | Behavioral and architectural witnesses using `node:test`. |
| `berry/scripts/arch-check.ts` | Executable dependency and ownership walls. |

Runtime state belongs in the configured `BERRY_DIR` and workspace, is ignored
by Git, and must never be committed or hand-edited.

## Invariants

1. Blocks and Blobs are immutable and append-only. Identity is derived and
   reverified on every observation. A Block append requires every parent to
   stand first.
2. `memory/codec.ts` is the only JSON spelling that participates in identity.
   It sorts keys by Unicode code point, accepts Unicode scalar strings and
   finite binary64 numbers, and rejects every non-canonical byte spelling.
   `spec/berry.py` independently implements and witnesses the same contract.
3. Physical persistence implements the two-operation `ByteStorage` port in an
   adapter. Memory never selects or constructs an adapter.
4. `FileGraph.read/write` is the sole normalization seam between external file
   trees and graph `Payload | Tree` values. `FileSystem` is graph-blind.
5. Every closed `call`, including a scalar call, uses the same recorded
   request → fork → join mechanism. Each terminal child joins exactly once as
   it arrives and wakes its caller. Only a processor-minted fork marker opens a
   frame; syntax alone never does.
6. The first machine-start argument and each `call.argument` are arguments,
   rendered once at the end of the system projection after `---`. World input
   remains an ordinary message.
7. Mutable state and authority have one owner. Dependencies, limits, secrets,
   time, randomness, storage, providers, and host capabilities are composed
   explicitly; no ambient service locators or duplicate state channels.
8. Every wait/retry loop has a terminal bound or caller cancellation.

## Dependency walls

`berry/scripts/arch-check.ts` is the executable SSOT for import grants and
ownership checks. Do not restate its full table here. In broad shape, Memory is
pure except for `node:crypto`; Processor builds on Memory; Machine composes
Processor; World exposes explicit ports; adapters absorb host/vendor details;
composition may assemble all layers; server is transport; indexer consumes the
public wire. Run the checker after moving an import or responsibility.

## Toolchain and style

- Node 24+, ESM, native TypeScript stripping; backend relative imports include
  `.ts`. No syntax requiring transpilation.
- Strict TypeScript with exact optional properties and unchecked-index checks.
- No semicolons. Prefer `Readonly<{...}>`, validating constructors, and
  explicit constructor dependencies.
- Comments explain the invariant or failure history, not the syntax.
- Repository language is English in code, docs, UI strings, and diagnostics.
- Root npm dependencies are architectural decisions. Do not add one for a
  convenience that the existing platform or algebra already supplies.
- Preserve unrelated changes in a dirty worktree. Use `apply_patch`; never use
  destructive Git commands unless the user explicitly requests them.

## Commands

Run from `berry/`:

```sh
npm run typecheck        # backend + clients/app TypeScript
npm run arch             # executable architecture walls
npm test                 # all node:test witnesses (runs arch first)
npm run spec:check       # independent Python interoperability witness
npm run check            # typecheck + test + spec
npm run dev              # development stack
npm run dev:fresh        # explicitly discard the selected runtime state
npm run desktop          # rebuild and deploy the packaged Desktop
npm run desktop:renderer # rebuild only the loose renderer (not app.asar)
```

Run `npm run check` before finishing. After every `clients/app` / Glass change,
always run the full `npm run desktop` build and deployment. The packaged
Desktop embeds its renderer in `app.asar`; `npm run desktop:renderer` updates
only the loose source tree and can never be the final validation or delivery
of a Glass fix. Typecheck does not replace either build.

Boot configuration and defaults are documented in `berry/README.md` and
assembled in `berry/composition/runtime.ts`. Never print or commit `.env` or
provider keys.
