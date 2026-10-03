---
name: patterns.prompt_chaining
title: Prompt Chaining
description: Pass one routine's result to the next fixed stage.
---
## Intent

Separate a predictable task into focused transformations.

## When to use

Use when the stages and their order are known in advance.

## Participants and flow

A producer returns a value and native next transfers it to a supplied consumer.

## Native example

write_report accepts the exact request and extracted facts. Additional stages declare their own contracts and next connections.

```markdown
---
name: example_prompt_chaining
description: Extract facts before the writing stage.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
next:
  to: write_report
  input:
    request: $.input
    facts: $.output
---
Extract the relevant facts from the supplied material. Preserve uncertainty.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Later quality depends on earlier outputs. Validate intermediate contracts and preserve source references when checks require original evidence. A next chain remains under the same invocation allowances.

## Combinations

`patterns.plan_and_solve`, `patterns.routing`, `patterns.evaluator_optimizer`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
