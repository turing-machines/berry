const distinct = (values, label) => {
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())
    || new Set(values).size !== values.length) throw new Error(label + ' must contain distinct nonempty names. Use one stable identifier per item; remove duplicates and replace empty names before submitting the plan again.')
}

export function validatePlan(plan) {
  for (const key of ['components', 'requirements', 'changes']) {
    if (!Array.isArray(plan[key]) || !plan[key].length) throw new Error('Plan needs ' + key + ': provide a nonempty array covering the original goal. Repair this plan without discarding retained candidates or completed work.')
    distinct(plan[key].map(item => item.id), key)
  }
  const components = new Set(plan.components.map(item => item.id))
  const requirements = new Set(plan.requirements.map(item => item.id))
  const seen = new Set(), owners = new Set(), available = new Set()
  const problems = []
  for (const component of plan.components) {
    distinct(component.dependsOn, 'Component dependencies')
    if (component.dependsOn.some(id => !components.has(id) || id === component.id)) throw new Error(`Unknown or self component dependency for ${component.id}: ${JSON.stringify(component.dependsOn.filter(id => !components.has(id) || id === component.id))}. Available components: ${JSON.stringify([...components])}. Refer to another declared component or remove the incorrect edge.`)
  }
  const visited = new Set()
  const visit = (id, path) => {
    if (path.includes(id)) {
      problems.push(`Component dependency cycle: ${[...path, id].join(' -> ')}. dependsOn describes a required implementation dependency, not every direction of communication. Extract a shared contract or group mutually dependent implementation into one component.`)
      return
    }
    if (visited.has(id)) return
    for (const child of plan.components.find(item => item.id === id).dependsOn) visit(child, [...path, id])
    visited.add(id)
  }
  for (const id of components) visit(id, [])
  for (const requirement of plan.requirements) {
    distinct(requirement.components, 'Requirement scope')
    if (!requirement.components.length || requirement.components.some(id => !components.has(id))) problems.push(`Requirement needs known components: ${requirement.id} selects ${JSON.stringify(requirement.components)}; available components are ${JSON.stringify([...components])}. Include at least one declared component whose exact candidate will be checked.`)
    if (!['source', 'behavior', 'integration', 'visual'].includes(requirement.kind)
      || !requirement.description?.trim() || !requirement.procedure?.trim()) problems.push(`Requirement needs a kind, description and observation procedure: ${requirement.id}. Use source, behavior, integration or visual; state the expected result and how an independent observer can obtain evidence for it.`)
  }
  for (const component of components) if (!plan.requirements.some(item => item.kind === 'source' && item.components.includes(component)))
    problems.push(`Every component needs full scoped source review: ${component} has no source requirement. Add an obligation covering its retained sources and resources; do not substitute a runtime success for source review.`)
  if (plan.components.some(item => item.dependsOn.length) && !plan.requirements.some(item => item.kind === 'integration'))
    problems.push('Connected components need an integration obligation. Add a requirement that observes their actual interaction against the original goal, with the participating components in scope.')
  for (const change of plan.changes) {
    distinct(change.dependsOn, 'Change dependencies')
    distinct(change.components, 'Change components')
    distinct(change.requirements, 'Change requirements')
    if (change.dependsOn.some(id => !seen.has(id))) problems.push(`Changes must follow their dependencies: ${change.id} depends on ${JSON.stringify(change.dependsOn.filter(id => !seen.has(id)))} before they are available. Put prerequisite changes earlier and use their exact IDs.`)
    if (!change.components.length || change.components.some(id => !components.has(id)))
      problems.push(`Change needs known components: ${change.id} selects ${JSON.stringify(change.components)}. Each change must produce or reuse a real prepared candidate. Perform preliminary discovery during planning; do not create an observation-only change or a placeholder component to satisfy this rule.`)
    if (!change.requirements.length) problems.push(`Change needs acceptance requirements: ${change.id}. Verify its result before another change. Preliminary discovery belongs in this planning call, not an unverified implementation stage.`)
    for (const id of change.components) available.add(id)
    for (const id of componentScope(plan, change.components)) if (!available.has(id))
      problems.push(`A change cannot precede its component dependencies: ${change.id} requires ${id}. Make the dependency available in this or an earlier change, or correct the proposed contract. An assembly identity cannot stand in for its missing implementation.`)
    for (const id of change.requirements) {
      if (!requirements.has(id) || owners.has(id)) problems.push(`Each requirement needs exactly one owning change: ${change.id} refers to ${id}, which is ${requirements.has(id) ? 'already owned by an earlier change' : 'not declared in requirements'}. Assign each declared requirement once.`)
      if (plan.requirements.find(item => item.id === id)?.components.some(id => !available.has(id)))
        problems.push(`A requirement cannot precede its components: ${id} is assigned to ${change.id}, but its scoped candidates are not all available. Schedule it after changes producing all of its components.`)
      owners.add(id)
    }
    seen.add(change.id)
  }
  if (owners.size !== requirements.size || available.size !== components.size) problems.push(`Plan omits required work. Unassigned requirements: ${JSON.stringify([...requirements].filter(id => !owners.has(id)))}. Components without changes: ${JSON.stringify([...components].filter(id => !available.has(id)))}. Complete these mappings without weakening the goal.`)
  if (problems.length) throw new Error(problems.join('\n'))
  return plan
}

