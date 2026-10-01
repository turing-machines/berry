---
name: develop
description: Develop the current user request, verify its requirements and select accepted revisions.
language: javascript
input:
  type: object
  properties: {}
  additionalProperties: false
output:
  type: object
tools:
  - get_context
  - advance_development
  - inspect_agent
  - inspect_services
  - install_agent
---
export default async function(_, tools) {
  const {input, turns, pending, calls, callId, messages: current} = await tools.get_context({})
  const values = current.map(message => message.content)
  const goal = values.length && values.every(value => typeof value === 'string') ? values.join('\n\n') : values.length ? values : input
  if (typeof goal !== 'string') throw new Error('Development needs the original text request; do not substitute a model-authored specification.')
  const start = current.length ? turns.findIndex(turn => turn.messages?.some(message => message.id === current[0].id)) : 0
  const boundary = turns[start]?.id ?? pending.id
  const self = calls.find(call => call.id === callId)
  const admitted = calls.slice(calls.findIndex(call => call.id === boundary) + 1)
    .filter(call => call.childId !== null && call.target.id === self.target.id)
  if (admitted.length !== 1) throw new Error('Development was already admitted for this input; retain and report its result.')
  const prior = turns.flatMap(turn => [...(turn.notifications ?? []), ...turn.results])
    .findLast(result => result.outcome.status === 'completed' && result.outcome.content?.report)
  const context = turns.flatMap(turn => [
    ...(turn.messages ?? []).filter(message => !current.some(item => item.id === message.id))
      .map(message => ({role: 'user', content: message.content})),
    ...(turn.response.text ? [{role: 'assistant', content: turn.response.text}] : []),
  ])
  const result = await tools.advance_development({goal, context, previous: prior?.outcome.content.report ?? {}, carry: {}, problems: [], rounds: 0})
  const report = {...result.report, installed: []}
  const finish = problems => ({done: problems.length === 0, problems, report})
  if (result.transition !== 'complete') return finish(result.problems)
  if (report.phase !== 'verified' || !report.requirements?.length
    || report.requirements.some(item => item.status !== 'accepted'))
    return finish(['Development did not supply complete acceptance evidence.'])
  for (const root of [...new Set(report.artifacts.map(item => item.root))]) {
    const artifact = await tools.inspect_agent({target: root})
    if (artifact.root !== root || artifact.available !== true) return finish(['The accepted candidate is no longer available.'])
  }
  const services = await tools.inspect_services({})
  for (const id of report.services) {
    const service = services.items.find(item => item.id === id)
    if (service?.status !== 'running' || service?.desired !== 'running'
      || services.io?.errors?.some(item => item.service === id))
      return finish(['Accepted service is unavailable at delivery: ' + id])
  }
  // Each selection is an ordinary CAS operation. Partial delivery is retained.
  for (const selection of report.selections) {
    try { report.installed.push(await tools.install_agent(selection)) }
    catch (error) {
      if (error.outcome?.status !== 'failed') throw error
      return finish(['Candidate verified; installation selection failed: ' + JSON.stringify(error.outcome.content)])
    }
  }
  report.summary = 'All internal candidate requirements were verified. Selected ' + report.installed.length + ' revision(s). Caller-owned external checks, if explicitly assigned in the original request, are not certified by this result.'
  return finish([])
}
