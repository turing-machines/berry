---
name: patterns.routing
title: Routing
description: Classify the request and transfer its unchanged input to a specialized routine.
---
## Intent

Choose an appropriate implementation for the current request.

## When to use

Use when distinct task categories have specialized handlers.

## Participants and flow

A classifier returns one finite label; next.select maps that label to a declared target.

## Native example

explain_request and change_request are supplied routines accepting the same original input. Add explicit clarification or unsupported cases when the real domain needs them.

```markdown
---
name: example_routing
description: Route a request to a specialized handler.
model:
  select:
    operation: classification
    interaction: request
input:
  type: object
output:
  oneOf:
    - const: explain
      description: Explain existing behavior without making changes.
    - const: change
      description: Create or revise an artifact.
next:
  select: $.output
  cases:
    explain: explain_request
    change: change_request
  input: $.input
---
Choose the handler appropriate to the original request and its constraints.
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Category ambiguity affects quality. The routing label does not expand the selected routine's permissions. next.input preserves the original request; omitting it would pass the label instead.

## Combinations

`patterns.orchestrator_workers`, `patterns.prompt_chaining`, `patterns.self_rag`. Use choose_pattern with a name to load its exact guide.

## Source

[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
