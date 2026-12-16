---
name: patterns.self_consistency
description: Sample independent solutions and vote on their normalized final answers.
---
## Intent

Reduce dependence on one sampled solution.

## When to use

Use for tasks with comparable final answers and a justified answer-equivalence rule.

## Participants and flow

Several solver invocations produce candidates. Exact code normalizes answers and votes. Keep candidates and vote counts as evidence.

## Native example

input.attempts is a caller-bounded array of attempt descriptors. solve invocations do not see each other's outputs. vote_answers is a supplied code routine with domain-specific normalization and an explicit tie policy.

```js title="example_self_consistency.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const candidates = await Promise.all(input.attempts.map(attempt =>
    invoke('solve', {request: input.request, attempt})))
  return await invoke('vote_answers', {request: input.request, candidates})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Agreement can repeat a shared error. Sampling diversity is a model/configuration property, not guaranteed by a different attempt ID. Voting differs from selecting the highest verifier score.

## Combinations

`patterns.best_of_n`, `patterns.parallelization`, `patterns.multiagent_debate`. Use choose_pattern with a name to load its exact guide.

## Source

[Self-Consistency Improves Chain of Thought Reasoning in Language Models](https://arxiv.org/abs/2203.11171). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
