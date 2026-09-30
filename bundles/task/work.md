---
name: task_work
description: Draft, check, and revise a deliverable with at most three attempts.
language: javascript
input:
  type: string
output:
  type: object
  properties:
    done:
      type: boolean
    problems:
      type: array
      items:
        type: string
    candidate:
      type: string
    attempts:
      type: integer
      minimum: 1
      maximum: 3
  required:
    - done
    - problems
    - candidate
    - attempts
  additionalProperties: false
tools:
  - task_draft
  - task_check
---
export default async function (input, tools) {
  let candidate = '', problems = []
  for (let attempts = 1; attempts <= 3; attempts++) {
    candidate = await tools.task_draft({goal: input, candidate, problems})
    const check = await tools.task_check({goal: input, candidate})
    problems = check.problems
    const done = check.done && problems.length === 0
    if (done || attempts === 3) return {done, problems, candidate, attempts}
  }
}
