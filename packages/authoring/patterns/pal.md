---
name: patterns.pal
description: Generate a program for a reasoning problem and delegate computation to an interpreter.
---
## Intent

Separate interpretation of a problem from exact arithmetic or symbolic computation.

## When to use

Use when a generated program can express the solution and a suitable execution capability is granted.

## Participants and flow

A model translates the original problem into source. An interpreter executes it. A formatter returns the observed answer.

## Native example

execute_program is a supplied routine or granted Tool accepting request and source and returning the observed computation. Its actual language and capabilities must be included in the generator's instructions.

```markdown
---
name: write_program
description: Translate a problem into a program for execution.
config:
  max_output_tokens: 2048
---
Generate a program solving the supplied problem using the interpreter contract.
Return only its source. Preserve the problem's units and constraints.
```

The code routine preserves the caller's original request and passes the resulting object to the named successor.

```js title="example_pal.mjs"
async function prepare(request, ctx) {
  const result = await (await ctx.call('write_program', request)).wait()
  if (result.status !== 'completed') throw new Error(JSON.stringify(result))
  return {request, source: result.value}
}

export async function main(input, ctx) {
  const value = await prepare(input, ctx)
  const result = await (await ctx.call('execute_program', value)).wait()
  if (result.status !== 'completed') throw result
  return result.value
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A program can execute correctly while representing the wrong problem. Validate assumptions and meaningful cases separately. The interpreter is an explicit resource, not an implicit native language feature.

## Combinations

`patterns.code_act`, `patterns.chain_of_thought`, `patterns.critic`. Use choose_pattern with a name to load its exact guide.

## Source

[PAL: Program-aided Language Models](https://arxiv.org/abs/2211.10435). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
