# Compile

Compilation turns what the machine knows into what one model is shown. It sits in
the ring around [the runner](../runner/LAWS.md). The runner never compiles: a compiled
context is only the argument of a call.

## Three stages

| Stage | From → to | When | Where |
|---|---|---|---|
| **1. For a model** | A routine's source becomes a variant for one model: an instruction and a tool set adapted to it. | When the assembly changes a model (rare). | The assembly controller. A variant is accepted only after its evals pass. |
| **2. Context** | The history plus the owner's state become a vendor-neutral context: instructions, messages, tool definitions, the window with folded items, and "shown in part" notes. | Every step. | This ring, `machine/compile`. |
| **3. Target format** | The context becomes the provider's wire format, with cache hints: Anthropic Messages, OpenAI Responses, Gemini, Chat Completions, classifier decisions, realtime session configuration. | Every step. | The provider's adapter, `adapters/<provider>/compile`. The target format is that provider's dialect. |

**What each stage is for:**

- **Stage 1** is where portability lives. The source travels; the variant is
  derived from it and must pass acceptance.
- **Stage 2** is the same for every model.
- **Stage 3** belongs to each target.

## The neutral context

A context is a block with five parts, each by address or plain value:

| Part | What it is |
|---|---|
| `instructions` | The routine's text, as a text block. |
| `tools` | The tool definitions offered, in order. |
| `items` | The last link of the item chain. |
| `output` | The schema the final answer must match, if any. |
| `effort` | The effort the routine asks for, if any. |

Items are the conversation:

- **`user`**: something that arrived, with the source the runner stamped on it.
  The argument is the first one.
- **`assistant`**: a generator's answer as its adapter decoded it. It holds the
  text, the tool calls with the model's own ids, why it stopped, and what served
  it.
- **`tool_result`**: the result of one tool call, matched to the model's call id
  (Anthropic `tool_result`, OpenAI `call_id`).

A link of the chain names the link before it and the items one step appended.
Consecutive steps therefore share every earlier link. No item is copied, and the
prefix stays byte-stable.

## Laws

1. **Deterministic.** The same history and the same target produce the same bytes.
2. **Recorded before dispatch.** The step records the compiled request before
   the runner dispatches it. The request's address is the idempotency key. A retry
   after a crash receives the same answer instead of paying for a new generation.
3. **Stable prefix.** Compilation keeps the committed part of the context
   byte-stable so the prompt cache can hit. The target stage adds the cache hints
   (`cache_control`, `prompt_cache_key` and the like).
4. **Lossless by reference.** A folded item stays in the context as its address
   and can be brought back with a load.
5. **Compilation decides no meaning.** A policy routine decides what to fold;
   compilation only carries out the decision.
6. **Target capabilities are declared.** Compilation never sends what the target
   cannot take. For example, an image sent to a model without vision becomes a
   label, never raw bytes.
7. **Offered tools are exactly what the routine declares, plus the tools of any
   routine definition it has loaded.** A catalog too large to offer, such as a registry of thousands of
   tools, is never inlined. It is reached through a search tool whose result is
   tool definitions, and a definition loaded that way is appended after the
   stable prefix.

## One model step

1. The session's owner compiles the context (`machine/compile`).
2. A step records the call carrying that context, and the runner dispatches it.
3. The provider's adapter compiles the context into its target format and
   performs the call.
4. The result returns to the history.

None of the four parts knows more than it needs about the others.
