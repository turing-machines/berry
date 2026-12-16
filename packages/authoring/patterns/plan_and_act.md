---
name: patterns.plan_and_act
description: Separate high-level planning from environment actions and replan from observed state.
---
## Intent

Maintain a high-level goal while a separate executor handles concrete actions.

## When to use

Use for longer tasks whose execution details and changing environment distract from planning.

## Participants and flow

A planner reads the goal and current observations. An executor performs a bounded step. A separate observer returns evidence. A decision routine chooses continue, completed or blocked.

## Native example

The input contains request, history (an array) and a positive max_rounds. decide_progress returns continue, completed or blocked. finish_plan reports the accumulated state; the other helpers implement their named responsibilities.

```js title="example_plan_and_act.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  let state = input
  for (let round = 0; round < input.max_rounds; round++) {
    const plan = await invoke('make_plan', state)
    const execution = await invoke('execute_step', {request: state.request, plan})
    const observation = await invoke('observe_step', {request: state.request, execution})
    state = {...state, plan, history: [...state.history, {execution, observation}]}
    const decision = await invoke('decide_progress', state)
    if (decision === 'completed' || decision === 'blocked') return invoke('finish_plan', {...state, decision})
    if (decision !== 'continue') throw new Error('Unknown progress decision')
  }
  return invoke('finish_plan', {...state, decision: 'blocked', reason: 'Round limit reached'})
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Planning and execution need the same interpretation of current state. Keep accepted results and receipts when replanning; observation failure cannot justify blind re-execution. The paper also trains its planner; this composition alone does not reproduce that model's measured quality.

## Combinations

`patterns.react`, `patterns.evaluator_optimizer`, `patterns.reflexion`. Use choose_pattern with a name to load its exact guide.

## Source

[Plan-and-Act: Improving Planning of Agents for Long-Horizon Tasks](https://arxiv.org/abs/2503.09572). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
