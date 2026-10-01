---
name: patterns.reflexion
title: Reflexion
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

```markdown
---
name: example_reflexion
description: Record an evaluated trial and its reflective lesson.
language: javascript
input:
  type: object
tools:
  - attempt_task
  - evaluate_trial
  - reflect_trial
  - store_lesson
---
export default async function(input, tools) {
  const trial = await tools.attempt_task(input)
  const assessment = await tools.evaluate_trial({request: input.request, trial})
  const lesson = await tools.reflect_trial({request: input.request, trial, assessment})
  const receipt = await tools.store_lesson({key: input.memoryKey, trial, assessment, lesson})
  return {trial, assessment, lesson, receipt}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A textual lesson is a hypothesis, not a model weight update or proof of improvement. Keep it connected to observations and scope. Never treat failure of review or storage as permission to replay an already completed external action.

## Combinations

`patterns.self_refine`, `patterns.react`, `patterns.agentic_context_engineering`. Use choose_pattern with a name to load its exact guide.

## Source

[Reflexion: Language Agents with Verbal Reinforcement Learning](https://arxiv.org/abs/2303.11366). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
