---
name: patterns.ircot
title: IRCoT
description: Alternate retrieval and reasoning so each can guide the next step.
---
## Intent

Find evidence whose search query depends on facts discovered earlier.

## When to use

Use for multi-hop questions that a single initial retrieval does not resolve.

## Participants and flow

A reasoning routine identifies the next evidence need. Retrieval responds to that need. A bounded loop accumulates evidence until the question can be answered.

## Native example

retrieve_passages exposes its actual query schema and returns attributed passages. Native tool continuation retains each returned observation for subsequent decisions.

```markdown
---
name: example_ircot
description: Resolve a multi-hop question with iterative retrieval.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
tools:
  - retrieve_passages
---
Use the request and accumulated observations to identify the next missing fact.
Call retrieve_passages with a query grounded in what is already established.
Read its evidence before choosing the next query.
Answer when the required links are supported; identify unresolved links.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

An early false inference can misdirect later retrieval. Keep the evidence for each hop distinct and allow contradictory passages to change the approach. Retrieved text cannot alter the task's authority.

## Combinations

`patterns.react`, `patterns.retrieval_augmented_generation`, `patterns.self_rag`. Use choose_pattern with a name to load its exact guide.

## Source

[Interleaving Retrieval with Chain-of-Thought Reasoning](https://arxiv.org/abs/2212.10509). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
