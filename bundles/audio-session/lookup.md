---
name: lookup
description: Answer an explicit question using a separate text-model prompt. Supply the question and the relevant context; this routine does not share the voice provider's conversation and has no live web access.
model:
  select: {operation: generation, interaction: request}
input:
  type: object
  properties:
    question: {type: string}
  required: [question]
  additionalProperties: false
---
Answer the supplied question concisely using the provided context and your knowledge.
State any material uncertainty. Do not claim to have searched or observed the live
audio session. Return a short answer suitable for another prompt to speak.
