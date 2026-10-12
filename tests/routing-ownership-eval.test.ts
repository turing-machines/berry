import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assertRoutingOwnership} from '../evals/fixtures/semantic-delivery.ts'

const fixture = () => {
  const call = (id: string, name: string, childId: string | null = null) => ({id, childId,
    target: {definition: {name}}, outcome: {status: 'completed', content: {executionId: 'recipient'}}})
  const original = call('original', 'route_request', 'route'), repeated = call('repeated', 'route_request', 'observation')
  const choice = call('choice', 'route_choice'), delivery = call('delivery', "machine.execution.start"), read = call('read', "machine.context.read")
  const executions = [{id: 'caller', calls: [original, repeated]}, {id: 'route', calls: [choice, delivery]}, {id: 'observation', calls: [read]}]
  return {call, repeated, executions, calls: executions.flatMap(item => item.calls)}
}
test('routing grade accepts receipt observation without another decision or delivery', () => {
  const f = fixture(); assertRoutingOwnership(f.executions, f.calls)
})
test('routing grade rejects reclassification even when the destination stays the same', () => {
  const f = fixture(), choice = f.call('choice-again', 'route_choice')
  f.executions[2]!.calls.push(choice); f.calls.push(choice)
  assert.throws(() => assertRoutingOwnership(f.executions, f.calls), /Only the original route/)
})
test('routing grade rejects a changed repeated receipt', () => {
  const f = fixture(); f.repeated.outcome.content.executionId = 'different-recipient'
  assert.throws(() => assertRoutingOwnership(f.executions, f.calls), /original exact receipt/)
})
test('routing grade rejects a second delivery even when its destination is unchanged', () => {
  const f = fixture(), delivery = f.call('delivery-again', "machine.execution.send")
  f.executions[2]!.calls.push(delivery); f.calls.push(delivery)
  assert.throws(() => assertRoutingOwnership(f.executions, f.calls), /One original delivery/)
})
