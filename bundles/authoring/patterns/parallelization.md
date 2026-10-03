---
name: patterns.parallelization
title: Parallelization
description: Run independent branches and join their observed outcomes.
---
## Intent

Overlap independent work or obtain several perspectives.

## When to use

Use when branches have compatible effects and no result depends on an unfinished peer.

## Participants and flow

A code routine requests independent children together and waits for their terminal outcomes before combining results.

## Native example

The two supplied analysis routines accept the same input. The result labels both branch positions; a later policy decides how failures affect task completion.

```markdown
---
name: example_parallelization
description: Join independent analyses and retain failures.
language: javascript
input:
  type: object
tools:
  - analyze_content
  - analyze_structure
---
export default async function(input, tools) {
  const outcomes = await Promise.allSettled([
    tools.analyze_content(input),
    tools.analyze_structure(input),
  ])
  return outcomes.map((outcome, index) => outcome.status === 'fulfilled'
    ? {index, status: 'completed', result: outcome.value}
    : {index, status: 'failed', error: String(outcome.reason)})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Native Control still enforces concurrency and shared budgets. Concurrent calls do not isolate shared files or State. Serialize conflicting operations and do not infer success from a child admission receipt.

## Combinations

`patterns.llm_compiler`, `patterns.self_consistency`, `patterns.mixture_of_agents`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
