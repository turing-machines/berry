# Routine format

A routine is a piece of text: a Markdown file with a small frontmatter, whose body
is the instruction. It is written once, in natural language, and runs on any
assembly whose models satisfy it. Its adaptation to a particular model is
derived during compilation ([compile](../machine/compile/LAWS.md), stage 1);
authors write only the source.

Exact logic is not a routine. It is a code component in a bundle, and routines
reach it by name like any other tool.

## Frontmatter

```markdown
---
name: research
description: Research a question on the web and return findings with sources.
input:
  type: object
  required: [question]
  properties:
    question: { type: string, description: The question to research }
output:
  type: object
  required: [answer, sources]
  properties:
    answer:  { type: string }
    sources: { type: array, items: { type: string } }
model: { class: generator, select: { tier: main }, effort: high }
tools: [web_search, web_fetch, summarize]
---
Research the question. Prefer primary sources, and cite every claim.
```

| Field | Required | Meaning | When omitted |
|---|---|---|---|
| `name` | yes | The name callers use. Letters, digits, `_` and `-`, at most 64 characters, so it is a valid tool name. | — |
| `description` | yes | When to use it. A calling model sees it as the tool's description, and a loading model sees it in the index. | — |
| `input` | no | JSON Schema for the argument. It is checked at admission. | The argument is plain text, and may be absent. |
| `output` | no | JSON Schema for the final answer. It is checked when the model stops. | The final answer is the model's text when it stops. |
| `model` | no | What model the routine needs: `class`, `needs`, `effort`, `select` ([MODELS.md](../machine/components/MODELS.md)). It never names a provider, a wire id or a host. | The assembly's default generator. |
| `tools` | no | What the routine may use: other routines, tools from adapters, built-ins, code components. Entries are names. | Nothing. There is no implicit prelude. |

`name`, `description`, `input` and `output` are the routine's tool definition, the same structure every tool has ([TOOLS.md](../machine/components/TOOLS.md)). `model`, `tools` and the text are its body.

The body after the frontmatter is the routine's text.

## Rules

1. **One routine per file.** Read from a file, the file name must be `<name>.md`,
   and a mismatch is refused. In the history there is no file, and the name lives
   in the text itself.
2. **The frontmatter is data.** Nothing in it executes. There are no expressions,
   hooks or templates. It is read by the machine's own strict YAML reader, which
   resolves values by the YAML 1.2 core schema, so `no` stays text. The reader
   refuses anchors, aliases, tags, several documents in one file, repeated keys,
   and a plain value that wraps onto a second line. A long value is written as a
   block scalar (`|` or `>`) or quoted on one line.
3. **Strict.** An unknown or misspelled field is refused, never ignored. Defaults
   come only from omission; an explicit invalid value is refused.
4. **Schemas are JSON Schema only,** limited to the part listed in
   [TOOLS.md](../machine/components/TOOLS.md). There is no shorthand
   notation, because it would be a second spelling of the same thing. A schema
   checks shape, never meaning.
5. **Names resolve at installation.** A name in `tools` resolves to exactly one
   thing, looked for in this order:
   1. a routine of the same bundle;
   2. a routine of a declared dependency;
   3. a tool the assembly provides through an adapter;
   4. a built-in.

   An ambiguous or unknown name is refused. Once resolved, a reference is an
   address, so a changed routine is a new routine. A built-in's name, such as
   `start`, cannot be taken by a component.
6. **Authority is not declared here.** `tools` says what a routine may use. What a
   running session may actually reach is its permissions, which control checks at
   dispatch ([control](../machine/control/LAWS.md)).

## Uses

The caller chooses how a routine is used, at the moment it uses it. The routine
itself does not declare a mode. A routine listed in `tools` is offered to the model
as a tool, and its tool definition also shows its address.

A tool call is one invocation, `invoke(target address, argument)`, whatever the
target is. Only the executor differs:

- **An adapter tool or a code component** performs the call and returns the result.
- **A routine** makes control open a child session. The routine's owner runs it,
  and the child's final answer is the result.

The calling model cannot tell a sub-agent from an HTTP request. Both are tools.

