---
name: patterns.rewoo
title: ReWOO
description: Plan dependent tool calls before observations, execute the plan and synthesize the evidence.
---
## Intent

Avoid a new planning inference for each predictable tool operation.

## When to use

Use when the needed evidence and its dependencies can be anticipated from the request.

## Participants and flow

Planner emits a blueprint with references to future results. A deterministic executor resolves those references and performs granted operations. Solver reads the original request, blueprint and actual evidence.

## Native example

plan_evidence returns the declared blueprint schema. execute_blueprint is a supplied code routine, not an ambient evaluator; it validates references and maps operation names to declared Tools. solve_evidence accepts complete evidence including failures.

```markdown
---
name: example_rewoo
description: Execute a prepared evidence plan and synthesize an answer.
language: javascript
input:
  type: object
tools:
  - plan_evidence
  - execute_blueprint
  - solve_evidence
---
export default async function(input, tools) {
  const plan = await tools.plan_evidence(input)
  const evidence = await tools.execute_blueprint({request: input, plan})
  return await tools.solve_evidence({request: input, plan, evidence})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A blueprint may be unsuitable when the environment is initially unknown. Distinguish unresolved dependencies and tool failures from successful evidence. The executor cannot grant operations named by a generated plan.

## Combinations

`patterns.plan_and_solve`, `patterns.llm_compiler`, `patterns.react`. Use choose_pattern with a name to load its exact guide.

## Source

[ReWOO: Decoupling Reasoning from Observations](https://arxiv.org/abs/2305.18323). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
