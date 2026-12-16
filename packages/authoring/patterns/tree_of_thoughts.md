---
name: patterns.tree_of_thoughts
description: Expand, evaluate and prune alternative partial solutions in a search tree.
---
## Intent

Explore alternatives before committing to an early reasoning choice.

## When to use

Use when partial solutions can be evaluated and search has an explicit expansion budget.

## Participants and flow

A controller owns the frontier and parent relationships. Generators propose child candidates. Evaluators score them. Code applies the chosen search strategy, termination and pruning rules.

## Native example

This is one expansion, invoked by a bounded search controller. expand_node returns an array. evaluate_node returns the declared score/status. The controller retains frontier, parents, visited candidates and terminal evidence.

```js title="example_tree_of_thoughts.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const children = await invoke('expand_node', {request: input.request, node: input.node})
  const evaluated = await Promise.all(children.map(async candidate => ({
    candidate, assessment: await invoke('evaluate_node', {request: input.request, candidate}),
  })))
  return {parent: input.node, children: evaluated}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Branching increases calls and storage. A heuristic can prune the correct path. Separate searching over candidate data from effects on an external environment; discarding a node does not undo an action.

## Combinations

`patterns.graph_of_thoughts`, `patterns.lats`, `patterns.best_of_n`. Use choose_pattern with a name to load its exact guide.

## Source

[Tree of Thoughts: Deliberate Problem Solving with Large Language Models](https://arxiv.org/abs/2305.10601). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
