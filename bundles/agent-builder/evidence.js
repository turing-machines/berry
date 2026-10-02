import {componentScope} from './plan.js'

export async function inspect(tools, target) {
  let value, after = 0
  for (;;) {
    const page = await tools.inspect_agent({target, after, evidence: true})
    if (value && (value.executionId !== page.executionId || value.root !== page.root))
      throw new Error(`Inspection identity changed between pages for ${target}. Expected execution/root: ${value.executionId}/${value.root}; received: ${page.executionId}/${page.root}. Do not combine these records into one observation or claim that partial evidence is complete.`)
    value = {...page, ...(value ? {calls: [...value.calls, ...page.calls]} : {})}
    if (!page.more) return value
    if (!Number.isSafeInteger(page.cursor) || page.cursor <= after) throw new Error(`Inspection cursor did not advance for ${target}: after=${after}, returned cursor=${page.cursor}, more=${page.more}. The observation is incomplete; preserve collected records and repair inspection instead of rerunning the subject.`)
    after = page.cursor
  }
}

export async function candidate(tools, plan, result) {
  const components = new Set(plan.components.map(item => item.id)), seen = new Set(), roots = {}
  for (const artifact of result.artifacts) {
    if (!components.has(artifact.component) || seen.has(artifact.component)) throw new Error(`Candidate component is unknown or repeated: ${artifact.component}. Declared components: ${JSON.stringify([...components])}. Map each reported component once to its exact prepared root and retained scope.`)
    seen.add(artifact.component)
    const missing = componentScope(plan, [artifact.component]).filter(id => !result.artifacts.some(item => item.component === id))
    if (missing.length) throw new Error(`Candidate dependencies are missing: component=${artifact.component}, missing=${JSON.stringify(missing)}. Report their exact retained candidates or return replan when this stage precedes its implementation dependencies. Do not prepare empty content to stand in for missing work.`)
    const value = roots[artifact.root] ?? await inspect(tools, artifact.root)
    if (value.root !== artifact.root || !value.composition || !Array.isArray(value.sources) || value.available !== true)
      throw new Error(`Candidate must identify an available exact prepared root: component=${artifact.component}, requested=${artifact.root}, inspected=${value.root}, available=${value.available}. Copy the prepared root from prepare_agent/start_agent; a content or package root alone is not a prepared candidate.`)
    roots[artifact.root] = value
    if (artifact.sources.some(name => !value.sources.some(source => source.definition.name === name))
      || artifact.resources.some(uri => !value.resources.some(resource => resource.uri === uri)))
      throw new Error(`Component scope refers to absent retained content: component=${artifact.component}, root=${artifact.root}. Missing sources: ${JSON.stringify(artifact.sources.filter(name => !value.sources.some(source => source.definition.name === name)))}. Missing resources: ${JSON.stringify(artifact.resources.filter(uri => !value.resources.some(resource => resource.uri === uri)))}. Use exact declared source names and resource URIs from inspection.`)
  }
  for (const [root, value] of Object.entries(roots)) {
    const parts = result.artifacts.filter(item => item.root === root)
    if (value.sources.some(source => !parts.some(item => item.sources.includes(source.definition.name)))
      || value.resources.some(resource => !parts.some(item => item.resources.includes(resource.uri))))
      throw new Error(`Every retained source and resource must belong to a candidate component: root=${root}. Unassigned sources: ${JSON.stringify(value.sources.filter(source => !parts.some(item => item.sources.includes(source.definition.name))).map(source => source.definition.name))}. Unassigned resources: ${JSON.stringify(value.resources.filter(resource => !parts.some(item => item.resources.includes(resource.uri))).map(resource => resource.uri))}. Complete the scope mapping without rebuilding unchanged content.`)
    if (value.sources.some(source => parts.filter(item => item.sources.includes(source.definition.name)).length !== 1)
      || value.resources.some(resource => parts.filter(item => item.resources.includes(resource.uri)).length !== 1))
      throw new Error('Each retained source/resource needs one owning component. Express reuse through dependsOn; identity-only assembly components have empty sources/resources. Correct the mapping without rebuilding.')
    for (const part of parts) {
      const callable = value.sources.some(source => part.sources.includes(source.definition.name) && (source.model || source.language))
      if (callable && !plan.requirements.some(item => ['behavior', 'integration'].includes(item.kind) && item.components.includes(part.component)))
        throw new Error(`Callable components need a runtime obligation: ${part.component} at ${root}. Add a behavior or integration requirement that independently observes its invocation; source review alone cannot establish runtime behavior.`)
    }
  }
  if (new Set(result.selections.map(item => item.id)).size !== result.selections.length
    || result.selections.some(item => !roots[item.root])) throw new Error(`Selections must identify distinct entries and current candidates. Current prepared roots: ${JSON.stringify(Object.keys(roots))}. Use each selection ID once and copy a candidate prepared root; propose selection only after acceptance.`)
  const services = await tools.inspect_services({})
  if (new Set(result.services).size !== result.services.length) throw new Error('Candidate services must contain distinct exact service IDs. Report each live candidate service once.')
  for (const id of result.services) {
    const service = services.items.find(item => item.id === id)
    const root = service?.configuration?.recipient?.root?.$ref ?? service?.configuration?.root?.$ref
    if (!service || service.status !== 'running' || service.desired !== 'running'
      || root && !roots[root] || services.io?.errors?.some(item => item.service === id))
      throw new Error(`Candidate service is unavailable or connected to another revision: ${id}. Observed status=${service?.status ?? 'absent'}, desired=${service?.desired ?? 'absent'}, root=${root ?? 'not declared'}. Inspect service errors and connect the exact current candidate before reporting it as available; a process receipt alone does not prove application readiness.`)
  }
  return roots
}

