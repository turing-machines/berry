---
name: patterns.evaluator_optimizer
title: Evaluator-Optimizer
description: Use a separate evaluator to accept, revise or block a candidate.
---
## Intent

Separate creating a result from deciding whether it meets explicit criteria.

## When to use

Use when a checker can identify actionable defects against a stable request.

## Participants and flow

A generator creates or revises a candidate. An evaluator receives its complete relevant evidence and returns a finite decision. Native next transfers the original state to the selected stage.

## Native example

The input contains request, candidate and complete relevant evidence. improve_candidate returns to this evaluator after obtaining new observations. deliver_candidate and report_block preserve the candidate identity.

```markdown
---
name: example_evaluator_optimizer
description: Choose acceptance or revision from complete candidate evidence.
model:
  select:
    operation: classification
    interaction: request
input:
  type: object
output:
  oneOf:
    - const: accepted
      description: The exact candidate satisfies the stated criteria with sufficient evidence.
    - const: revise
      description: The evidence identifies a concrete defect requiring revision.
    - const: blocked
      description: A necessary check cannot be completed with the available evidence or capabilities.
next:
  select: $.output
  cases:
    accepted: deliver_candidate
    revise: improve_candidate
    blocked: report_block
  input: $.input
---
Assess the exact candidate against the original request and supplied criteria.
Missing evidence is not proof that the implementation never ran.
Preserve successful work when review cannot complete.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A classifier verdict depends on its model and evidence. Full-input admission still applies; never summarize source to force acceptance. A changed candidate invalidates affected earlier checks. This pattern is also commonly described as generator-critic.

## Combinations

`patterns.self_refine`, `patterns.critic`, `patterns.best_of_n`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
