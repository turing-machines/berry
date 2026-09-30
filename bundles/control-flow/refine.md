---
name: refine_answer
description: Generate or review a supplied draft, revise rejected criteria, and stop at acceptance or the attempt limit.
model: {provider: openrouter, id: deepseek/deepseek-v4.1-flash, max_output_tokens: 4096, effort: low}
input:
  type: object
  properties:
    question: {type: string}
    facts: {type: array, items: {type: string}}
    draft: {type: string}
    max_attempts: {type: integer, minimum: 1, maximum: 3}
  required: [question, facts, max_attempts]
  additionalProperties: false
output: {type: object}
tools: [draft_answer, check_answer]
---
Coordinate this finite workflow using only the declared model routines.
Keep candidate, attempt count, history, and failed criteria in your conversation.
On attempt 1 use input.draft when provided; otherwise call draft_answer with
{question, facts, previous:"", problems:[]}. Wait for the actual draft result.
Call check_answer with {question, facts, candidate}. Retain its exact answers.
For every answer whose choice is not accept, collect {criterion:<question name>, choice:<returned choice>}.
Append {attempt, candidate, answers, problems} to history.
If problems is empty, finish immediately with {accepted:true, attempts:attempt, answer:candidate, history}.
Otherwise, if attempt is below input.max_attempts, call draft_answer with the original
question and facts, previous equal to the exact rejected candidate, and problems equal
to those failed criterion/choice pairs. Review the new result in the same way.
At max_attempts finish with accepted:false and the latest answer and full history.
Do not generate or assess candidate answers yourself. Do not make extra calls after acceptance.
Wait for completed child results; an admission receipt is not a result.
Return only the final JSON object. Do not execute code.
