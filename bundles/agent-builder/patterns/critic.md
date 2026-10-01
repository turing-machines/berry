---
name: patterns.critic
title: CRITIC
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

```markdown
---
name: example_critic
description: Revise a candidate from external verification results.
language: javascript
input:
  type: object
tools:
  - verify_with_tools
  - revise_from_evidence
---
export default async function(input, tools) {
  const observations = await tools.verify_with_tools(input)
  const candidate = await tools.revise_from_evidence({...input, observations})
  return {request: input.request, previous: input.candidate, observations, candidate}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A verifier can check the wrong property or the wrong revision. Bind evidence to the exact subject and rerun affected checks after changes. HTTP success, a compiler result and a model's confidence establish different facts.

## Combinations

`patterns.chain_of_verification`, `patterns.evaluator_optimizer`, `patterns.best_of_n`. Use choose_pattern with a name to load its exact guide.

## Source

[CRITIC: Large Language Models Can Self-Correct with Tool-Interactive Critiquing](https://arxiv.org/abs/2305.11738). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
