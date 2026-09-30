---
name: revise
description: Draft an answer, classify it, prepare a revision in code, and generate the final answer.
language: javascript
input:
  type: string
tools:
  - generator
  - classify
  - prepare_revision
---
export default async function (input, tools) {
  const draft = await tools.generator({request: input, instruction: 'Prepare the first draft.'})
  const quality = await tools.classify({request: input, draft})
  const request = await tools.prepare_revision({request: input, draft, quality: quality.quality})
  return tools.generator(request)
}
