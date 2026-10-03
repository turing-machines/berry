---
name: patterns.self_refine
title: Self-Refine
description: Improve the current candidate through repeated feedback and revision.
---
## Intent

Refine a result using a separate feedback pass over that same result.

## When to use

Use when actionable feedback can improve an artifact within one task.

## Participants and flow

Start with a draft. The same model may serve as feedback provider and refiner in distinct routine invocations. Preserve the request and latest candidate until feedback accepts it or identifies a block.

## Native example

Input contains request and candidate. self_feedback returns decision (revise, accepted or blocked) and actionable feedback. revise_candidate returns a replacement candidate; the surrounding state keeps the exact request.

```markdown
---
name: example_self_refine
description: Review and optionally refine the current candidate.
language: javascript
input:
  type: object
tools:
  - self_feedback
  - revise_candidate
next:
  select: $.output.decision
  cases:
    continue: example_self_refine
    accepted: null
    blocked: null
---
export default async function(input, tools) {
  const feedback = await tools.self_feedback(input)
  if (feedback.decision !== 'revise') return {...input, decision: feedback.decision, feedback}
  const candidate = await tools.revise_candidate({...input, feedback})
  return {...input, candidate, feedback, decision: 'continue'}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Self-criticism can reinforce errors or damage a correct answer. Use external evidence when correctness requires it. Compare revisions against the same criteria and retain earlier candidates when rollback matters. Machine allowances bound the loop.

## Combinations

`patterns.evaluator_optimizer`, `patterns.critic`, `patterns.reflexion`. Use choose_pattern with a name to load its exact guide.

## Source

[Self-Refine: Iterative Refinement with Self-Feedback](https://arxiv.org/abs/2303.17651). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
