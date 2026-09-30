---
name: developer_work
description: Build, inspect, check and revise agents in at most three attempts against the supplied goal and prior artifact report.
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
      maximum: 3
  required:
    - done
    - problems
    - report
    - attempts
  additionalProperties: false
tools:
  - developer_build
  - inspect_agent
  - inspect_services
  - developer_check
  - install_agent
---
import evidenceFor from './evidence.js'

export default async function(input, tools, context) {
  const builders = [], baseline = input.previous.installations ?? []
  let report = input.previous, problems = []
  for (let attempts = 1; attempts <= 3; attempts++) {
    const build = tools.developer_build({goal: input.goal, context: input.context ?? [], previous: report, problems})
    report = await build
    const builder = (await context.receipt(build)).executionId
    if (builder) builders.push(builder)
    const targets = [...new Set([...report.installations, ...baseline, ...report.tests, ...builders])]
    problems = []
    if (!targets.length) problems.push('Report must identify available installations and real test executions.')
    const observations = Object.create(null)
    let pending = targets.map(target => ({target}))
    while (pending.length && !problems.length) {
      const batch = await Promise.allSettled(pending.map(args => tools.inspect_agent({...args, evidence: true})))
      const next = []
      for (const [index, item] of batch.entries()) {
        const request = pending[index]
        const testIndex = report.tests.indexOf(request.target), rootIndex = report.installations.indexOf(request.target)
        const label = testIndex >= 0 ? 'report.tests[' + testIndex + ']'
          : rootIndex >= 0 ? 'report.installations[' + rootIndex + ']' : 'inspection'
        const subject = label + ' (' + JSON.stringify(request.target) + ')'
        if (item.status === 'rejected') {
          if (item.reason.outcome?.status !== 'failed') throw item.reason
          problems.push(subject + ' failed: ' + JSON.stringify(item.reason.outcome.content)
            + (testIndex >= 0 ? '. Tests must contain real executionId receipts from start_agent or a recorded endpoint request, including process IO. Put service IDs and URLs in summary. Correct the report without rebuilding working artifacts.'
              : rootIndex >= 0 ? '. Installations must contain only exact prepared roots. Put service IDs and URLs in summary. Correct the report without rebuilding working artifacts.' : ''))
          continue
        }
        const value = item.value, prior = observations[request.target]
        if (prior && (prior.executionId !== value.executionId || prior.root !== value.root)) {
          problems.push(subject + ' changed its execution or installation identity between pages.')
          continue
        }
        observations[request.target] = {...value, ...(prior ? {calls: [...prior.calls, ...value.calls]} : {})}
        if (value.more) {
          if (!Number.isInteger(value.cursor) || value.cursor <= (request.after ?? 0)) problems.push(subject + ' did not advance its call cursor.')
          else next.push({target: request.target, after: value.cursor})
        }
      }
      pending = next
    }
    if (!problems.length) {
      let serviceReceipt
      if (builders.some(id => observations[id]?.calls?.some(call => ['start_service', 'serve'].includes(call.name) && call.status === 'completed'))) {
        const inspection = tools.inspect_services({})
        let content
        try { content = await inspection }
        catch (error) {
          if (error.outcome?.status !== 'failed') throw error
          return {done: false, problems: ['Service observation could not complete: ' + JSON.stringify(error.outcome)], report, attempts}
        }
        serviceReceipt = {id: (await context.receipt(inspection)).callId, name: 'inspect_services', status: 'completed', args: {}, outcome: {status: 'completed', content}}
      }
      const reviewed = evidenceFor({input, report, builders, observations, serviceReceipt})
      problems = reviewed.problems ?? []
      if (!problems.length) {
        let verdict
        try { verdict = await tools.developer_check({evidence: reviewed.evidence}) }
        catch (error) {
          if (error.outcome?.status !== 'failed') throw error
          return {done: false, problems: ['Independent review could not complete: ' + JSON.stringify(error.outcome.content)], report, attempts}
        }
        problems = Object.entries(verdict).filter(([, answer]) => answer !== 'complete')
          .map(([criterion, answer]) => criterion + ': ' + answer)
      }
    }
    if (!problems.length) {
      const selections = await Promise.allSettled((report.selections ?? []).map(args => tools.install_agent(args)))
      problems = selections.filter(item => item.status === 'rejected').map(item => 'Installation selection failed: ' + JSON.stringify(item.reason.outcome))
      return {done: problems.length === 0, problems, report, attempts}
    }
    if (attempts === 3) return {done: false, problems, report, attempts}
  }
}
