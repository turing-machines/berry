---
name: patterns.chain_of_thought
title: Chain-of-Thought
description: Use intermediate reasoning steps to solve a problem before giving its answer.
---
## Intent

Provide a stepwise problem-solving strategy within a model decision.

## When to use

Use when intermediate decomposition helps reasoning and the selected model supports the intended behavior.

## Participants and flow

One generator receives the problem and examples of the desired problem-solving approach. No external Tool or next loop is intrinsic to this method.

## Native example

Supply a problem and any appropriate few-shot examples. Provider-specific internal reasoning remains under the selected model's contract.

```markdown
---
name: example_chain_of_thought
description: Solve a reasoning problem with a concise explanation.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
---
Solve the supplied problem by working through its intermediate dependencies.
Check the answer against the original constraints.
Return the answer and a concise explanation of the decisive facts.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

The original paper studies prompting with intermediate reasoning demonstrations. A fluent explanation is not an independent correctness check or authenticated access to internal reasoning. Do not assume that requesting longer explanations improves a modern model.

## Combinations

`patterns.pal`, `patterns.self_consistency`, `patterns.tree_of_thoughts`. Use choose_pattern with a name to load its exact guide.

## Source

[Chain-of-Thought Prompting Elicits Reasoning in Large Language Models](https://arxiv.org/abs/2201.11903). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
