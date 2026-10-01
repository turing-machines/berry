export async function inspect(tools, target) {
  let value, after = 0
  for (;;) {
    const page = await tools.inspect_agent({target, after, evidence: true})
    if (value && (value.executionId !== page.executionId || value.root !== page.root))
      throw new Error('Inspection identity changed between pages')
    value = {...page, ...(value ? {calls: [...value.calls, ...page.calls]} : {})}
    if (!page.more) return value
    if (!Number.isSafeInteger(page.cursor) || page.cursor <= after) throw new Error('Inspection cursor did not advance')
    after = page.cursor
  }
}

export async function candidate(tools, plan, result) {
  const components = new Set(plan.components.map(item => item.id)), seen = new Set(), roots = {}
  for (const artifact of result.artifacts) {
    if (!components.has(artifact.component) || seen.has(artifact.component)) throw new Error('Candidate component is unknown or repeated')
    seen.add(artifact.component)
    const value = roots[artifact.root] ?? await inspect(tools, artifact.root)
    if (value.root !== artifact.root || !value.composition || !Array.isArray(value.sources) || value.available !== true)
      throw new Error('Candidate must identify an available exact prepared root')
    roots[artifact.root] = value
    if (artifact.sources.some(name => !value.sources.some(source => source.definition.name === name))
      || artifact.resources.some(uri => !value.resources.some(resource => resource.uri === uri)))
      throw new Error('Component scope refers to absent retained content')
  }
  for (const [root, value] of Object.entries(roots)) {
    const parts = result.artifacts.filter(item => item.root === root)
    if (value.sources.some(source => !parts.some(item => item.sources.includes(source.definition.name)))
      || value.resources.some(resource => !parts.some(item => item.resources.includes(resource.uri))))
      throw new Error('Every retained source and resource must belong to a candidate component')
    if (value.sources.some(source => parts.filter(item => item.sources.includes(source.definition.name)).length !== 1)
      || value.resources.some(resource => parts.filter(item => item.resources.includes(resource.uri)).length !== 1))
      throw new Error('Each retained source/resource needs one owning component. Express reuse through dependsOn; identity-only assembly components have empty sources/resources. Correct the mapping without rebuilding.')
    for (const part of parts) {
      const callable = value.sources.some(source => part.sources.includes(source.definition.name) && (source.model || source.language))
      if (callable && !plan.requirements.some(item => ['behavior', 'integration'].includes(item.kind) && item.components.includes(part.component)))
        throw new Error('Callable components need a runtime obligation')
    }
  }
  if (new Set(result.selections.map(item => item.id)).size !== result.selections.length
    || result.selections.some(item => !roots[item.root])) throw new Error('Selections must identify distinct entries and current candidates')
  const services = await tools.inspect_services({})
  for (const id of result.services) {
    const service = services.items.find(item => item.id === id)
    const root = service?.configuration?.recipient?.root?.$ref ?? service?.configuration?.root?.$ref
    if (!service || service.status !== 'running' || service.desired !== 'running'
      || root && !roots[root] || services.io?.errors?.some(item => item.service === id))
      throw new Error('Candidate service is unavailable or connected to another revision: ' + id)
  }
  return roots
}

export function material(plan, artifacts, roots, requirement) {
  const selected = artifacts.filter(item => requirement.components.includes(item.component))
  return selected.map(item => {
    const retained = roots[item.root]
    const {sources, resources, ...identity} = retained
    return {component: item.component, root: item.root,
      contract: plan.components.find(component => component.id === item.component).contract,
      dependencies: plan.components.filter(component => plan.components.find(c => c.id === item.component).dependsOn.includes(component.id)),
      ...(requirement.kind === 'source' ? {
        sources: sources.filter(source => item.sources.includes(source.definition.name)),
        resources: resources.filter(resource => item.resources.includes(resource.uri)),
      } : {entry: identity.composition.entry, permissions: identity.permissions,
        inspect: {target: item.root},
        contentAccess: 'inspect_agent returns this prepared artifact and its retained sources/resources. Internal content hashes are not load capabilities.'})}
  })
}

export async function observations(tools, artifacts, requirement, verifier, report, previous = []) {
  const work = await inspect(tools, verifier)
  if (work.executionId !== verifier) throw new Error('Verifier identity mismatch')
  const tests = []
  const calls = work.calls.filter(call => !['generate', 'classify'].includes(call.name))
  const observation = {verifier, tests, calls, observerReport: report}
  try {
    for (const id of report.tests) {
      let test
      try { test = await inspect(tools, id) }
      catch (error) {
        if (error.outcome?.status !== 'failed') throw error
        throw new Error('Test identity could not be inspected. Copy its exact executionId, without prose, from the retained receipt: '
          + JSON.stringify({test: id, result: error.outcome.content}))
      }
      if (test.executionId !== id || !artifacts.some(item => requirement.components.includes(item.component) && item.root === test.root))
        throw new Error('Test does not belong to the current scoped candidate')
      if (test.outcome == null && !(test.waitingInput && test.output?.type === 'response.completed'))
        throw new Error('Test has no observed terminal outcome or completed conversation response')
      tests.push(test)
    }
    // A replanned obligation may cite complete earlier observations of this exact
    // candidate. References select whole recorded calls, never prose excerpts.
    const used = new Set()
    for (const id of report.evidence ?? []) {
      if (used.has(id)) throw new Error('Repeated observation reference: ' + id)
      used.add(id)
      const prior = previous.find(item => item.calls?.some(call => call.id === id))
      const call = prior?.calls.find(call => call.id === id)
      if (!call) throw new Error('Observation reference is outside the supplied exact candidate evidence: ' + id)
      for (const retained of [call, ...prior.calls.filter(item => ['failed', 'unknown', 'cancelled', 'deadline'].includes(item.status))])
        if (!calls.some(item => item.id === retained.id)) calls.push(retained)
    }
    // Inspection can establish an identity or retained state without starting
    // work. The reviewer judges relevance; a Tool-name list must not force effects.
    if (!tests.length && !calls.some(call => ['completed', 'failed'].includes(call.status)))
      throw new Error('Requirement has no independently recorded observation')
    if (requirement.kind === 'visual' && !calls.some(call => call.name === 'browser_take_screenshot' && call.status === 'completed'))
      throw new Error('Visual acceptance requires an actual screenshot observation')
    return observation
  } catch (error) {
    // Report validation is not the observation's lifetime. Even a malformed
    // test reference must leave its original recorded receipts available.
    error.observation = observation
    throw error
  }
}

export async function previousObservations(tools, state, requirement) {
  const retained = []
  for (const record of state.observations ?? []) {
    if (record.subject.requirement.kind !== requirement.kind
      || !record.subject.requirement.components.some(id => requirement.components.includes(id))
      || record.subject.artifacts.some(artifact => !state.artifacts.some(current => JSON.stringify(current) === JSON.stringify(artifact)))
      || JSON.stringify(record.subject.services) !== JSON.stringify(state.services)) continue
    // The coordinator owns these child executions. Verifiers receive the exact
    // observations instead of attempting unauthorized sibling inspection.
    retained.push(await observations(tools, state.artifacts, record.subject.requirement,
      record.verifier, record.report, retained))
  }
  return retained
}
