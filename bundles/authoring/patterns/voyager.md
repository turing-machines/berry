---
name: patterns.voyager
title: Skill Library (Voyager)
description: Retain verified executable skills and retrieve them for later tasks.
---
## Intent

Reuse successful behavior as a callable component.

## When to use

Use when related tasks can benefit from previously verified programs.

## Participants and flow

A curriculum proposes a task, retrieval finds relevant skills, an author creates a candidate, an evaluator checks it, and a library owner retains an accepted exact revision.

## Native example

The candidate identifies exact source/preparation. verify_skill exercises that exact revision. retain_skill owns the library record; compilation, preparation, installation selection and invocation remain separate operations. Task selection is a separate optional routine.

```markdown
---
name: example_voyager
description: Create and retain a skill only after verification.
language: javascript
input:
  type: object
tools:
  - retrieve_skills
  - author_skill
  - verify_skill
  - retain_skill
---
export default async function(input, tools) {
  const skills = await tools.retrieve_skills(input)
  const candidate = await tools.author_skill({request: input, skills})
  const assessment = await tools.verify_skill({request: input, candidate})
  if (!assessment.accepted) return {candidate, assessment, retained: null}
  const retained = await tools.retain_skill({candidate, assessment})
  return {candidate, assessment, retained}
}
```

The example's named dependencies must be supplied by the authored composition
or explicitly required from the receiving machine. Their contracts above are
example contracts, not declarations of installed host Tools.

## Tradeoffs and verification

A skill's previous success is scoped to its tested inputs and resources. Retrieval must preserve exact identities, grants and prerequisites. Do not install or execute a skill merely by reading its guide or source.

## Combinations

`patterns.reflexion`, `patterns.alphaevolve`, `patterns.orchestrator_workers`. Use choose_pattern with a name to load its exact guide.

## Source

[Voyager: An Open-Ended Embodied Agent with Large Language Models](https://arxiv.org/abs/2305.16291). The Berry mapping is an implementation guide, not a reproduction of
the paper's trained models or benchmark results.
