---
name: patterns.rewoo
description: Plan dependent tool calls before observations, execute the plan and synthesize the evidence.
---
## Intent

Avoid a new planning inference for each predictable tool operation.

## When to use

Use when the needed evidence and its dependencies can be anticipated from the request.

## Participants and flow

Planner emits a blueprint with references to future results. A deterministic executor resolves those references and performs granted operations. Solver reads the original request, blueprint and actual evidence.

## Native example

plan_evidence returns the declared blueprint schema. execute_blueprint is a supplied code routine, not an ambient evaluator; it validates references and maps operation names to declared Tools. solve_evidence accepts complete evidence including failures.

```js title="example_rewoo.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const plan = await invoke('plan_evidence', input)
  const evidence = await invoke('execute_blueprint', {request: input, plan})
  return await invoke('solve_evidence', {request: input, plan, evidence})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A blueprint may be unsuitable when the environment is initially unknown. Distinguish unresolved dependencies and tool failures from successful evidence. The executor cannot grant operations named by a generated plan.

## Combinations

`patterns.plan_and_solve`, `patterns.llm_compiler`, `patterns.react`. Use choose_pattern with a name to load its exact guide.

## Source

[ReWOO: Decoupling Reasoning from Observations](https://arxiv.org/abs/2305.18323). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
