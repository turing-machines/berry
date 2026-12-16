---
name: patterns.self_refine
description: Improve the current candidate through repeated feedback and revision.
---
## Intent

Refine a result using a separate feedback pass over that same result.

## When to use

Use when actionable feedback can improve an artifact within one task.

## Participants and flow

Start with a draft. The same model may serve as feedback provider and refiner in distinct routine invocations. Preserve the request and latest candidate until feedback accepts it or identifies a block.

## Native example

Input contains request, candidate and a positive max_rounds. self_feedback returns decision (revise, accepted or blocked) and actionable feedback. revise_candidate returns a replacement candidate; the surrounding state keeps the exact request.

```js title="example_self_refine.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  let state = input
  for (let round = 0; round < input.max_rounds; round++) {
    const feedback = await invoke('self_feedback', state)
    if (feedback.decision === 'accepted' || feedback.decision === 'blocked') return {...state, decision: feedback.decision, feedback}
    if (feedback.decision !== 'revise') throw new Error('Unknown feedback decision')
    const candidate = await invoke('revise_candidate', {...state, feedback})
    state = {...state, candidate, feedback}
  }
  return {...state, decision: 'blocked', reason: 'Round limit reached'}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Self-criticism can reinforce errors or damage a correct answer. Use external evidence when correctness requires it. Compare revisions against the same criteria and retain earlier candidates when rollback matters. Runtime allowances bound the loop.

## Combinations

`patterns.evaluator_optimizer`, `patterns.critic`, `patterns.reflexion`. Use choose_pattern with a name to load its exact guide.

## Source

[Self-Refine: Iterative Refinement with Self-Feedback](https://arxiv.org/abs/2303.17651). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
