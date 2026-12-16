---
name: patterns.mixture_of_agents
description: Build layers of model responses where each layer uses the previous layer's outputs.
---
## Intent

Synthesize complementary strengths of several model responses.

## When to use

Use when multiple candidate answers contain useful parts that an aggregator can combine.

## Participants and flow

Several proposers produce independent outputs. Each next-layer routine receives the full prior layer as auxiliary input. An aggregator produces the final answer.

## Native example

propose_left and propose_right are supplied routines with compatible output contracts. aggregate_layer receives both outputs. Additional layers repeat this topology under the same execution allowance.

```js title="example_mixture_of_agents.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const proposals = await Promise.all([
    invoke('propose_left', input),
    invoke('propose_right', input),
  ])
  return await invoke('aggregate_layer', {request: input, proposals})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Aggregation can blend incompatible answers or amplify correlated errors. Preserve attribution and allow the aggregator to reject proposals. This is response-level composition, distinct from a neural mixture-of-experts model.

## Combinations

`patterns.parallelization`, `patterns.graph_of_thoughts`, `patterns.multiagent_debate`. Use choose_pattern with a name to load its exact guide.

## Source

[Mixture-of-Agents Enhances Large Language Model Capabilities](https://arxiv.org/abs/2406.04692). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
