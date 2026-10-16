---
name: check_round
description: Send a builder round on to independent observation, or end development as blocked when a repair round leaves the same requirements blocked.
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
  required:
    - route
  additionalProperties: false
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 4194304
    pending: 16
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
        candidate: $.input.candidate
      blocked:
        goal: $.input.goal
        candidate: $.input.candidate
        observation: $.input.round.observation
        decision: {$literal: blocked}
---
// A repair round cannot change the Tools and resources the builder has, so a
// requirement it reports blocked before and after that round stays blocked.
// Observing it again only re-rolls the observer and the classifier: one build
// was returned eight times for a video no offered Tool could generate.
const blocked = candidate => new Set((candidate?.plan ?? []).filter(item => item.status === 'blocked').map(item => item.item))

export default async function (input) {
  const now = blocked(input.candidate), before = blocked(input.round.candidate)
  const stuck = input.round.observation !== undefined && now.size > 0 && [...now].every(item => before.has(item))
  return {route: stuck ? 'blocked' : 'observe'}
}
