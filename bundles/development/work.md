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
      items: {}
      description: Retained prior conversation for resolving follow-ups; the current goal takes precedence.
    previous:
      type: object
      description: The preceding developer_work report for a follow-up, or an empty object for the first request.
      properties:
        summary: {type: string}
        installations: {type: array, items: {type: string}}
        tests: {type: array, items: {type: string}}
        selections:
          type: array
          items:
            type: object
            properties:
              id: {type: string}
              version: {type: integer, minimum: 0}
              root: {type: string}
            required: [id, version, root]
            additionalProperties: false
      additionalProperties: false
  required: [goal, previous]
  additionalProperties: false
output:
  type: object
  properties:
    done: {type: boolean}
    problems: {type: array, items: {type: string}}
    report: {type: object}
    attempts: {type: integer, minimum: 1, maximum: 3}
  required: [done, problems, report, attempts]
  additionalProperties: false
tools: [developer_build, inspect_agent, developer_check, select_agent]
---
export function step({state, input, calls, results}) {
  const consume = results.map(result => result.id)
  const next = (state, target, args) => ({state, consume, calls: [{target, args}]})
  const finish = result => ({state, consume, calls: [], result})
  const review = (report, problems, attempts) => {
    const selections = report.selections ?? []
    if (!problems.length && selections.length) return {state: {phase: 'select', report, attempts, offset: calls.length}, consume,
      calls: selections.map(args => ({target: 'select_agent', args}))}
    if (!problems.length || attempts >= 3) return finish({status: 'completed', content: {
      done: problems.length === 0, problems, report, attempts,
    }})
    return next({phase: 'build', attempts: attempts + 1}, 'developer_build',
      {goal: input.goal, context: input.context ?? [], previous: report, problems})
  }
  const missing = (report, reason = 'Report must identify available installations and real test executions.') =>
    review(report, [reason], state.attempts)
  const baseline = input.previous.installations ?? []
  if (state === null) return next({phase: 'build', attempts: 1}, 'developer_build',
    {goal: input.goal, context: input.context ?? [], previous: input.previous, problems: []})
  if (state.phase === 'select') {
    const batch = calls.slice(state.offset, state.offset + state.report.selections.length)
    if (batch.some(call => call.outcome === null)) return {state, consume, calls: []}
    const problems = batch.filter(call => call.outcome.status !== 'completed')
      .map(call => 'Installation selection failed: ' + JSON.stringify(call.outcome))
    return finish({status: 'completed', content: {done: problems.length === 0, problems, report: state.report, attempts: state.attempts}})
  }
  if (state.phase === 'inspect') {
    const batch = calls.slice(state.offset, state.offset + state.pending.length)
    if (batch.some(call => call.outcome === null)) return {state, consume, calls: []}
    const uncertain = batch.find(call => !['completed', 'failed'].includes(call.outcome.status))
    if (uncertain) return finish(uncertain.outcome)
    const observations = Object.assign(Object.create(null), state.observations)
    const pending = []
    const problems = []
    for (const [index, call] of batch.entries()) {
      const request = state.pending[index]
      const value = call.outcome.content
      const testIndex = state.report.tests.indexOf(request.target)
      const label = testIndex >= 0 ? 'report.tests[' + testIndex + ']' : 'inspection'
      const subject = label + ' (' + JSON.stringify(request.target) + ')'
      if (call.outcome.status !== 'completed') {
        problems.push(subject + ' failed: ' + JSON.stringify(value)
          + (testIndex >= 0 ? '. Tests must contain only real executionId receipts from start_agent. Put service IDs and URLs in summary. Correct the report without rebuilding working artifacts.' : ''))
        continue
      }
      const prior = observations[request.target]
      if (prior && (prior.executionId !== value.executionId || prior.root !== value.root)) {
        problems.push(subject + ' changed its execution or installation identity between pages.')
        continue
      }
      observations[request.target] = {...value, ...(prior ? {calls: [...prior.calls, ...value.calls]} : {})}
      if (value.more) {
        if (!Number.isInteger(value.cursor) || value.cursor <= (request.after ?? 0)) {
          problems.push(subject + ' did not advance its call cursor.')
          continue
        }
        pending.push({target: request.target, after: value.cursor})
      }
    }
    if (problems.length) return review(state.report, problems, state.attempts)
    if (pending.length) return {state: {...state, observations, pending, offset: calls.length}, consume,
      calls: pending.map(args => ({target: 'inspect_agent', args}))}
    const observed = target => observations[target]
    const installation = root => {
      const result = observed(root)
      return result?.root === root && result.composition && Array.isArray(result.sources)
    }
    if (!state.report.installations.length) problems.push('report.installations must identify the deliverable installation roots returned by install_agent.')
    for (const root of [...new Set([...state.report.installations, ...baseline])]) {
      if (!installation(root)) problems.push('Installation ' + root + ' has no matching retained composition and sources.')
      else if (state.report.installations.includes(root) && observed(root).available !== true)
        problems.push('Installation ' + root + ' is unavailable: ' + JSON.stringify(observed(root).reason ?? null))
    }
    for (const [index, id] of state.report.tests.entries()) {
      const result = observed(id), label = 'report.tests[' + index + '] (' + JSON.stringify(id) + ')'
      if (result?.executionId !== id) problems.push(label + ' does not match the observed executionId ' + JSON.stringify(result?.executionId ?? null) + '.')
      else if (!installation(result.root)) problems.push(label + ' belongs to uninspected installation ' + JSON.stringify(result.root) + '; report and test the actual deliverable revision.')
      else if (result.outcome == null && !(result.waitingInput && result.output?.type === 'response.completed'))
        problems.push(label + ' has no terminal outcome or completed conversation response. Inspect the pending test before reporting it as verified.')
    }
    if (state.builder && observed(state.builder)?.executionId !== state.builder) problems.push('Builder observation does not match execution ' + state.builder + '.')
    if (problems.length) return review(state.report, problems, state.attempts)
    const selections = state.report.selections ?? []
    if (new Set(selections.map(item => item.id)).size !== selections.length
      || selections.some(item => !state.report.installations.includes(item.root))) return missing(state.report, 'Selections must identify distinct local entries and inspected deliverable installations.')
    const callable = state.report.installations.some(root => observed(root).sources.some(source => source.model || source.language))
    if (callable && !state.report.tests.some(id => state.report.installations.includes(observed(id).root)))
      return missing(state.report, 'Callable artifacts need observed tests of the current installation, not a build report alone.')
    // Present each source and test once. Identity checks and call pagination are
    // complete before semantic review; the builder's summary is not evidence.
    const evidence = [{id: 'goal', text: input.goal}]
    const add = (id, value, body = '') => evidence.push({id, text: JSON.stringify(value) + (body ? '\n' + body : '')})
    for (const [index, message] of (input.context ?? []).entries()) add('conversation:' + (index + 1), message)
    const roots = [...new Set([...state.report.installations, ...baseline])]
    for (const [index, root] of roots.entries()) {
      const {sources, ...artifact} = observed(root)
      const id = 'artifact:' + (index + 1)
      add(id, {...artifact, current: state.report.installations.includes(root), baseline: baseline.includes(root),
        proposedSelections: selections.filter(item => item.root === root)})
      for (const [index, source] of sources.entries()) {
        const {code, instructions, ...metadata} = source
        add(id + '/source:' + (index + 1), metadata, code ?? instructions ?? '')
      }
    }
    for (const [index, target] of state.report.tests.entries()) {
      const {root, cursor, more, ...test} = observed(target)
      // Inference payloads and source-address bookkeeping are not test results.
      test.calls = test.calls.map(({id, name, status, args, outcome}) => ({id, name, status,
        ...(args === undefined ? {} : {args}), ...(outcome === undefined ? {} : {outcome})}))
      add('test:' + (index + 1), {artifact: 'artifact:' + (roots.indexOf(root) + 1), ...test})
    }
    if (state.builder) {
      const {calls: work, executionId} = observed(state.builder)
      // Inference transport contains private reasoning and repeats the source
      // prompt; review the actual effects and observations instead.
      const redundant = ['generate', 'classify', 'build_agent', 'install_agent', 'inspect_agent', 'start_agent']
      let effects = work.filter(call => !redundant.includes(call.name))
      const lastServices = effects.findLast(call => call.name === 'inspect_services')
      // A stopped prototype is not the running deliverable. When the final
      // observation identifies every live service of the reported installation,
      // review the window starting with the earliest of those exact receipts.
      // Keep sources and reported tests independently; never trim by a byte count.
      const active = lastServices?.outcome?.content?.items?.filter(service => service.desired === 'running'
        && state.report.installations.includes(service.configuration?.recipient?.root?.$ref)) ?? []
      const starts = active.map(service => effects.findIndex(call => call.name === 'start_service'
        && call.status === 'completed' && call.outcome?.content?.id === service.id))
      const start = starts.length && starts.every(index => index >= 0) ? Math.min(...starts) : 0
      const window = start > 0 ? {from: effects[start].id,
        notice: 'Runtime observations begin at the earliest recorded start of the current live deliverable services. Earlier construction attempts and stopped prototypes remain in History; unsuccessful earlier calls are retained separately.',
        priorFailures: effects.slice(0, start).filter(call => call.status !== 'completed')} : undefined
      if (start > 0) effects = effects.slice(start)
      // Snapshot identity follows content, not the last browser tool: console,
      // network and screenshots need not contain any DOM observation at all.
      const lastSnapshot = effects.findLast(call => call.outcome?.content?.parts
        ?.some(part => part.text?.includes('### Snapshot\n')))
      const snapshots = new Set()
      add('work', {executionId, ...(window ? {window} : {}), calls: effects.filter(call => call.name !== 'inspect_services' || call.id === lastServices?.id)
        .map(({id, name, args, status, outcome}) => ({id, name, args, status,
          outcome: name?.startsWith('browser_') && outcome?.content?.parts
            ? {...outcome, content: {parts: outcome.content.parts.filter(part => typeof part.text === 'string')
              .filter(part => !part.text.startsWith('Page state after action'))
              .map(part => {
                if (part.text.includes('### Snapshot\n')) {
                  const text = part.text.replace(/ \[ref=[^\]]+\]/g, '').replace(/ \[cursor=pointer\]/g, '')
                  const omit = snapshots.has(text) || id !== lastSnapshot?.id && name !== 'browser_click' && name !== 'browser_navigate'
                  if (!omit) snapshots.add(text)
                  return {text: omit ? '[Repeated or intermediate snapshot omitted; action and final observations retained.]' : text}
                }
                return {text: part.text.startsWith('### Error') ? part.text.split('\n').slice(0, 2).join('\n') : part.text}
              })}}
            : outcome,
        }))})
    }
    return next({phase: 'check', attempts: state.attempts, report: state.report, evidence}, 'developer_check', {evidence})
  }
  const outcome = results[0].outcome
  if (outcome.status !== 'completed') {
    if (state.phase === 'check' && outcome.status === 'failed'
      && outcome.content?.error?.type === 'context_length_exceeded' && !state.compacted) {
      // Keep the goal and complete installed sources. Remove repeated execution
      // internals, not evidence of failures. Only the review is attempted again.
      const evidence = state.evidence.map(item => {
        if (!item.id.startsWith('test:') && item.id !== 'work') return item
        const value = JSON.parse(item.text)
        if (item.id.startsWith('test:')) value.calls = value.calls.map(({name, status, outcome}) => ({name, status,
          ...(status === 'completed' ? {} : {outcome})}))
        // Browser outcomes are the only independent witness of rendered UI
        // behavior. Never erase them to make a review fit.
        return {...item, text: JSON.stringify(value)}
      })
      return next({...state, compacted: true, evidence}, 'developer_check', {evidence})
    }
    // A failed review is not a verdict and must not discard the installed work.
    // Preserve its report for the next user continuation without republishing it.
    if (state.phase === 'check' && outcome.status === 'failed') return finish({status: 'completed', content: {
      done: false, problems: ['Independent review could not complete: ' + JSON.stringify(outcome.content)],
      report: state.report, attempts: state.attempts,
    }})
    return finish(outcome)
  }
  if (state.phase === 'build') {
    const report = outcome.content
    const builder = calls.find(call => call.id === results[0].id)?.childId ?? null
    const targets = [...new Set([...report.installations, ...baseline, ...report.tests, ...(builder ? [builder] : [])])]
    if (!targets.length) return missing(report)
    return {state: {...state, phase: 'inspect', report, builder, observations: {}, pending: targets.map(target => ({target})), offset: calls.length}, consume,
      calls: targets.map(target => ({target: 'inspect_agent', args: {target}}))}
  }
  const problems = Object.entries(outcome.content)
    .filter(([, answer]) => answer.choice !== 'complete')
    .map(([criterion, answer]) => criterion + ': ' + answer.choice)
  return review(state.report, problems, state.attempts)
}
