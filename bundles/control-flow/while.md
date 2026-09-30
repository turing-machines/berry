---
name: revise_while
description: Check before entering the loop; revise while rejected, at most max_revisions times.
model: {provider: openrouter, id: deepseek/deepseek-v4.1-flash, max_output_tokens: 4096, effort: low}
input:
  type: object
  properties:
    question: {type: string}
    facts: {type: array, items: {type: string}}
    draft: {type: string}
    max_revisions: {type: integer, minimum: 1, maximum: 3}
  required: [question, facts, draft, max_revisions]
  additionalProperties: false
output: {type: object}
tools: [draft_answer, check_answer]
---
Perform a while loop with the classifier as its condition. Use only the declared model routines.
Start with candidate=input.draft, revisions=0, history=[].
Before entering the loop call check_answer with {question, facts, candidate}.
Copy exact answers and collect problems as {criterion:<question name>, choice:<returned choice>}
for each answer whose choice is not accept. Append {candidate, answers, problems} to history.
While problems is nonempty AND revisions < input.max_revisions:
  Call draft_answer with the original question and facts, previous=candidate, problems=the exact failed pairs.
  Wait for the completed result; replace candidate with it and increment revisions.
  Call check_answer on the new candidate, collect problems and append another review to history.
Finish as soon as the condition is false. An initially accepted draft causes ZERO draft_answer calls.
Return only {accepted:<problems is empty>, revisions, answer:candidate, history}.
Never invent a check verdict, edit a candidate yourself, execute code, or continue after the limit.
An admission receipt is not a completed result.
