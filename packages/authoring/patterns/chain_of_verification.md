---
name: patterns.chain_of_verification
description: Derive verification questions, answer them independently and revise the draft.
---
## Intent

Reduce dependence of fact checks on the draft's own assertions.

## When to use

Use when factual claims can be converted into focused verification questions.

## Participants and flow

A planner reads the draft and proposes checks. Independent answer routines receive each question without the draft's proposed answer. A final routine reconciles the draft and check results.

## Native example

Input contains request, draft and supplied sources. plan_checks returns questions. answer_check receives the question and allowed evidence, not the draft. The reconciler sees all results.

```js title="example_chain_of_verification.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const questions = await invoke('plan_checks', input)
  const checks = await Promise.all(questions.map(async question => ({question,
    answer: await invoke('answer_check', {question, sources: input.sources}),
  })))
  return await invoke('reconcile_checks', {...input, checks})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Separate calls reduce direct answer contamination but can share the same knowledge errors. Independent questions alone are not external fact checking; connect retrieval or execution where needed. Unresolved checks remain visible.

## Combinations

`patterns.critic`, `patterns.retrieval_augmented_generation`, `patterns.parallelization`. Use choose_pattern with a name to load its exact guide.

## Source

[Chain-of-Verification Reduces Hallucination in Large Language Models](https://arxiv.org/abs/2309.11495). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
