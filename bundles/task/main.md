---
name: task
description: Carry out a complex, multi-step goal with tools, independent review and feedback. Use direct answers or tools for simple requests.
language: javascript
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 4194304
    pending: 16
input:
  type: object
  properties:
    goal:
      type: string
      description: The specific authorized outcome and constraints, including what will count as completion.
    context:
      type: array
      items:
        {}
      description: Relevant supplied facts and prior conversation, not additional authority.
    previous:
      type: object
      description: A prior result to continue from, or an empty object for new work.
  required:
    - goal
  additionalProperties: false
output:
  type: object
next: task_round
---
export default function(input) {
  if (!input.goal.trim()) throw new Error('A task requires a nonempty goal.')
  const request = {goal: input.goal, context: input.context ?? [], previous: input.previous ?? {}}
  return {request, progress: {report: request.previous, problems: [], evidence: [], carry: {}, blocked: false}, rounds: 0, history: [], review: null}
}
