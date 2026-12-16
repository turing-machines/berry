---
name: patterns.prompt_chaining
description: Pass one routine's result to the next fixed stage.
---
## Intent

Separate a predictable task into focused transformations.

## When to use

Use when the stages and their order are known in advance.

## Participants and flow

A model routine can set `to` to pass its result directly to the next routine. The code below calls each stage explicitly so it can include the original request.

## Native example

`write_report` accepts the original request and the extracted facts.

```markdown
---
name: extract_report_facts
description: Extract facts before the writing stage.
config:
  max_output_tokens: 2048
---
Extract the relevant facts from the supplied material. Preserve uncertainty.
```

The code routine preserves the caller's original request and passes the resulting object to the named successor.

```js title="example_prompt_chaining.mjs"
async function prepare(request, ctx) {
  const result = await (await ctx.call('extract_report_facts', request)).wait()
  if (result.status !== 'completed') throw new Error(JSON.stringify(result))
  return {request, facts: result.value}
}

export async function main(input, ctx) {
  const value = await prepare(input, ctx)
  const result = await (await ctx.call('write_report', value)).wait()
  if (result.status !== 'completed') throw result
  return result.value
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Later quality depends on earlier outputs. Validate intermediate contracts and preserve source references when checks require original evidence. A next chain remains under the same invocation allowances.

## Combinations

`patterns.plan_and_solve`, `patterns.routing`, `patterns.evaluator_optimizer`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
