---
title: Routines
description: Write Markdown, JavaScript, TypeScript or Python routines and connect them through calls and ports.
---

A routine is a callable task. Its package selects the default target in `main` and exposes additional targets in `entries`. Use Markdown for a model step and code for deterministic work, branching and orchestration. [Packages](/packages#read-a-manifest)

## Start with one task

In the project created by `berry init`, replace `agent.md` with the following text.

```markdown title="agent.md"
Summarize the supplied text in one sentence. Preserve its main claim.
```

```sh
berry run . --input "The first run completed. The second is still running."
```

## Frontmatter fields

The Markdown body supplies the instructions. YAML frontmatter can declare `name`, `description`, `kind`, `inputSchema`, `outputSchema`, `tools`, `deferredTools`, `stream`, `interactive` and [model selection and configuration](/models#three-level-model-resolution). `deferredTools` declares granted tools whose schemas load on demand via native provider tool search (where supported, falling back to full declarations elsewhere) to keep the active tool prefix compact; a tool cannot appear in both `tools` and `deferredTools`. `inputSchema` and `outputSchema` are JSON Schema objects. For a finite decision, set `kind: classification` and describe the alternatives in the output schema. Classification returns a finite decision in one call. It rejects tools, streaming and interactive input. Generation supports all three and can also constrain the answer with an output schema. Embedding is a separate model operation. The Markdown runner accepts `generation` and `classification` as its two kinds.

```markdown title="priority.md"
---
kind: classification
description: Choose the handling queue for a support request.
outputSchema:
  type: string
  enum:
    - urgent
    - routine
---
Return urgent when the customer describes an ongoing outage. Otherwise return routine.
```

## Write agent logic in code

A JavaScript, TypeScript or Python function receives the input and can take the execution context as its second argument. The host selects a runner for the target. The built-in code runners execute through the Runner Protocol. JavaScript exposes the invocation's remaining call and time budgets as `ctx.remainingCalls` and `ctx.remainingTimeMs`. Python exposes `ctx.remaining_calls` and `ctx.remaining_time_ms`. A replay uses the budget snapshot from the original invocation. Access to external effects depends on the host and the call's grants.

The local JavaScript runner starts Node with read access to package files and prepared dependencies. File writes, network connections and subprocesses require appropriate host tools. The Python runner launches the selected interpreter in isolated mode (`-I`). The host determines the operating-system isolation for each worker. See [dependencies](/packages#third-party-npm-and-python-dependencies) and [Computer placement](/sandboxes#where-commands-run).

For a model-free example, create just these two files in a new directory. A code package links local Markdown routines, so keeping the starter `agent.md` in this project would require a model.

```json title="berry.json"
{
  "name": "example.greet",
  "main": "greet.mjs#greet"
}
```

```js title="greet.mjs"
export function greet(input) {
  return {message: "Hello, " + input.name + "!"}
}

greet.description = "Greet the named person."
greet.input = {
  type: "object",
  properties: {name: {type: "string"}},
  required: ["name"],
  additionalProperties: false,
}
```

When a Markdown routine offers this function as a tool, the model receives its description and JSON Schema, including the required `name` argument. The JavaScript runner reads `description`, `input` and `output` from the export. TypeScript annotations are erased at execution. A tool whose `input` or `inputSchema` is a plain `string` (without `enum` or `const`, such as `files_edit`) stays provider-agnostic: provider adapters project it natively to custom string tool calls where supported and wrap it automatically elsewhere.

```sh
berry run . --input '{"name":"Ada"}'
```

## Let the routine choose when to call

List tools in Markdown frontmatter, one per line. A tool may be a native operation, a host facility, a local function such as `./tools.mjs#lookup` or a dependency entry such as `berry.ui/gen_ui`. The runner obtains the tool's contract when the host links the package. [Runtime tools](/tools) · [Host tools](/external-tools)

In code, `await ctx.call(binding, input)` returns a child handle. Its `wait()` returns the outcome. For example, save `priority.md` from above, set `main` to `"route.mjs#route"` and add `"priority": "priority.md"` to `entries`. Select a [classification model](/models#choose-a-model).

```js title="route.mjs"
export async function route(request, ctx) {
  const child = await ctx.call("priority", request)
  const outcome = await child.wait()
  if (outcome.status !== "completed") throw new Error(JSON.stringify(outcome))
  return {queue: outcome.value, request}
}
```

Try `berry run . --input "Production is down"`. The result includes the original request and a queue chosen from `urgent` and `routine`. To run independent checks together, [start two child calls before waiting](/calls#start-two-calls-and-collect-their-results).

## Wait for input before calling a model

A code routine can read a message with `await ctx.io.read()`, inspect `done` and `value`, then call a child. Publish intermediate output with `await ctx.io.write(value)`. The runner can replay an async function from the beginning when a context operation resumes. It supplies the recorded results of earlier operations. Derive file paths and state keys that cross a wait from stable inputs, such as the call ID or a content digest. A coordinator can also return an explicit continuation with its next handler and state. [Restart walkthrough](/recovery#try-a-runtime-restart)

A Markdown routine with `stream: true` publishes answer fragments. Set `interactive: true` for a continuing model conversation. Input accepted on its port during model generation or tool execution can be incorporated before the turn finishes. [Ports](/ports) · [Observe a session](/sessions#observe-and-continue)
