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
  records the single form `invoke(tool Address, argument Address)`.
- `machine.ts` owns the selected head, chooses a Model for every frame, drives
  fanout concurrently, joins each result as it arrives, and resumes a caller
  after its native tool-call batch is resolved.
- `world/` is the serialized outside door for operator input, cancellation,
  observation, selected-head Bundle export, and explicitly connected host tools.
- `adapters/openai-compatible.ts` owns the shared Chat Completions codec;
  `openai-model.ts` and `openrouter-model.ts` own their endpoints, parameters,
  and provider-specific behavior.
- `load`, `store`, `spawn`, `stdin`, and `stop` are descriptor-addressed handlers,
  not Models. ContextDescriptor calls use the same invocation record and add a
  frame; connected handlers return one standing value Address directly.
- `link.ts` exists before runtime: it resolves a RelocatableGraph into Addresses
  and erases every source symbol.
- `composition/source.ts` is one operating-system source frontend. Every
  Markdown definition has exact frontmatter fields `name`, `description`,
  `parameters`, and `tools`; its body compiles to the entry Block. File names and
  directories are only source containers. The root ContextDescriptor is supplied
  explicitly to the compiler.

## Execution

```text
source --compile--> RelocatableGraph --link--> root ContextDescriptor
root ContextDescriptor --exportBundle--> Bundle
Bundle --Machine.start--> head
head --Processor.compile--> Context
Context --Model.generate--> Generation
head --Processor.state--> terminal | waiting | ready
ready + Generation --Processor.step--> head
waiting + completed child/handler --Machine--> result + head
```

Processor registers are derived from the selected graph line:

```text
{ head, base, tag, frame? }
```

`tag` is the computation-space identifier analogous to an ASID. Context frames
inherit it. Model selection is Machine scheduling state and is never embedded
in a Block, Bundle, register, or invocation.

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
Processor against configured live models. The seed frontend compiles the
explicit `shell` root and its direct ContextDescriptor dependencies into the initial
closed Bundle; source symbols and file locations do not enter runtime Memory.
`eval:workflow` imports that same Bundle into a fresh Machine for every selected
model and verifies nested fanout, incremental joins, load, store, terminal
return, and the artifact.