export function componentScope(plan, selected) {
  const scope = new Set()
  const visit = id => {
    if (scope.has(id)) return
    scope.add(id)
    for (const dependency of plan.components.find(item => item.id === id)?.dependsOn ?? []) visit(dependency)
  }
  for (const id of selected) visit(id)
  return [...scope]
}

export function componentIdentity(state, selected) {
  const scope = componentScope(state.plan, selected)
  return {components: state.plan.components.filter(item => scope.includes(item.id)),
    artifacts: state.artifacts.filter(item => scope.includes(item.component))}
}

export function implemented(state, change) {
  const current = componentIdentity(state, change.components)
  return state.implementations?.some(item => item.id === change.id && equal(item.subject, current)) ?? false
}

export function subject(input, state, requirement) {
  return {goal: input.goal, context: input.context ?? [], previous: input.previous ?? {}, requirement,
    ...componentIdentity(state, requirement.components),
    // Exact preparation pins models, settings, dependency closures and grants.
    services: requirement.kind === 'source' ? [] : state.services, selections: state.selections}
}

function equal(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]))
}

export function reviewed(input, state, requirement) {
  const current = subject(input, state, requirement)
  return state.checks.find(check => check.id === requirement.id && equal(check.subject, current))
}

export function accepted(input, state, requirement) {
  return reviewed(input, state, requirement)?.decision === 'accepted'
}

export function progress(input, state, summary, blocked = false, problems = []) {
  const requirements = state.plan?.requirements.map(item => ({id: item.id,
    status: accepted(input, state, item) ? 'accepted' : 'pending'})) ?? []
  const ready = !!requirements.length && requirements.every(item => item.status === 'accepted')
    && state.completed.length === state.plan.changes.length
  const report = {summary, phase: ready ? 'verified' : state.action,
    artifacts: state.artifacts, services: state.services, selections: state.selections,
    ...(state.stageFailure ? {stageFailure: state.stageFailure} : {}),
    requirements, reviews: state.checks.map(({id, decision, receipt}) => ({id, decision, receipt}))}
  return {goal: input.goal, context: input.context ?? [], previous: input.previous ?? {},
    transition: blocked ? 'blocked' : ready ? 'complete' : 'continue',
    rounds: (input.rounds ?? 0) + 1, report,
    problems: ready && !blocked ? [] : problems.length ? problems : [`Development obligations remain pending. Phase: ${state.action}; completed changes: ${state.completed.length}/${state.plan?.changes.length ?? 0}; pending requirement IDs: ${JSON.stringify(requirements.filter(item => item.status === 'pending').map(item => item.id))}. Continue from the retained state and obtain acceptance for the exact current candidates.`], carry: state}
}