| Use | How | What happens | What applies |
|---|---|---|---|
| **Tool call** | The model calls the routine like any other tool. | A child session opens, with the routine's text as its system prompt and the argument as its first user message. The child's final answer is the result of the call. | `input`, `output`, `model`, `tools` |
| **Start** | The built-in `start`, with the name of a routine the caller lists and an argument. | The same child session opens. The result is an immediate receipt naming the session. The child's final answer arrives later as a message to the caller, naming that session. | `input`, `output`, `model`, `tools` |
| **Load** | The built-in `load`, with any address. | `load` is the plain read of the history. The content at the address arrives as a tool result, whatever it is: a routine's text, a file, a page, an earlier result. Loading a routine is just loading its address. | — |

- **Loaded routines bring their tools.** When the content brought in by `load` is a
  routine definition, compilation offers that routine's tools from then on,
  within the session's permissions ([compile](../machine/compile/LAWS.md), law 7).
  Nothing else about the routine applies: no input, output or model.
- **Built-ins must be listed.** `start` and `load` are offered only when they appear
  in `tools`, like any other tool.
- **Why start exists.** Native tool calling needs a result for every call before the
  model speaks again. A call to long work would therefore hold the caller for its
  whole duration. `start` answers at once, so a conversation stays responsive
  while a task runs.

## The argument and the answer

- **With `input`.** The argument is JSON. It is validated at admission and rendered
  once as the first user message.
- **Without `input`.** A text argument becomes the first user message. With no
  argument, the session starts without one. When a model calls such a routine as a
  tool, compilation offers a single optional `text` parameter, because native tool
  calling needs an object.
- **With `output`.** The final answer must match the schema. A mismatch is refused
  back into the same session, carrying the field error and the schema, and the
  model corrects itself within its budget. If the target model supports native
  structured output and no tools are offered on that step, compilation uses it.
  Otherwise the schema travels in the instruction.
- **Without `output`.** The final answer is text.
- **A root never returns.** A session that answers no call has no one to return
  to. Its final answer stays in the conversation, and the session waits for the
  next message.
- **Results follow their answer.** The routine asks its model again only after
  every call of the previous answer has settled. A message that arrives
  meanwhile follows the answer and its results.

## Model classes

The class in `model` changes what the answer is, not only where the routine runs.

- **generator** (the default). Text, calls, or media.
- **classifier.**
  - The answer is a typed decision with probabilities: a choice among options, a
    score, or a probability.
  - `output` declares the questions:
    - a choice is a string field with `enum`;
    - a probability is a number from 0 to 1;
    - a score is an integer range.
  - The body and the field descriptions carry the criteria.
  - A classifier calls no tools, so its `tools` must be empty.
  - Its limits (options, levels, window) must fit the bound model's `classify`
    block.
- **realtime.** The routine runs a duplex session: the model listens and speaks. Its
  input arrives from the channel the assembly routes to it, and it may use its
  `tools` during the conversation.

## Examples

A routine that takes text and returns text:

```markdown
---
name: summarize
description: Summarize a text the caller gives.
---
Summarize the text in five sentences.
```

A classifier:

```markdown
---
name: completion
description: Judge whether a task's result completes its request.
input:
  type: object
  required: [request, result]
  properties:
    request: { type: string }
    result:  { type: string }
output:
  type: object
  properties:
    covered:    { type: number, minimum: 0, maximum: 1, description: The result addresses every part of the request. }
    unfinished: { type: number, minimum: 0, maximum: 1, description: The result announces a next step that will never run. }
model: { class: classifier }
---
Judge the result only against the request as written.
```

A guide meant to be loaded:

```markdown
---
name: writing-guide
description: How to write replies to the person. Load it before writing anything long.
tools: [web_fetch]
---
Write short paragraphs. Lead with the answer.
```

## What the format deliberately leaves out

- **Replaced by fields:** `parameters` and `returns` are replaced by `input` and
  `output`; `questions` is replaced by classifier fields in `output`.
- **Replaced by tool calls, `start` and `load`:** `session`, `wait`, lifecycle hooks such as
  `on_stop` and `on_start`, `effects`, compile-time inclusion, and references
  embedded in the body.
- **Not a routine concern:** compaction and window settings belong to the machine.
- **Refused outright:** several routines in one file, expressions, and schema
  shorthand.

A routine that needs one of these composes it from tool calls, `start` and `load`. If
that is impossible, the need is a law of the machine, and it goes to the laws,
not into this format.
