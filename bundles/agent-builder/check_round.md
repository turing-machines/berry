---
name: check_round
description: Send a builder round on to independent observation with its services running what it built, or end development as blocked when a repair round leaves the same requirements blocked.
language: javascript
input:
  type: object
  properties:
    goal:
      type: string
    candidate:
      type: object
      description: The builder's report of this round.
    round:
      type: object
      description: The builder's input of this round; candidate and observation are present in a repair round.
  required:
    - goal
    - candidate
    - round
  additionalProperties: false
output:
  type: object
  properties:
    route:
      type: string
      enum:
        - observe
        - blocked
    candidate:
      type: object
      description: The builder's report, its services replaced where they ran a superseded root.
  required:
    - route
    - candidate
  additionalProperties: false
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 4194304
    pending: 16
tools:
  - machine.service.inspect
  - machine.service.replace
next:
  select: $.output.route
  cases:
    observe: verify
    blocked: conclude
  input:
    select: $.output.route
    cases:
      observe:
        goal: $.input.goal
        candidate: $.output.candidate
      blocked:
        goal: $.input.goal
        candidate: $.output.candidate
        observation: $.input.round.observation
        decision: {$literal: blocked}
---
// A repair round cannot change the Tools and resources the builder has, so a
// requirement it reports blocked before and after that round stays blocked.
// Observing it again only re-rolls the observer and the classifier: one build
// was returned eight times for a video no offered Tool could generate.
const blocked = candidate => new Set((candidate?.plan ?? []).filter(item => item.status === 'blocked').map(item => item.item))

// A service runs the root it started with. When a repair round reports one new
// root of a kind in place of the root a service ran, the service is replaced
// with it, so that the observer and the person meet what was built, not the
// build before it. Roots of retained configuration are given back as strings.
const plain = value => Array.isArray(value) ? value.map(plain) : value && typeof value === 'object'
  ? Object.keys(value).length === 1 && typeof value.$ref === 'string' ? value.$ref : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  : value

async function current(candidate, previous, tools) {
  const before = previous?.artifacts ?? [], now = candidate.artifacts ?? []
  if (!before.length || !candidate.services?.length) return candidate
  const replacement = kind => {
    const added = now.filter(item => item.kind === kind && !before.some(old => old.root === item.root))
    return added.length === 1 ? added[0].root : undefined
  }
  const {items} = await tools['machine.service.inspect']({})
  const services = []
  for (const id of candidate.services) {
    const service = items.find(item => item.id === id), configuration = plain(service?.configuration ?? {})
    const root = typeof configuration.program?.root === 'string' ? configuration.program.root : configuration.root
    const old = before.find(item => item.root === root), next = old && !now.some(item => item.root === root) ? replacement(old.kind) : undefined
    if (!service || service.desired !== 'running' || !next) {services.push(id); continue}
    try {
      const replaced = await tools['machine.service.replace']({id, configuration: typeof configuration.program?.root === 'string'
        ? {...configuration, program: {...configuration.program, root: next}} : {...configuration, root: next}})
      services.push(replaced.id)
    } catch {services.push(id)} // The observer then meets the service as it is.
  }
  return {...candidate, services}
}

export default async function (input, tools) {
  const now = blocked(input.candidate), before = blocked(input.round.candidate)
  const stuck = input.round.observation !== undefined && now.size > 0 && [...now].every(item => before.has(item))
  return stuck ? {route: 'blocked', candidate: input.candidate}
    : {route: 'observe', candidate: await current(input.candidate, input.round.candidate, tools)}
}
