---
name: resource_report
description: Calculate a report from the immutable table packaged with this agent.
language: javascript
tools: [read_resource]
output:
  type: object
  properties:
    items: {type: integer}
    total: {type: number}
  required: [items, total]
  additionalProperties: false
---
export function step({state, results}) {
  if (state === null) return {
    state: true, consume: [],
    calls: [{target: 'read_resource', args: {uri: 'file:///table.json', encoding: 'utf8'}}],
  }
  const outcome = results[0].outcome
  if (outcome.status !== 'completed') return {
    state, consume: results.map(result => result.id), calls: [], result: outcome,
  }
  const rows = JSON.parse(outcome.content.parts[0].text)
  return {
    state, consume: results.map(result => result.id), calls: [],
    result: {status: 'completed', content: {items: rows.length, total: rows.reduce((sum, row) => sum + row.amount, 0)}},
  }
}
