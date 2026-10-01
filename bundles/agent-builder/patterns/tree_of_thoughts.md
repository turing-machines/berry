---
name: patterns.tree_of_thoughts
title: Tree of Thoughts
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

```markdown
---
name: example_tree_of_thoughts
description: Expand and evaluate one selected search node.
language: javascript
input:
  type: object
tools:
  - expand_node
  - evaluate_node
---
export default async function(input, tools) {
  const children = await tools.expand_node({request: input.request, node: input.node})
  const evaluated = await Promise.all(children.map(async candidate => ({
    candidate, assessment: await tools.evaluate_node({request: input.request, candidate}),
  })))
  return {parent: input.node, children: evaluated}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Branching increases calls and storage. A heuristic can prune the correct path. Separate searching over candidate data from effects on an external environment; discarding a node does not undo an action.

## Combinations

`patterns.graph_of_thoughts`, `patterns.lats`, `patterns.best_of_n`. Use choose_pattern with a name to load its exact guide.

## Source

[Tree of Thoughts: Deliberate Problem Solving with Large Language Models](https://arxiv.org/abs/2305.10601). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
