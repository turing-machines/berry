---
name: patterns.graph_of_thoughts
description: Combine and refine intermediate solutions with explicit dependency edges.
---
## Intent

Reuse and merge useful intermediate results across multiple reasoning paths.

## When to use

Use when alternatives contribute complementary information that can be synthesized.

## Participants and flow

The controller keeps a graph of result identities and dependencies. Generation creates nodes; merge and refinement routines consume selected predecessors; evaluation retains their evidence.

## Native example

This is one graph transformation. input.parents contains exact identified candidate values. A supplied controller validates graph references and decides which transformations to perform next.

```js title="example_graph_of_thoughts.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const candidate = await invoke('merge_results', {request: input.request,
    parents: input.parents})
  const assessment = await invoke('evaluate_merge', {request: input.request,
    parents: input.parents, candidate})
  return {parents: input.parents.map(item => item.id), candidate, assessment}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Merging conflicting claims can hide disagreement. Keep source identities and unresolved contradictions. A data graph is distinct from the runtime's execution history and does not create a second scheduler.

## Combinations

`patterns.tree_of_thoughts`, `patterns.mixture_of_agents`, `patterns.prompt_chaining`. Use choose_pattern with a name to load its exact guide.

## Source

[Graph of Thoughts: Solving Elaborate Problems with Large Language Models](https://arxiv.org/abs/2308.09687). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
