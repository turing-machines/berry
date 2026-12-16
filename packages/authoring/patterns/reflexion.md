---
name: patterns.reflexion
description: Retain lessons from evaluated trials for later attempts without changing model weights.
---
## Intent

Use task feedback to improve decisions across attempts.

## When to use

Use when trials have observable outcomes and a later authorized attempt can benefit from a recorded lesson.

## Participants and flow

Actor uses prior lessons. Evaluator assesses the actual trajectory. Reflector derives a lesson linked to that trial. Memory owner records it for later retrieval.

## Native example

Input contains request, prior lessons and memoryKey. store_lesson is a supplied State-owning routine with explicit version/conflict handling. The caller decides whether another trial is warranted.

```js title="example_reflexion.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const trial = await invoke('attempt_task', input)
  const assessment = await invoke('evaluate_trial', {request: input.request, trial})
  const lesson = await invoke('reflect_trial', {request: input.request, trial, assessment})
  const receipt = await invoke('store_lesson', {key: input.memoryKey, trial, assessment, lesson})
  return {trial, assessment, lesson, receipt}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A textual lesson is a hypothesis, not a model weight update or proof of improvement. Keep it connected to observations and scope. Never treat failure of review or storage as permission to replay an already completed external action.

## Combinations

`patterns.self_refine`, `patterns.react`, `patterns.agentic_context_engineering`. Use choose_pattern with a name to load its exact guide.

## Source

[Reflexion: Language Agents with Verbal Reinforcement Learning](https://arxiv.org/abs/2303.11366). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
