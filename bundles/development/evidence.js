export default function({input, report, builders, observations, serviceReceipt}) {
  const baseline = input.previous.installations ?? [], problems = []
  const observed = target => observations[target]
  const installation = root => {
    const result = observed(root)
    return result?.root === root && result.composition && Array.isArray(result.sources)
  }
  if (!report.installations.length) problems.push('report.installations must identify the deliverable installation roots returned by prepare_agent.')
  for (const root of [...new Set([...report.installations, ...baseline])]) {
    if (!installation(root)) problems.push('Installation ' + root + ' has no matching retained composition and sources.')
    else if (report.installations.includes(root) && observed(root).available !== true)
      problems.push('Installation ' + root + ' is unavailable: ' + JSON.stringify(observed(root).reason ?? null))
  }
  for (const [index, id] of report.tests.entries()) {
    const result = observed(id), label = 'report.tests[' + index + '] (' + JSON.stringify(id) + ')'
    if (result?.executionId !== id) problems.push(label + ' does not match the observed executionId ' + JSON.stringify(result?.executionId ?? null) + '.')
    else if (!installation(result.root)) problems.push(label + ' belongs to uninspected installation ' + JSON.stringify(result.root) + '; report and test the actual deliverable revision.')
    else if (result.outcome == null && !(result.waitingInput && result.output?.type === 'response.completed'))
      problems.push(label + ' has no terminal outcome or completed conversation response. Inspect the pending test before reporting it as verified.')
  }
  for (const builder of builders) if (observed(builder)?.executionId !== builder) problems.push('Builder observation does not match execution ' + builder + '.')
  const work = builders.flatMap(builder => observed(builder)?.calls ?? [])
  if (work.length) {
    const starts = work.filter(call => ['start_service', 'serve'].includes(call.name) && call.status === 'completed')
    if (starts.length) {
      const inspection = serviceReceipt
      const services = inspection?.outcome.content?.items
      if (!Array.isArray(services)) return {problems: ['Service observation must contain an items array.']}
      work.push(inspection)
      {
        const owned = new Set(starts.map(call => call.outcome?.content?.id))
        for (const id of owned) if (!services.some(service => service.id === id)) problems.push('Started service ' + id + ' is missing from current observations; availability is not established.')
        for (const service of services.filter(item => owned.has(item.id) && item.desired === 'running')) {
          const ioError = inspection.outcome.content?.io?.errors?.find(item => item.service === service.id)
          if (ioError) problems.push('Service ' + service.id + ' has unresolved recipient/IO failure: ' + ioError.error
            + '. Correct and exercise the request through that same service, then inspect it again.')
          const root = service.configuration?.recipient?.root?.$ref ?? service.configuration?.root?.$ref
          if (root && !report.installations.includes(root)) problems.push('Service ' + service.id + ' still uses unreported prepared root ' + root
            + '. Report that exact deliverable or bind the service to the revision being delivered and test it. A test of another revision cannot certify this running service.')
          if (service.status !== 'running') problems.push('Service ' + service.id + ' is intended to run but observed ' + service.status
            + ': ' + JSON.stringify(service.observation ?? service.reason ?? null)
            + '. Repair the process and test its exact recipient revision; another process responding at the same URL is not proof. Stop abandoned prototypes explicitly.')
        }
      }
    }
  }
  if (problems.length) return {problems}
  const selections = report.selections ?? []
  if (new Set(selections.map(item => item.id)).size !== selections.length
    || selections.some(item => !report.installations.includes(item.root))) return {problems: ['Selections must identify distinct local entries and inspected deliverable installations.']}
  const callable = report.installations.some(root => observed(root).sources.some(source => source.model || source.language))
  if (callable && !report.tests.some(id => report.installations.includes(observed(id).root)))
    return {problems: ['Callable artifacts need observed tests of the current installation, not a build report alone.']}
  // Present each source and test once. Identity checks and call pagination are
  // complete before semantic review; the builder's summary is not evidence.
  // Preserve structured observations until the model adapter serializes its
  // request. JSON inside JSON strings wastes capacity on repeated escaping.
  const evidence = [{id: 'goal', content: input.goal}]
  const add = (id, content) => evidence.push({id, content})
  for (const [index, message] of (input.context ?? []).entries()) add('conversation:' + (index + 1), message)
  const roots = [...new Set([...report.installations, ...baseline])]
  for (const [index, root] of roots.entries()) {
    const {sources, composition, ...artifact} = observed(root)
    // Source definitions and resource bodies are retained below. Their
    // repeated manifest addresses carry no additional review evidence.
    const {routines, resources, ...definition} = composition
    if (Array.isArray(definition.exports)) definition.exports = definition.exports.map(ref =>
      sources.find(source => source.address === ref?.$ref)?.definition?.name ?? ref)
    const id = 'artifact:' + (index + 1)
    add(id, {...artifact, composition: definition, current: report.installations.includes(root), baseline: baseline.includes(root),
      proposedSelections: selections.filter(item => item.root === root)})
    for (const [index, source] of sources.entries()) {
      add(id + '/source:' + (index + 1), source)
    }
  }
  for (const [index, target] of report.tests.entries()) {
    const {root, cursor, more, ...test} = observed(target)
    // Inference payloads and source-address bookkeeping are not test results.
    test.calls = test.calls.map(({id, name, status, args, outcome}) => ({id, name, status,
      ...(args === undefined ? {} : {args}), ...(outcome === undefined ? {} : {outcome})}))
    add('test:' + (index + 1), {artifact: 'artifact:' + (roots.indexOf(root) + 1), ...test})
  }
  if (builders.length) {
    // Inference transport contains private reasoning and repeats the source
    // prompt; review the actual effects and observations instead.
    const redundant = ['generate', 'classify', 'build_agent', 'prepare_agent', 'inspect_agent', 'start_agent']
    let effects = work.filter(call => !redundant.includes(call.name))
    const lastServices = effects.findLast(call => call.name === 'inspect_services')
    // A stopped prototype is not the running deliverable. When the final
    // observation identifies every live service of the reported installation,
    // review the window starting with the earliest of those exact receipts.
    // Keep sources and reported tests independently; never trim by a byte count.
    const active = lastServices?.outcome?.content?.items?.filter(service => service.desired === 'running' && service.status === 'running'
      && report.installations.includes(service.configuration?.recipient?.root?.$ref)) ?? []
    const starts = active.map(service => effects.findIndex(call => call.name === 'start_service'
      && call.status === 'completed' && call.outcome?.content?.id === service.id))
    const start = starts.length && starts.every(index => index >= 0) ? Math.min(...starts) : 0
    const prefix = effects[0]?.id.slice(0, effects[0].id.indexOf('/') + 1) ?? ''
    const callPrefix = prefix && effects.every(call => call.id.startsWith(prefix)) ? prefix : ''
    const localId = id => callPrefix && id.startsWith(callPrefix) ? id.slice(callPrefix.length) : id
    const observedCall = ({id, name, args, status, outcome}) => ({id: localId(id), name, status,
      ...(args === undefined ? {} : {args}), ...(outcome === undefined ? {} : {outcome})})
    const window = start > 0 ? {from: effects[start].id,
      notice: 'Runtime observations begin at the earliest recorded start of the current live deliverable services. Earlier construction attempts and stopped prototypes remain in History. priorFailures indexes earlier failed calls; it is not evidence about the current implementation. Uncertain earlier outcomes remain explicit. Exact current sources and tests are supplied separately.',
      priorFailures: effects.slice(0, start).filter(call => call.status !== 'completed'
        || ['exec', 'write_stdin'].includes(call.name) && (call.outcome?.content?.timedOut
          || call.outcome?.content?.signal != null
          || typeof call.outcome?.content?.exitCode === 'number' && call.outcome.content.exitCode !== 0))
        .map(call => call.status === 'failed' || call.status === 'completed'
          ? {id: call.id, name: call.name, status: call.status,
            ...(call.status === 'completed' ? {outcome: {status: call.status, content: {
              exitCode: call.outcome.content.exitCode ?? null, signal: call.outcome.content.signal ?? null,
              timedOut: call.outcome.content.timedOut ?? false,
            }}} : {})}
          : observedCall(call))} : undefined
    if (start > 0) effects = effects.slice(start)
    // Snapshot identity follows content, not the last browser tool: console,
    // network and screenshots need not contain any DOM observation at all.
    const lastSnapshot = effects.findLast(call => call.outcome?.content?.parts
      ?.some(part => part.text?.includes('### Snapshot\n')))
    const pages = new Map()
    const snapshots = new Set()
    let previousSnapshot = null
    const snapshotText = (id, text) => {
      let rendered = text
      if (previousSnapshot && id !== lastSnapshot?.id) {
        const before = previousSnapshot.text.split('\n'), after = text.split('\n')
        // Bound diff work; an unusually large snapshot stays exact and full.
        if (before.length * after.length <= 262144) {
          const rows = Array.from({length: before.length + 1}, () => new Uint32Array(after.length + 1))
          for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--)
            rows[i][j] = before[i] === after[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1])
          const hunks = []
          let i = 0, j = 0
          while (i < before.length || j < after.length) {
            if (i < before.length && j < after.length && before[i] === after[j]) {i++; j++; continue}
            const left = i, right = j, removed = [], added = []
            while (i < before.length || j < after.length) {
              if (i < before.length && j < after.length && before[i] === after[j]) break
              if (i < before.length && (j === after.length || rows[i + 1][j] >= rows[i][j + 1])) removed.push(before[i++])
              else added.push(after[j++])
            }
            hunks.push('@@ -' + (left + (removed.length ? 1 : 0)) + ',' + removed.length
              + ' +' + (right + (added.length ? 1 : 0)) + ',' + added.length + ' @@',
              ...removed.map(line => '-' + line), ...added.map(line => '+' + line))
          }
          const patch = '### Snapshot changes since call ' + localId(previousSnapshot.id) + '\n' + hunks.join('\n')
          if (patch.length < text.length) rendered = patch
        }
      }
      previousSnapshot = {id, text}
      return rendered
    }
    const project = call => {
      const {id, name, outcome} = call
      if (!outcome) return observedCall(call)
      let content = outcome.content
      if (name === 'inspect_services' && Array.isArray(content?.items)) content = {...content,
        items: content.items.map(service => service.desired === 'stopped' && service.status === 'stopped'
          ? {id: service.id, name: service.name, desired: service.desired, status: service.status,
            ...(service.reason === undefined ? {} : {reason: service.reason})}
          : service)}
      if (name?.startsWith('browser_') && content?.parts) content = {
        parts: content.parts.filter(part => typeof part.text === 'string')
          .filter(part => !part.text.startsWith('Page state after action'))
          .map(part => {
            if (part.text.startsWith('Observed browser page: ')) {
              const page = part.text.slice('Observed browser page: '.length)
              if (pages.has(page)) return {text: 'Observed browser page: ' + pages.get(page)}
              const index = pages.size + 1
              pages.set(page, index)
              return {text: 'Observed browser page ' + index + ': ' + page}
            }
            if (part.text.includes('### Snapshot\n')) {
              const text = part.text.replace(/ \[ref=[^\]]+\]/g, '').replace(/ \[cursor=pointer\]/g, '')
              const omit = id !== lastSnapshot?.id && (snapshots.has(text) || name !== 'browser_click' && name !== 'browser_navigate')
              if (!omit) snapshots.add(text)
              return {text: omit ? '[Repeated or intermediate snapshot omitted; action and final observations retained.]' : snapshotText(id, text)}
            }
            return {text: part.text.startsWith('### Error') ? part.text.split('\n').slice(0, 2).join('\n') : part.text}
          }),
      }
      return {...observedCall(call), outcome: {...outcome, content}}
    }
    // A stopped prototype's full configuration is not a current requirement.
    // Retain its identity/status, current failures, every live or uncertain
    // service and actual browser results. Prior failures stay indexed in History.
    if (window) window.priorFailures = window.priorFailures.map(project)
    add('work', {executionIds: builders, ...(callPrefix ? {callPrefix} : {}), ...(window ? {window} : {}), calls: effects
      .filter(call => call.status !== 'completed' || call.outcome !== undefined)
      .filter(call => call.name !== 'inspect_services' || call.id === lastServices?.id).map(project)})
  }
  return {evidence}
}
