# AGENTS.md

Guidance for coding agents working in `berry/`, the Berry language machine.

## Top rule: fact-check every claim

Never state a claim that has not been fact-checked. When you state a claim, you
have fact-checked it first.

- **Code, tests and results:** read the code or run the command, and quote what
  it shows.
- **Products, competitors, numbers, dates and API behavior:** fetch the primary
  source now and cite it.
- **Absolute negatives** ("no", "nobody", "no export"): check every layer
  separately, then write "not found in <sources> as of <date>".
- **Subagent reports are not fact-checks.**
- **When a claim cannot be checked,** say "not verified".

## Top rule: the revolution standard

This project aims at a revolution, so it is held to that bar. Names, canons
and paradigms are checked against primary sources before they are adopted.
Everything is double-checked and fact-checked: a result counts only after an
independent second check, such as a witness shown to fail when the code breaks,
a live run, or a primary source. No garbage: no placeholders passed off as
done, no dead helpers, no fake components, no stale docs, no leftovers from a
rename. Clean architecture: one concept, one name, one home, and every
dependency points inward. The user set this rule on 2026-09-24.

## Top rule: names come from the LLM-era canon

Every entity, type, event, field and file takes its primary name from the
LLM-era canon: MCP, OpenAI (API and Agents SDK), Anthropic (API, Claude Agent
SDK, Claude Code), Google (Gemini API, ADK), A2A. Look the name up in the
primary source and quote it before using it. Only when the canon has no name,
choose the name closest in meaning, or the classic computer-science term. Never
coin a word the canon already has, and never import classic-software or
hardware vocabulary where the canon names the thing. When the canon collides
with an earlier explicit user decision, show the evidence and ask. The user set
this rule on 2026-09-24.

## Contract

`berry` is the single implementation of the machine and Glass for local and
cloud deployments. Fix shared behavior here, never in a parallel cloud runtime.
Platform adapters differ only where their physical environment requires it;
`berry-cloud` owns hosting, account authority and billing policy.

Read `berry/ARCHITECTURE.md` before changing behavior. It is the implementation
contract; code and behavioral witnesses render its laws. If behavior changes,
change the governing law deliberately in the same patch. There is no separate
frozen canon.

Berry has two irreducible halves: append-only graph Memory and Processor
execution over it. Memory contains immutable, content-addressed Blocks. A
computation's complete register state is `head`, `sessid`, and
optional `frame`; it is derived from the standing graph. Machine owns
lifecycle, World is the outside door, and clients render public projections.

Before adding a type or operation, ask whether it is a finite composition of
the standing algebra. Do not preserve legacy aliases. A tool invocation carries
`args`; operator `input` is a distinct world event and must not be renamed or
conflated with call arguments.

User preference (2026-09-20): this project is in active development. Remove
superseded forms completely when refactoring, including stored execution
formats, compiler output and runtime readers. Do not retain legacy aliases,
compatibility layers, fallback readers or parallel representations for backward
compatibility unless the user explicitly requests them. Keep one canonical form.
This does not authorize erasing or rewriting the user's runtime Memory.

## Repository map

| Path | Responsibility |
|---|---|
| `berry/memory/` | Address, Block, Memory, graph closure, and Bundle. |
| `berry/processor/` | Event codec, register fold, Context compilation, invocation semantics, and tool binding. |
| `berry/machine.ts` | Head ownership, Model/frame/tool scheduling, and lifecycle. |
| `berry/world/` | Serialized outside input, cancellation, and Computer tools. |
| `berry/model/` | Model catalog. |
| `berry/adapters/` | Concrete storage, provider, and Computer adapters. |
| `berry/composition/` | Authority and policy assembly. |
| `berry/server/` | HTTP/WebSocket transport and zero-import public wire shapes. |
| `berry/indexer/` | Disposable recall projection over public machine doors. |
| `berry/clients/app/` | Universal Expo/React Native Glass UI. |
| `berry/clients/desktop/` | Electron desktop shell. |
| `berry/seed/` | Operating-system source compiled on each runtime start; changed instructions are selected in the graph. |
| `berry/tests/` | Behavioral and architectural witnesses using `node:test`. |
| `berry/scripts/arch-check.ts` | Executable dependency and ownership walls. |

Runtime state belongs in the configured `BERRY_DIR` and workspace, is ignored
by Git, and must never be committed or hand-edited.

## Invariants

1. Blocks are immutable and append-only. Identity is derived and reverified on
   every observation. A Block append requires every edge to
   stand first.
2. Physical persistence implements the two-operation `ByteStorage` port in an
   adapter. Memory never selects or constructs an adapter.
3. Every callable act records `invoke(tool Address, argument Address)`.
   ContextDescriptor targets use request → fork → join; connected tool targets
   use request → handler → result. Each result lands exactly once as it arrives,
   and the caller Model resumes after its complete native tool-call batch.
   Processor mints frames within a computation space and origins for independent
   spaces. Machine schedules both through the same execution mechanism.
4. The first machine-start argument and each invocation argument are arguments,
   rendered once as the computation's first user message. World input remains
   a distinct ordinary user message.
5. Mutable state and authority have one owner. Dependencies, limits, secrets,
   time, randomness, storage, providers, and host capabilities are composed
   explicitly; no ambient service locators or duplicate state channels.
6. Every wait/retry loop has a terminal bound or caller cancellation.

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
  This includes comments, model prompts, test scenarios and evaluation inputs.
  A user's Russian message is context to translate, not text to copy into code.
  Communicate with the user in their language; keep all authored repository text
  in English. User reaffirmed this requirement on 2026-09-21.
- Root npm dependencies are architectural decisions. Do not add one for a
  convenience that the existing platform or algebra already supplies.
- Preserve unrelated changes in a dirty worktree. Use `apply_patch`; never use
  destructive Git commands unless the user explicitly requests them.

## Commands

User preference (2026-09-13): do not test iOS builds or run iOS simulators.
Focus mobile testing on Android unless the user explicitly changes this instruction.

User preference (2026-09-23): `npm test` runs at most eight files at a time
(`--test-concurrency` is the smaller of 8 and the machine's cores minus one, so a
two-core CI runner keeps its one). Never raise that bound, run the suite in loops,
or start several suites at once. This laptop reboots under sustained all-core
load: a saturated WSL VM ended in bugcheck 0x1CA (SYNTHETIC_WATCHDOG_TIMEOUT),
and whole test files died with SIGSEGV only while the host was contended.

Run from `berry/`:

```sh
npm run typecheck        # backend + clients/app TypeScript
npm run arch             # executable architecture walls
npm test                 # all node:test witnesses, eight files at a time (runs arch first)
npm run check            # typecheck + test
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
