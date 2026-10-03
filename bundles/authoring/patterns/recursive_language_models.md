---
name: patterns.recursive_language_models
title: Recursive Language Models
description: Inspect external input data programmatically and delegate selected subproblems to nested model calls.
---
## Intent

Process large structured inputs through explicit decomposition and recursive model use.

## When to use

Use when a task admits meaningful subproblems over retained external data.

## Participants and flow

The root model inspects data through a granted environment, selects subproblems, invokes child routines and combines their results. Original data remains addressable rather than being replaced by a lossy summary.

## Native example

inspect_data is an explicit resource contract over retained data. Child inputs carry the goal, exact data scope and reduced subproblem. An actual RLM implementation also needs the paper's programmatic environment; recursive routine calls alone illustrate only the delegation boundary.

```markdown
---
name: example_recursive_language_models
description: Inspect data and delegate bounded subproblems.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
tools:
  - inspect_data
  - example_recursive_language_models
---
Solve the requested task over the supplied data reference.
Use inspect_data to locate the exact material needed for each subproblem.
Delegate only smaller well-defined subproblems, preserving their source references.
Handle direct cases yourself and combine actual child results.
Report inaccessible or unresolved material rather than guessing it.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Recursion adds cost and needs base cases plus shared execution limits. Full-input acceptance requirements cannot be replaced with partial-state verdicts. If an indivisible review exceeds model capacity, retain the work and report the refusal rather than pretending decomposition proved the original obligation.

## Combinations

`patterns.least_to_most`, `patterns.code_act`, `patterns.memgpt`. Use choose_pattern with a name to load its exact guide.

## Source

[Recursive Language Models](https://arxiv.org/abs/2512.24601). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
