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
  records symmetric `invoke(tool Address, argument Address)` and
  `result(request, value Address)` transitions. A context return materializes
  data or selects one visible Block before recording that Address; its terminal
  head remains only execution state.
- `machine.ts` owns the selected head, asks the selected Model for each ready
  frame's next generation, drives fanout concurrently, records each success or
  executor failure through one result transition without cancelling siblings,
  and resumes a caller after its native tool-call batch is resolved.
- `world/` is the serialized outside door for operator input, cancellation,
  observation, selected-head Bundle export, and explicitly connected host tools.
- `adapters/openai-compatible.ts` owns the shared Chat Completions codec;
  `openai-model.ts` and `openrouter-model.ts` own their endpoints, parameters,
  and provider-specific behavior.
- `load`, `store`, `build`, `spawn`, `stdin`, `stop`, the five filesystem tools, and the
  configured Web tools are descriptor-addressed handlers,
  not Models. ContextDescriptor calls use the same invocation record and add a
  frame; connected handlers return one standing value Address directly.
- `compiler/link.ts` is shared by first start and live builds: it resolves a
  RelocatableGraph into Addresses and erases every source symbol.
- `compiler/source-format.ts` is one source frontend; `composition/source.ts`
  only reads its boot containers. Every
  Markdown source Block contains one or more definitions with `name`,
  `description`, `parameters`, and `tools`; its body compiles to the model system Block. File names and
  directories are only source containers. The root ContextDescriptor is supplied
  explicitly to the compiler.

A running shell uses the same frontend and linker without restarting the
machine:

```text
write_file(source text) -> Source Address
build(all Source Addresses) -> main ContextDescriptor Address
call(sha256:root, value | sha256:argument) -> frame
return(value | sha256:result) -> caller result
```

`build` links directly into the standing append-only Memory. It creates no
runtime Bundle or program registry. Equal sources derive the same root Address;
an edit derives a new closure, and both versions remain callable while reachable.
The seed exposes an ordinary `language` ContextDescriptor whose system is the
on-demand guide for this cycle; its source name is resolved and erased by the
same linker as every other direct tool.
At the Model boundary only an exact `sha256:<64 lowercase hex>` string is a
reference. It must name a visible Block. Every other string or JSON value is
data; references nested in JSON become direct edges of its argument Block. The
execution graph records only Addresses.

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

## Host boundaries

`BERRY_DIR` selects durable machine state and `BERRY_WORKSPACE` selects the
filesystem root exposed to Computer and file tools. File admission is bounded
by `BERRY_FILE_BYTES` (default 16777216), `BERRY_FILE_ENTRIES` (10000), and
`BERRY_FILE_DEPTH` (64). Runtime source builds are bounded by
`BERRY_BUILD_SOURCES` (1024) and `BERRY_BUILD_BYTES` (16777216). HTTP waits use
`BERRY_WEB_TIMEOUT_MS` (30000) and GET
bodies use `BERRY_WEB_BYTES` (16777216). `web_fetch` is always connected;
`web_search` is connected only when `SERPER_API_KEY` stands.
Connected-tool result projection and each `load` span are bounded by
`BERRY_RESULT_BYTES` (16384); larger immutable Blocks remain addressable and
are read through successive offsets.

## Verification

Requires Node 24 or newer.

```sh
npm run arch
npm run check
npm run eval:core
npm run eval:processor -- minimax-m3
npm run eval:workflow -- minimax-m3 gpt-5-mini glm-5.3
```

`eval:core` is deterministic and includes runtime source compilation followed
by an addressed call and an addressed Computer tool that is never mistaken for
a Model. `eval:processor` additionally exercises configured live models. The seed
frontend compiles the explicit `shell` root and its direct OS ContextDescriptor
dependencies into the initial closed Bundle; source symbols and file locations
do not enter runtime Memory. `eval:workflow` separately compiles the isolated
`tests/fixtures/workflow` program and starts its `workflow` root in a fresh
Machine for every selected model. It verifies nested fanout, incremental joins,
load, store, terminal return, and the artifact without adding evaluation code
to the operating-system seed.
