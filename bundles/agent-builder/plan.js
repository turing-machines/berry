const distinct = (values, label) => {
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())
    || new Set(values).size !== values.length) throw new Error(label + ' must contain distinct nonempty names')
}

export function validatePlan(plan) {
  for (const key of ['components', 'requirements', 'changes']) {
    if (!Array.isArray(plan[key]) || !plan[key].length) throw new Error('Plan needs ' + key)
    distinct(plan[key].map(item => item.id), key)
  }
  const components = new Set(plan.components.map(item => item.id))
  const requirements = new Set(plan.requirements.map(item => item.id))
  const seen = new Set(), owners = new Set(), available = new Set()
  for (const component of plan.components) {
    distinct(component.dependsOn, 'Component dependencies')
    if (component.dependsOn.some(id => !components.has(id) || id === component.id)) throw new Error('Unknown or self component dependency')
    const visit = (id, path) => {
      if (path.includes(id)) throw new Error('Component dependency cycle')
      for (const child of plan.components.find(item => item.id === id).dependsOn) visit(child, [...path, id])
    }
    visit(component.id, [])
  }
  for (const requirement of plan.requirements) {
    distinct(requirement.components, 'Requirement scope')
    if (!requirement.components.length || requirement.components.some(id => !components.has(id))) throw new Error('Requirement needs known components')
    if (!['source', 'behavior', 'integration', 'visual'].includes(requirement.kind)
      || !requirement.description?.trim() || !requirement.procedure?.trim()) throw new Error('Requirement needs a kind, description and observation procedure')
  }
  for (const component of components) if (!plan.requirements.some(item => item.kind === 'source' && item.components.includes(component)))
    throw new Error('Every component needs full scoped source review')
  if (plan.components.some(item => item.dependsOn.length) && !plan.requirements.some(item => item.kind === 'integration'))
    throw new Error('Connected components need an integration obligation')
  for (const change of plan.changes) {
    distinct(change.dependsOn, 'Change dependencies')
    distinct(change.components, 'Change components')
    distinct(change.requirements, 'Change requirements')
    if (change.dependsOn.some(id => !seen.has(id))) throw new Error('Changes must follow their dependencies')
    if (!change.components.length || change.components.some(id => !components.has(id))) throw new Error('Change needs known components')
    for (const id of change.components) available.add(id)
    for (const id of change.requirements) {
      if (!requirements.has(id) || owners.has(id)) throw new Error('Each requirement needs exactly one owning change')
      if (plan.requirements.find(item => item.id === id).components.some(id => !available.has(id)))
        throw new Error('A requirement cannot precede its components')
      owners.add(id)
    }
    seen.add(change.id)
  }
  if (owners.size !== requirements.size || available.size !== components.size) throw new Error('Plan omits required work')
  return plan
}

export function subject(input, state, requirement) {
  return {goal: input.goal, context: input.context ?? [], previous: input.previous ?? {}, requirement,
    components: state.plan.components.filter(item => requirement.components.includes(item.id)),
    artifacts: state.artifacts.filter(item => requirement.components.includes(item.component)),
    // Exact preparation pins models, settings, dependency closures and grants.
    services: state.services, selections: state.selections}
}

function equal(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]))
}

export function accepted(input, state, requirement) {
  const current = subject(input, state, requirement)
  return state.checks.some(check => check.id === requirement.id && check.decision === 'accepted'
    && equal(check.subject, current))
}

export function progress(input, state, summary, blocked = false, problems = []) {
  const requirements = state.plan?.requirements.map(item => ({id: item.id,
    status: accepted(input, state, item) ? 'accepted' : 'pending'})) ?? []
  const ready = !!requirements.length && requirements.every(item => item.status === 'accepted')
    && state.completed.length === state.plan.changes.length
  const report = {summary, phase: ready ? 'verified' : state.action,
    artifacts: state.artifacts, services: state.services, selections: state.selections,
    requirements, reviews: state.checks.map(({id, decision, receipt}) => ({id, decision, receipt}))}
  return {goal: input.goal, context: input.context ?? [], previous: input.previous ?? {},
    transition: blocked ? 'blocked' : ready ? 'complete' : 'continue',
    rounds: (input.rounds ?? 0) + 1, report,
    problems: ready && !blocked ? [] : problems.length ? problems : ['Development obligations remain pending.'], carry: state}
}
