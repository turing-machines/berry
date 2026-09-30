---
name: answer_each
description: Generate one answer per item sequentially; an empty list performs no inference.
model: {provider: openrouter, id: deepseek/deepseek-v4.1-flash, max_output_tokens: 4096, effort: low}
input:
  type: array
  items:
    type: object
    properties:
      question: {type: string}
      facts: {type: array, items: {type: string}}
    required: [question, facts]
    additionalProperties: false
output: {type: array, items: {type: object}}
tools: [draft_answer]
---
Perform a sequential for loop over the input array in original order.
For each item, call draft_answer exactly once with its question and facts,
previous:"", and problems:[]. Wait for the actual result before starting the next item.
Collect {index:<zero-based input index>, answer:<exact returned text>} for each item.
For an empty input return [] immediately without calling any tools.
Return only the final array. Do not produce the answers yourself or execute code.
A call admission receipt is not a completed result.
