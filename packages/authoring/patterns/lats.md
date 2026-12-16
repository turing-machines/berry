---
name: patterns.lats
description: Use Monte Carlo tree search over actions with environment feedback and reflection.
---
## Intent

Search alternative action trajectories using observations rather than only textual guesses.

## When to use

Use when the environment can be reset, cloned or otherwise returned to the node state under an explicit contract.

## Participants and flow

An MCTS controller selects a node, expands actions, evaluates rollouts and backs up values. Model routines propose actions, assess outcomes and reflect on unsuccessful trajectories.

## Native example

This is a branch operation, not a full MCTS implementation. evaluate_branch owns an isolated environment branch and returns its observation. A separate code routine implements selection, expansion, rollout, backup and a finite search allowance.

```js title="example_lats.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const observation = await invoke('evaluate_branch', {checkpoint: input.checkpoint,
    action: input.action})
  const assessment = await invoke('assess_branch', {request: input.request, observation})
  const reflection = await invoke('reflect_branch', {request: input.request,
    action: input.action, observation, assessment})
  return {observation, assessment, reflection}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

Restoring an agent context does not restore an external world. Do not explore irreversible actions as if they were hypothetical branches. The original method explicitly relies on environment reversion for decision-making tasks.

## Combinations

`patterns.tree_of_thoughts`, `patterns.react`, `patterns.reflexion`. Use choose_pattern with a name to load its exact guide.

## Source

[Language Agent Tree Search](https://arxiv.org/html/2310.04406v3). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
