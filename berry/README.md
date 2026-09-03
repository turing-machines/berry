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
  fanout concurrently, and joins results in recorded order.
- `world/world.ts` is the serialized outside door for operator input,
  cancellation, observation, and graph exchange.
- `adapters/chat-model.ts` lowers Context to one OpenAI-compatible request and
  raises its response to Generation; provider notation does not enter Processor.
- A host capability can implement the same Model port for one exact system
  Address, so external work uses the existing closed-call law rather than a
  second instruction family.
- `link.ts` exists before runtime: it resolves source symbols into Addresses
  and erases the symbols.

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
npm run eval:core
npm run eval:processor -- minimax-m3
```

`eval:core` is deterministic. `eval:processor` additionally exercises the same
Processor against configured live models. Set `BERRY_EVAL_TRACE=1` to print the
Memory and execution traces.

The former namespace, Tree, Payload, declaration, epoch, ToolPort, and
Processor-loop implementations are intentionally not compatibility surfaces.
The current seed compiler links the operating system text with one command
call-gate. Additional programs and presentation clients must be rebuilt as
source and projections over the new layers rather than bridged to old APIs.
