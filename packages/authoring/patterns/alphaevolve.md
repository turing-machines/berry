---
name: patterns.alphaevolve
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

```js title="example_alphaevolve.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const parents = await invoke('select_parents', input)
  const candidate = await invoke('propose_program', {objective: input.objective, parents})
  const assessment = await invoke('evaluate_program', {objective: input.objective, candidate})
  return {parents, candidate, assessment}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Optimizing a flawed metric can produce undesirable programs. A candidate must pass validity checks before fitness comparison. Re-evaluate when code, evaluator or workload changes; retained scores are not universal quality guarantees.

## Combinations

`patterns.best_of_n`, `patterns.critic`, `patterns.voyager`. Use choose_pattern with a name to load its exact guide.

## Source

[AlphaEvolve: A Coding Agent for Scientific and Algorithmic Discovery](https://arxiv.org/abs/2506.13131). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
