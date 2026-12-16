---
name: patterns.least_to_most
description: Decompose a task and solve ordered subproblems using earlier answers.
---
## Intent

Make dependencies between smaller reasoning problems explicit.

## When to use

Use when later subproblems can benefit from exact earlier answers.

## Participants and flow

A decomposer returns ordered questions. A solver receives the original goal, the current question and accumulated answers. A final routine combines them.

## Native example

decompose returns an array of questions. solve_subproblem returns one answer. combine_answers accepts goal and the complete answers array.

```js title="example_least_to_most.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const questions = await invoke('decompose', input)
  const answers = []
  for (const question of questions) {
    const answer = await invoke('solve_subproblem', {goal: input.goal, question, answers})
    answers.push({question, answer})
  }
  return await invoke('combine_answers', {goal: input.goal, answers})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Decomposition can be wrong and errors can propagate. Preserve the original request alongside subproblems; do not replace it with a shorter inferred goal. Execution follows ordinary shared allowances.

## Combinations

`patterns.plan_and_solve`, `patterns.prompt_chaining`, `patterns.recursive_language_models`. Use choose_pattern with a name to load its exact guide.

## Source

[Least-to-Most Prompting Enables Complex Reasoning in Large Language Models](https://arxiv.org/abs/2205.10625). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