export function material(plan, artifacts, roots, requirement) {
  const selected = artifacts.filter(item => requirement.components.includes(item.component))
  // Components and ownership already identify these exact roots in the review
  // subject. Runtime checks need each prepared contract once, even when several
  // component scopes share it. Sources remain whole for source obligations.
  if (requirement.kind !== 'source') return [...new Set(selected.map(item => item.root))].map(root => ({
    root, composition: roots[root].composition, permissions: roots[root].permissions,
    inspect: {target: root},
    contentAccess: 'inspect_agent returns this prepared artifact and its retained sources/resources. Internal content hashes are not load capabilities.',
  }))
  return selected.map(item => {
    const retained = roots[item.root]
    const {sources, resources, ...identity} = retained
    return {component: item.component, root: item.root,
      contract: plan.components.find(component => component.id === item.component).contract,
      dependencies: artifacts.filter(artifact => artifact.component !== item.component
        && componentScope(plan, [item.component]).includes(artifact.component)),
      composition: identity.composition,
      sources: sources.filter(source => item.sources.includes(source.definition.name)),
      resources: resources.filter(resource => item.resources.includes(resource.uri))}
  })
}

export async function observations(tools, artifacts, requirement, verifier, report, previous = []) {
  const work = await inspect(tools, verifier)
  if (work.executionId !== verifier) throw new Error(`Verifier identity mismatch: expected executionId=${verifier}, inspected=${work.executionId}. Copy the observer invocation receipt exactly; another execution cannot establish what this observer did.`)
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
        throw new Error(`Test does not belong to the current scoped candidate: requirement=${requirement.id}, requested execution=${id}, inspected execution=${test.executionId}, root=${test.root}. Eligible roots: ${JSON.stringify(artifacts.filter(item => requirement.components.includes(item.component)).map(item => item.root))}. Inspect the correct invocation; evidence from a different revision cannot accept this candidate.`)
      if (test.outcome == null && !(test.waitingInput && test.output?.type === 'response.completed'))
        throw new Error(`Test has no observed terminal outcome or completed conversation response: ${id}, requirement=${requirement.id}. Retain this invocation and inspect it again for completion; pending work is neither success nor a reason to duplicate its effects.`)
      tests.push(test)
    }
    // A replanned obligation may cite complete earlier observations of this exact
    // candidate. References select whole recorded calls, never prose excerpts.
    const used = new Set()
    for (const id of report.evidence ?? []) {
      if (used.has(id)) throw new Error('Repeated observation reference: ' + id)
      used.add(id)
      const prior = [observation, ...previous].find(item => item.calls?.some(call => call.id === id))
      const call = prior?.calls.find(call => call.id === id)
      if (!call) throw new Error('Observation reference is outside the supplied exact candidate evidence: ' + id
        + '. evidence accepts whole Tool call IDs from calls[].id, not verifier execution IDs or stage receipts. Available calls: '
        + JSON.stringify([...new Map([observation, ...previous].flatMap(item => item.calls ?? []).map(call => [call.id, {id: call.id, name: call.name}])).values()]))
      for (const retained of [call, ...prior.calls.filter(item => ['failed', 'unknown', 'cancelled', 'deadline'].includes(item.status))])
        if (!calls.some(item => item.id === retained.id)) calls.push(retained)
    }
    // Inspection can establish an identity or retained state without starting
    // work. The reviewer judges relevance; a Tool-name list must not force effects.
    if (!tests.length && !calls.some(call => ['completed', 'failed'].includes(call.status)))
      throw new Error(`Requirement has no independently recorded observation: ${requirement.id}. Obtain a relevant completed or failed Tool call or scoped test result, then report its exact receipt. A prose claim by the implementation or observer is not execution evidence.`)
    if (requirement.kind === 'visual' && !calls.some(call => call.name === 'browser_take_screenshot' && call.status === 'completed'))
      throw new Error(`Visual acceptance requires an actual screenshot observation: ${requirement.id}. Capture the current rendered interface with browser_take_screenshot and examine the returned image. HTTP success, source text and DOM structure alone do not establish its visual result.`)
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
  const scope = componentScope(state.plan, requirement.components)
  const roots = new Set(state.artifacts.filter(item => scope.includes(item.component)).map(item => item.root))
  for (const record of state.observations ?? []) {
    // Evidence belongs to exact candidates, not a planner's component labels or
    // review kind. Reusing it does not transfer an old acceptance decision.
    if (!record.subject.artifacts.length || record.subject.artifacts.some(artifact => !roots.has(artifact.root))
      || JSON.stringify(record.subject.services) !== JSON.stringify(state.services)) continue
    // The coordinator owns these child executions. Verifiers receive the exact
    // observations instead of attempting unauthorized sibling inspection.
    try {
      retained.push(await observations(tools, record.subject.artifacts, record.subject.requirement,
        record.verifier, record.report, retained))
    } catch (error) {
      if (!error.observation || error.outcome) throw error
      // Invalid report references cannot erase the actual observed calls or
      // valid tests already read. Keep the diagnostic beside that evidence.
      retained.push({...error.observation, problems: [error.message]})
    }
  }
  return retained
}
