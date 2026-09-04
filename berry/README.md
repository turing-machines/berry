# Berry

Berry is a language machine whose complete standing state is an append-only,
content-addressed DAG.

The current foundation has four runtime layers:

```text
Memory → Processor → Machine → World
```

- `memory/` stores immutable `Block = bytes + set<Address>` values and
  exchanges rooted closures as canonical Bundles.
- `processor/` compiles one selected execution line into an LLM Context and
  commits one Generation through `load`, `store`, and closed `call`.
- `machine.ts` owns the selected head, chooses a Model for every frame, drives
  fanout concurrently, joins each result as it arrives, and resumes a caller
  after its native tool-call batch is resolved.
- `world/world.ts` is the serialized outside door for operator input,
  cancellation, observation, and selected-head Bundle export.
- `adapters/openai-compatible.ts` owns the shared Chat Completions codec;
  `openai-model.ts` and `openrouter-model.ts` own their endpoints, parameters,
  and provider-specific behavior.
- A host capability can implement the same Model port for one exact system
  Address, so external work uses the existing closed-call law rather than a
  second instruction family.
- `link.ts` exists before runtime: it resolves source symbols into Addresses
  and erases the symbols.
- `composition/source.ts` is the operating-system source frontend: `system.md`
  plus program directories with a `SKILL.md` entry and optional frontmatter
  `description` and `imports`. It compiles names and descriptions into ordinary
  text catalogs before linking; runtime layers do not know this format.

## Execution

```text
source --link--> root --exportBundle--> Bundle
Bundle --Machine.start--> head
head --Processor.compile--> Context
Context --Model.generate--> Generation
head + Generation --Processor.step--> head
```

Processor registers are derived from the selected graph line:

```text
{ head, base, tag, frame? }
```

`tag` is the computation-space identifier analogous to an ASID. Closed calls
inherit it. Model selection is Machine scheduling state and is never embedded
in a Block, Bundle, register, or instruction.

## Verification

Requires Node 24 or newer.

```sh
npm run arch
npm run check
npm run eval:core
npm run eval:processor -- minimax-m3
npm run eval:workflow -- minimax-m3 gpt-5-mini glm-5.3
```

`eval:core` is deterministic. `eval:processor` additionally exercises the same
Processor against configured live models. Set `BERRY_EVAL_TRACE=1` to print the
Memory and execution traces. The seed frontend links `seed/system.md` and
the source units under `seed/workflow/` into the initial closed Bundle; source
names and file locations do not enter runtime Memory. `eval:workflow` imports
that same Bundle into a fresh Machine for every selected model and verifies
nested fanout, incremental joins, load, store, terminal return, and the artifact.
