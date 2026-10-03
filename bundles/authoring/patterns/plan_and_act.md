---
name: patterns.plan_and_act
title: Plan-and-Act
description: Separate high-level planning from environment actions and replan from observed state.
---
## Intent

Maintain a high-level goal while a separate executor handles concrete actions.

## When to use

Use for longer tasks whose execution details and changing environment distract from planning.

## Participants and flow

A planner reads the goal and current observations. An executor performs a bounded step. A separate observer returns evidence. A decision routine chooses continue, completed or blocked.

## Native example

The input contains request and history (an array). decide_progress returns continue, completed or blocked. finish_plan reports the accumulated state; the other helpers implement their named responsibilities.

```markdown
---
name: example_plan_and_act
description: Run one observed planning and action round.
language: javascript
input:
  type: object
tools:
  - make_plan
  - execute_step
  - observe_step
  - decide_progress
next:
  select: $.output.decision
  cases:
    continue: example_plan_and_act
    completed: finish_plan
    blocked: finish_plan
---
export default async function(input, tools) {
  const plan = await tools.make_plan(input)
  const execution = await tools.execute_step({request: input.request, plan})
  const observation = await tools.observe_step({request: input.request, execution})
  const state = {...input, plan, history: [...input.history, {execution, observation}]}
  const decision = await tools.decide_progress(state)
  return {...state, decision}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Planning and execution need the same interpretation of current state. Keep accepted results and receipts when replanning; observation failure cannot justify blind re-execution. The paper also trains its planner; this composition alone does not reproduce that model's measured quality.

## Combinations

`patterns.react`, `patterns.evaluator_optimizer`, `patterns.reflexion`. Use choose_pattern with a name to load its exact guide.

## Source

[Plan-and-Act: Improving Planning of Agents for Long-Horizon Tasks](https://arxiv.org/abs/2503.09572). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
