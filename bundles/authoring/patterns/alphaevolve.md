---
name: patterns.alphaevolve
title: Evolutionary Search (AlphaEvolve)
description: Evolve a population of programs using measured evaluator feedback.
---
## Intent

Discover improved programs when a concrete objective can be evaluated automatically.

## When to use

Use for optimization tasks with reproducible execution, validity checks and a meaningful fitness measure.

## Participants and flow

Select parents from retained candidates, propose a code change, evaluate the exact resulting program, and retain eligible candidates and measurements for future selection.

## Native example

A population owner stores exact candidates and evaluator versions, chooses replacements and bounds rounds. evaluate_program executes the candidate in the required isolated environment; its result distinguishes correctness from fitness.

```markdown
---
name: example_alphaevolve
description: Propose and measure one evolutionary candidate.
language: javascript
input:
  type: object
tools:
  - select_parents
  - propose_program
  - evaluate_program
---
export default async function(input, tools) {
  const parents = await tools.select_parents(input)
  const candidate = await tools.propose_program({objective: input.objective, parents})
  const assessment = await tools.evaluate_program({objective: input.objective, candidate})
  return {parents, candidate, assessment}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Optimizing a flawed metric can produce undesirable programs. A candidate must pass validity checks before fitness comparison. Re-evaluate when code, evaluator or workload changes; retained scores are not universal quality guarantees.

## Combinations

`patterns.best_of_n`, `patterns.critic`, `patterns.voyager`. Use choose_pattern with a name to load its exact guide.

## Source

[AlphaEvolve: A Coding Agent for Scientific and Algorithmic Discovery](https://arxiv.org/abs/2506.13131). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
