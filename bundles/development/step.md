---
name: developer_step
description: Implement and independently verify one development stage; the shared task decides continuation.
language: javascript
input:
  type: object
output:
  type: object
tools:
  - developer_build
  - inspect_agent
  - inspect_services
  - developer_check
---
import evidenceFor from './evidence.js'

export default async function(input, tools, context) {
  const builders = [...(input.carry.builders ?? [])], baseline = input.previous.installations ?? []
  let report = input.report, problems = input.problems, evidence = []
  const build = tools.developer_build({goal: input.goal, context: input.context ?? [], previous: report, problems, review: input.review})
  report = await build
  const builder = (await context.receipt(build)).executionId
  if (builder) builders.push(builder)
  const targets = [...new Set([...report.installations, ...baseline, ...report.tests, ...(builder ? [builder] : [])])]
  problems = []
  if (!targets.length) problems.push('Report must identify available installations and real test executions.')
  const observations = Object.assign(Object.create(null), input.carry.observations ?? {})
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
        return {report, problems: ['Service observation could not complete: ' + JSON.stringify(error.outcome)], evidence: [], carry: {builders}, blocked: true}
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
        return {report, problems: ['Independent review could not complete: ' + JSON.stringify(error.outcome.content)], evidence: [], carry: {builders}, blocked: true}
      }
      problems = Object.entries(verdict).filter(([, answer]) => answer !== 'complete')
        .map(([criterion, answer]) => criterion + ': ' + answer)
      evidence = [{review: verdict, installations: report.installations, tests: report.tests, builders}]
    }
  }
  return {report, problems, evidence, carry: {builders,
    observations: Object.fromEntries(builders.filter(id => observations[id]).map(id => [id, observations[id]]))}, blocked: false}
}
