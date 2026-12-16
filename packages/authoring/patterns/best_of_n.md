---
name: patterns.best_of_n
description: Generate several candidates and select the highest-scoring eligible result.
---
## Intent

Spend additional attempts on a task whose outputs can be evaluated.

## When to use

Use when there is a meaningful checker, reward model or measurable evaluation function.

## Participants and flow

A proposer generates candidates independently. A verifier scores each against the same request. Code selects among eligible candidates and reports when none passed.

## Native example

Input contains request and a bounded attempts array. evaluate returns accepted:boolean and a finite numeric score; higher is better. Ties keep original candidate order.

```js title="example_best_of_n.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const candidates = await Promise.all(input.attempts.map(attempt =>
    invoke('propose', {request: input.request, attempt})))
  const evaluated = await Promise.all(candidates.map(async candidate =>
    ({candidate, assessment: await invoke('evaluate', {request: input.request, candidate})})))
  const eligible = evaluated.filter(item => item.assessment.accepted)
  eligible.sort((a, b) => b.assessment.score - a.assessment.score)
  return {selected: eligible[0]?.candidate ?? null, evaluated}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

The selected result is only as trustworthy as the verifier. A model score is evidence of a judgment, not ground truth. Retain every candidate and assessment rather than reporting only the winner.

## Combinations

`patterns.self_consistency`, `patterns.tree_of_thoughts`, `patterns.alphaevolve`. Use choose_pattern with a name to load its exact guide.

## Source

[Scaling LLM Test-Time Compute Optimally](https://arxiv.org/html/2408.03314v1). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
