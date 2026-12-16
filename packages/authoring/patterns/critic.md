---
name: patterns.critic
description: Check a candidate using external tools and revise from the observed evidence.
---
## Intent

Ground correction in evidence beyond the candidate's own claims.

## When to use

Use when search, execution or another trusted observation can check relevant properties.

## Participants and flow

A verifier uses granted Tools against the exact candidate. A reviser receives the original request, candidate and actual observations. Further checks apply to the revised identity.

## Native example

Input contains request and candidate. verify_with_tools must actually perform relevant observations and preserve errors or missing evidence. revise_from_evidence returns a candidate, not an acceptance verdict.

```js title="example_critic.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const observations = await invoke('verify_with_tools', input)
  const candidate = await invoke('revise_from_evidence', {...input, observations})
  return {request: input.request, previous: input.candidate, observations, candidate}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A verifier can check the wrong property or the wrong revision. Bind evidence to the exact subject and rerun affected checks after changes. HTTP success, a compiler result and a model's confidence establish different facts.

## Combinations

`patterns.chain_of_verification`, `patterns.evaluator_optimizer`, `patterns.best_of_n`. Use choose_pattern with a name to load its exact guide.

## Source

[CRITIC: Large Language Models Can Self-Correct with Tool-Interactive Critiquing](https://arxiv.org/abs/2305.11738). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
