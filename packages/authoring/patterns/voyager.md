---
name: patterns.voyager
description: Retain verified executable skills and retrieve them for later tasks.
---
## Intent

Reuse successful behavior as a callable package.

## When to use

Use when related tasks can benefit from previously verified programs.

## Participants and flow

A curriculum proposes a task, retrieval finds relevant skills, an author creates a candidate, an evaluator checks it, and a library owner retains an accepted exact revision.

## Native example

The candidate identifies exact source/preparation. verify_skill exercises that exact revision. retain_skill owns the library record; compilation, preparation, installation selection and invocation remain separate operations. Task selection is a separate optional routine.

```js title="example_voyager.mjs"
export async function main(input, ctx) {
  async function invoke(name, value) {
    const result = await (await ctx.call(name, value)).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  const skills = await invoke('retrieve_skills', input)
  const candidate = await invoke('author_skill', {request: input, skills})
  const assessment = await invoke('verify_skill', {request: input, candidate})
  if (!assessment.accepted) return {candidate, assessment, retained: null}
  const retained = await invoke('retain_skill', {candidate, assessment})
  return {candidate, assessment, retained}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving runtime. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A skill's previous success is scoped to its tested inputs and resources. Retrieval must preserve exact identities, grants and prerequisites. Do not install or execute a skill merely by reading its guide or source.

## Combinations

`patterns.reflexion`, `patterns.alphaevolve`, `patterns.orchestrator_workers`. Use choose_pattern with a name to load its exact guide.

## Source

[Voyager: An Open-Ended Embodied Agent with Large Language Models](https://arxiv.org/abs/2305.16291). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
