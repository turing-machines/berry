---
name: draft_answer
description: Write a factual answer or revise one using explicit failed review criteria.
input:
  type: object
  properties:
    question: {type: string}
    facts: {type: array, items: {type: string}}
    previous: {type: string}
    problems: {type: array, items: {type: object}}
  required: [question, facts, previous, problems]
  additionalProperties: false
model:
  provider: openrouter
  id: deepseek/deepseek-v4.1-flash
  max_output_tokens: 4096
  effort: low
---
Answer the question concisely in English using only supplied facts. Include every
requested duration and distinction. Correct the previous answer according to
the failed named criteria in problems: grounded means every factual claim is
supported; complete means the actual requested information was provided.
If the facts cannot answer the question, say the information is unavailable;
never invent a value. Return only the answer. Do not evaluate or accept yourself.
