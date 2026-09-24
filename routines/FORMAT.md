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
input_schema:
  type: object
  required: [question]
  properties:
    question: { type: string, description: The question to research }
output_schema:
  type: object
  required: [answer, sources]
  properties:
    answer:  { type: string }
    sources: { type: array, items: { type: string } }
model: { class: generator, select: { tier: main }, effort: high }
tools: [web_search, web_fetch, summarize]
hooks: { Stop: [cite_check] }
---
Research the question. Prefer primary sources, and cite every claim.
```

| Field | Required | Meaning | When omitted |
|---|---|---|---|
| `name` | yes | The name callers use. Letters, digits, `_` and `-`, at most 64 characters, so it is a valid tool name. | — |
| `description` | yes | When to use it. A calling model sees it as the tool's description, and a loading model sees it in the index. | — |
| `input_schema` | no | JSON Schema for the argument. It is checked at admission. | The argument is plain text, and may be absent. |
| `output_schema` | no | JSON Schema for the final answer. It is checked when the model stops. | The final answer is the model's text when it stops. |
| `model` | no | What model the routine runs on: `class`, `needs`, `effort`, `select` ([MODELS.md](../machine/components/MODELS.md)). The class decides how the routine runs (see [Model classes](#model-classes)). It never names a provider, a wire id or a host. | A generator: the one labelled `default`, or else the assembly's only generator. |
| `tools` | no | What the routine may use: other routines, tools from adapters, built-ins, code components. Entries are names. | Nothing. There is no implicit prelude. |
| `hooks` | no | Tools called at an event of the routine's run, by event name. Only `Stop` exists yet (see [Hooks](#hooks)). Entries are names, resolved like `tools`. | No hooks. |

`name`, `description`, `input_schema` and `output_schema` are the routine's tool definition, the same structure every tool has ([TOOLS.md](../machine/components/TOOLS.md)). `model`, `tools`, `hooks` and the text are its body.

The body after the frontmatter is the routine's text.

## Rules

1. **One routine per file.** Read from a file, the file name must be `<name>.md`,
   and a mismatch is refused. In the history there is no file, and the name lives
   in the text itself.
2. **The frontmatter is data.** Nothing in it executes. There are no expressions
   or templates, and a hook names a tool, never code. It is read by the machine's own strict YAML reader, which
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
5. **Names resolve at installation.** A name in `tools` or `hooks` resolves to exactly one
   thing, looked for in this order:
   1. a routine of the same bundle;
   2. a routine of a declared dependency;
   3. a tool the assembly provides through an adapter;
   4. a built-in.

   An ambiguous or unknown name is refused. Once resolved, a reference is an
   address, so a changed routine is a new routine. A built-in's name, such as
   `start`, cannot be taken by a component.
6. **Authority is not declared here.** `tools` says what a routine may use. What a
   running session may actually reach is its permissions, which the runner checks
   at dispatch ([runner](../machine/runner/LAWS.md)).

## Uses

The caller chooses how a routine is used, at the moment it uses it. The routine
itself does not declare a mode. A routine listed in `tools` is offered to the model
as a tool, and its tool definition also shows its address.

A tool call is one invocation, `invoke(target address, argument)`, whatever the
target is. Only what answers it differs:

- **An adapter tool or a code component** performs the call and returns the result.
- **A routine** makes the runner open a child session. The routine's policy runs it,
  and the child's final answer is the result.

The calling model cannot tell a sub-agent from an HTTP request. Both are tools.

| Use | How | What happens | What applies |
|---|---|---|---|
| **Tool call** | The model calls the routine like any other tool. | A child session opens, with the routine's text as its system prompt and the argument as its first user message. The child's final answer is the result of the call. | `input_schema`, `output_schema`, `model`, `tools` |
| **Start** | The built-in `start`, with the name of a routine the caller lists and an argument. | The same child session opens. The result is an immediate receipt naming the session. The child's final answer arrives later as a message to the caller, naming that session. | `input_schema`, `output_schema`, `model`, `tools` |
| **Load** | The built-in `load`, with any address. | `load` is the plain read of the history. The content at the address arrives as a tool result, whatever it is: a routine's text, a file, a page, an earlier result. Loading a routine is just loading its address. | — |

- **Loaded routines bring their tools.** When the content brought in by `load` is a
  routine definition, compilation offers that routine's tools from then on,
  within the session's permissions ([compile](../machine/compile/LAWS.md), law 7).
  Nothing else about the routine applies: no schemas and no model.
- **Built-ins must be listed.** `start` and `load` are offered only when they appear
  in `tools`, like any other tool.
- **Why start exists.** Native tool calling needs a result for every call before the
  model speaks again. A call to long work would therefore hold the caller for its
  whole duration. `start` answers at once, so a conversation stays responsive
  while a task runs.

## The argument and the answer

- **With `input_schema`.** The argument is JSON. It is validated at admission and rendered
  once as the first user message.
- **Without `input_schema`.** A text argument becomes the first user message. With no
  argument, the session starts without one. When a model calls such a routine as a
  tool, compilation offers a single optional `text` parameter, because native tool
  calling needs an object.
- **With `output_schema`.** The final answer must match the schema. A mismatch is refused
  back into the same session, carrying the field error and the schema, and the
  model corrects itself within its budget. If the target model supports native
  structured output and no tools are offered on that step, compilation uses it.
  Otherwise the schema travels in the instruction.
- **Without `output_schema`.** The final answer is text.
- **A root never returns.** A session that answers no call has no one to return
  to. Its final answer stays in the conversation, and the session waits for the
  next message.
- **Results follow their answer.** The routine asks its model again only after
  every call of the previous answer has settled. A message that arrives
  meanwhile follows the answer and its results.

## Hooks

A hook is a tool the routine's policy calls at an event of the run, named as
Claude Code names its hook events. Any tool can be a hook: code, a routine with
a prompt, or code that composes other routines, such as a classifier. Hooks are
ordinary calls, so each one is recorded in the history.

**`Stop`** fires when the model gives a final answer, after the answer has
passed `output_schema`. Each Stop hook receives:

```json
{ "hook_event_name": "Stop", "goal": "…", "last_assistant_message": "…", "stop_hook_active": false }
```

- `goal` is the routine's argument: JSON when it is JSON, text otherwise.
- `last_assistant_message` is the text of the final answer.
- `stop_hook_active` is true when the routine is already working on because a
  Stop hook blocked it.

A hook answers `{ "decision": "block", "reason": "…" }` to keep the routine
working: the reason enters the same session as a user message, and the model is
asked again. Any other answer lets the routine stop. A hook that fails, or
answers in any other shape, never blocks, as in Claude Code. The loop is bounded
by the session's budget and deadline; when they refuse the next model call, the
session fails and names why, and the last answer stays in the history. It is
never passed off as done.

A routine hooked to Stop must converse, so it runs on a generator. A routine
that is a hook declares an `output_schema` for the decision when it returns
JSON.

## Model classes

The class in `model` decides what the routine runs on and how it runs. The
routine's policy reads it from the frontmatter, and the assembly binds the
routine only to a model of that class; a routine that needs a class the
assembly does not bind is refused at installation, never met by another model.

- **generator** (the default). The routine converses. Its model answers with
  text, tool calls or media; each tool call is a call to that tool, and the
  model is asked again once every result is in. Only a routine on a generator
  lists `tools`.
- **Every other class answers once.** A classifier, reranker, embedder,
  transcriber, speaker or recognizer is called once with the compiled context,
  and its answer, checked against `output_schema`, is the routine's return. A
  model that answers once cannot be asked to correct itself, so an answer
  outside the schema fails the session with the reason.
- **classifier.**
  - The answer is a typed decision with probabilities: a choice among options, a
    score, or a probability.
  - `output_schema` declares the questions:
    - a choice is a string field with `enum`;
    - a probability is a number from 0 to 1;
    - a score is an integer range.
  - The body and the field descriptions carry the criteria.
  - Its limits (options, levels, window) must fit the bound model's `classify`
    block.
- **realtime.** A realtime model holds a duplex session: it listens and speaks,
  and its input arrives from the channel the assembly routes to it. No routine
  runs on one yet, so such a routine is refused.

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
input_schema:
  type: object
  required: [request, result]
  properties:
    request: { type: string }
    result:  { type: string }
output_schema:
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

- **Replaced by fields:** `parameters` and `returns` are replaced by
  `input_schema` and `output_schema`; `questions` is replaced by classifier
  fields in `output_schema`.
- **Replaced by tool calls, `start` and `load`:** `session`, `wait`, `effects`,
  compile-time inclusion, and references embedded in the body.
- **Replaced by `hooks`:** lifecycle callbacks such as `on_stop`; a hook is a
  tool, never code in the frontmatter.
- **Not a routine concern:** compaction and window settings belong to the machine.
- **Refused outright:** several routines in one file, expressions, and schema
  shorthand.

A routine that needs one of these composes it from tool calls, `start` and `load`. If
that is impossible, the need is a law of the machine, and it goes to the laws,
not into this format.
