---
name: patterns.orchestrator_workers
title: Orchestrator-Workers
description: Let a model decompose a request and delegate work to declared specialists.
---
## Intent

Adapt the decomposition to the task while retaining explicit specialist contracts.

## When to use

Use when the required subtasks cannot be fixed before inspecting the request.

## Participants and flow

An orchestrator selects subgoals, invokes ordinary worker routines and synthesizes their observed outputs.

## Native example

Workers are supplied routines with explicit input/output contracts and grants. Ordinary synchronous calls return terminal results. Use async connections only when the caller also needs their separate pending/completion lifecycle.

```markdown
---
name: example_orchestrator_workers
description: Delegate bounded work to declared specialists.
model:
  select:
    operation: generation
    interaction: request
  max_output_tokens: 2048
input:
  type: object
tools:
  - research_worker
  - implementation_worker
---
Use the original goal to choose bounded specialist tasks.
Use research_worker for evidence collection and implementation_worker for changes.
Preserve the goal and constraints in each relevant delegation.
Serialize conflicting effects and wait for prerequisites.
Synthesize the actual completed results and unresolved work.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Delegation introduces coordination overhead and scope-loss risks. The parent remains responsible for the full original request and integration. Worker roles do not require special machine execution types.

## Combinations

`patterns.plan_and_act`, `patterns.parallelization`, `patterns.recursive_language_models`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
