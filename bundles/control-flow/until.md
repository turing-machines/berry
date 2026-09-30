---
name: generate_until
description: Generate then check, repeating until accepted or bounded exhaustion. The body always runs at least once.
model: {provider: openrouter, id: deepseek/deepseek-v4.1-flash, max_output_tokens: 4096, effort: low}
input:
  type: object
  properties:
    question: {type: string}
    facts: {type: array, items: {type: string}}
    max_attempts: {type: integer, minimum: 1, maximum: 3}
  required: [question, facts, max_attempts]
  additionalProperties: false
output: {type: object}
tools: [draft_answer, check_answer]
---
Perform a repeat-until loop with check_answer as its termination condition.
The body runs at least once. Start with candidate="", problems=[], attempts=0, history=[].
Body: call draft_answer with the original question and facts, previous=candidate, problems.
Wait for the actual result, assign it to candidate, then call check_answer with {question, facts, candidate}.
Copy its exact answers; collect {criterion:<question name>, choice:<returned choice>}
for all choices other than accept. Increment attempts and append {candidate, answers, problems} to history.
Repeat UNTIL all criteria accept, or attempts reaches input.max_attempts.
On acceptance do not generate again. On exhaustion preserve the unmet verdict.
Return only {accepted:<problems is empty>, attempts, answer:candidate, history}.
Use only the declared model routines. Never write code, invent a verdict, or produce a candidate yourself.
An admission receipt is not a completed result.
