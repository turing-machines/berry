---
name: developer_work
description: Run development through the shared task composition, then select only accepted artifacts.
language: javascript
input:
  type: object
  properties:
    goal:
      type: string
      description: The original development requirement, supplied by the calling composition.
    context:
      type: array
      items:
        {}
      description: Retained prior conversation for resolving follow-ups; the current goal takes precedence.
    previous:
      type: object
      description: The preceding developer_work report for a follow-up, or an empty object for the first request.
      properties:
        summary:
          type: string
        installations:
          type: array
          items:
            type: string
        tests:
          type: array
          items:
            type: string
        ui:
          type: array
          description: Structured show_ui documents to display after acceptance. Omit when no inline interface is needed.
          items:
            type: object
        selections:
          type: array
          items:
            type: object
            properties:
              id:
                type: string
              version:
                type: integer
                minimum: 0
              root:
                type: string
            required:
              - id
              - version
              - root
            additionalProperties: false
      additionalProperties: false
  required:
    - goal
    - previous
  additionalProperties: false
output:
  type: object
  properties:
    done:
      type: boolean
    problems:
      type: array
      items:
        type: string
    report:
      type: object
    attempts:
      type: integer
      minimum: 1
  required:
    - done
    - problems
    - report
    - attempts
  additionalProperties: false
tools:
  - task
  - install_agent
---
export default async function(input, tools) {
  const result = await tools.task({...input, worker: 'developer_step'})
  const {report, rounds: attempts} = result
  if (result.status !== 'completed') return {done: false, problems: result.problems, report, attempts}
  const selections = await Promise.allSettled((report.selections ?? []).map(args => tools.install_agent(args)))
  const problems = selections.filter(item => item.status === 'rejected').map(item => 'Installation selection failed: ' + JSON.stringify(item.reason.outcome))
  return {done: problems.length === 0, problems, report, attempts}
}
